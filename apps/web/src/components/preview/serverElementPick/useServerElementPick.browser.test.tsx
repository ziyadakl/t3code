import type {
  PreviewElementPick,
  PreviewElementPickResult,
} from "@t3tools/client-runtime/preview/server-browser-stream";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import type { ServerBrowserHandle } from "~/browser/ServerBrowserSurface";
import { act, render } from "../../../../test/render";
import { useComposerDraftStore } from "~/composerDraftStore";
import { usePreviewCommentComposer } from "./usePreviewCommentComposer";
import { streamPickSurface, useServerElementPick } from "./useServerElementPick";

const mocks = vi.hoisted(() => ({
  startTurn: vi.fn(async (_input: unknown) => ({ _tag: "Success" as const, value: undefined })),
}));
vi.mock("~/state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => mocks.startTurn,
}));
vi.mock("~/state/entities", () => ({
  useQuietThreadShell: () => ({ runtimeMode: "full-access", interactionMode: "default" }),
  useProject: () => null,
}));

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
};
const pick = (label: string, rect: PreviewElementPick["rect"]): PreviewElementPick => ({
  pageUrl: "http://localhost:5173/pricing",
  pageTitle: "Pricing",
  tagName: label.split(/[.#]/)[0]!,
  label,
  location: `main > ${label}`,
  selector: null,
  text: "Pro",
  html: `<${label.split(/[.#]/)[0]}>Pro</${label.split(/[.#]/)[0]}>`,
  rect,
  viewport: { width: 1600, height: 1200 },
  theme: null,
  components: [],
  source: null,
});

function Harness(props: {
  readonly threadRef?: ScopedThreadRef;
  readonly tabId?: string | undefined;
  readonly surface: ServerBrowserHandle;
  readonly onPick: (handler: (result: PreviewElementPickResult) => void) => void;
  readonly onPageKey: () => void;
  readonly onAppKey: (key: string) => void;
  readonly sendComposer?: () => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const composer = usePreviewCommentComposer(threadRef, props.sendComposer);
  const pick = useServerElementPick({
    threadRef: props.threadRef ?? threadRef,
    surfaceKey: props.tabId ?? "tab-1",
    surface: () => streamPickSurface(props.surface),
    containerRef,
    composer: () => composer,
  });
  props.onPick(pick.onPick);
  return (
    <div onKeyDown={(event) => props.onAppKey(`${event.shiftKey ? "Shift+" : ""}${event.key}`)}>
      <button type="button" aria-pressed={pick.active} onClick={pick.toggle}>
        Annotate
      </button>
      <button type="button" onClick={pick.stop}>
        Switch view
      </button>
      <div ref={containerRef} style={{ position: "relative", width: 800, height: 600 }}>
        {/* Stands in for the stream's own key field, which alone forwards keys to the page. */}
        <textarea aria-label="Browser page" onKeyDown={props.onPageKey} />
        <canvas
          width={1600}
          height={1200}
          style={{ position: "absolute", inset: 0, width: 800, height: 600 }}
        />
        {pick.overlay}
      </div>
    </div>
  );
}

it("arms the page, sends comments as annotation chips with mode auto, and batches added ones", async () => {
  mocks.startTurn.mockClear();
  const elementPick = vi.fn<ServerBrowserHandle["elementPick"]>();
  const surface = {
    elementPick,
    focusPage: vi.fn(),
    canvas: () => document.querySelector("canvas"),
  } as unknown as ServerBrowserHandle;
  let deliver: (result: PreviewElementPickResult) => void = () => {};
  const onPageKey = vi.fn();
  const appKeys: string[] = [];
  await using _screen = await render(
    <Harness
      surface={surface}
      onPick={(handler) => (deliver = handler)}
      onPageKey={onPageKey}
      onAppKey={(key) => appKeys.push(key)}
    />,
    { router: false }, // The hook needs no route.
  );
  const box = () => page.getByRole("textbox", { name: "Comment on this element" });
  // Each answer re-arms the page, so the newest request is the one to answer.
  const pickNext = (label: string, rect: PreviewElementPick["rect"]) => {
    const request = elementPick.mock.calls.at(-1)![0];
    expect(request).toEqual({ type: "pickElement", id: expect.any(String) });
    return act(() => deliver({ id: (request as { id: string }).id, pick: pick(label, rect) }));
  };
  const sentComments = (call: number) =>
    (
      mocks.startTurn.mock.calls[call]![0] as {
        input: { message: { context: { records: Array<{ kind: string }> } } };
      }
    ).input.message.context.records.filter((record) => record.kind === "preview-annotation");

  await page.getByRole("button", { name: "Annotate" }).click();
  await pickNext("div.card.featured", { x: 100, y: 50, width: 200, height: 80 });
  await expect.element(page.getByText("div.card.featured")).toBeVisible();
  // The box names the page, so a comment is never about an unknown screen.
  await expect.element(page.getByText("localhost:5173/pricing", { exact: true })).toBeVisible();
  await userEvent.type(box(), "Make this bigger{Shift>}{Enter}{/Shift}please{Meta>}{Enter}{/Meta}");

  expect(mocks.startTurn).toHaveBeenCalledTimes(1);
  expect(mocks.startTurn.mock.calls[0]![0]).toMatchObject({
    environmentId: "env-1",
    input: {
      threadId: "thread-1",
      // The element crop rides along so the chip shows it.
      message: { role: "user", attachments: [expect.objectContaining({ type: "image" })] },
      runtimeMode: "full-access",
      interactionMode: "default",
      dispatchMode: "auto",
    },
  });
  expect(sentComments(0)).toMatchObject([
    {
      kind: "preview-annotation",
      comment: "Make this bigger\nplease",
      elements: [{ selector: "main > div.card.featured" }],
    },
  ]);
  await expect.element(page.getByRole("status")).toHaveTextContent("Sent");
  expect(box().query()).toBeNull();

  // Add keeps a comment waiting, and pick mode with it; the next send takes it along.
  await page.getByRole("button", { name: "Annotate" }).click();
  await pickNext("button#choose", { x: 10, y: 10, width: 40, height: 20 });
  await userEvent.type(box(), "Rename it");
  await page.getByRole("button", { name: "Add" }).click();
  await expect.element(page.getByText("1 comment ready")).toBeVisible();
  await pickNext("h3", { x: 10, y: 300, width: 40, height: 20 });
  await userEvent.type(box(), "draft{Escape}");
  expect(box().query()).toBeNull();
  // Closing the box keeps pick mode on; the next element opens a new box.
  await pickNext("p.price", { x: 10, y: 400, width: 40, height: 20 });
  await expect.element(page.getByRole("button", { name: "Send all (2)" })).toBeVisible();
  await userEvent.type(box(), "Bigger price{Meta>}{Enter}{/Meta}");

  expect(mocks.startTurn).toHaveBeenCalledTimes(2);
  expect(sentComments(1)).toMatchObject([{ comment: "Rename it" }, { comment: "Bigger price" }]);
  expect(page.getByText("1 comment ready").query()).toBeNull();
  expect(elementPick).toHaveBeenLastCalledWith({ type: "cancelPick" });

  // Typing in the box never reached the page's key field; sending Enter and Escape stayed in the box.
  expect(onPageKey).not.toHaveBeenCalled();
  expect(appKeys).not.toContain("Enter");
  expect(appKeys).not.toContain("Escape");
});

it("keeps a half-written comment when another element is picked, and waiting comments in their own thread", async () => {
  mocks.startTurn.mockClear();
  const elementPick = vi.fn<ServerBrowserHandle["elementPick"]>();
  const surface = {
    elementPick,
    focusPage: vi.fn(),
    canvas: () => document.querySelector("canvas"),
  } as unknown as ServerBrowserHandle;
  let deliver: (result: PreviewElementPickResult) => void = () => {};
  const harness = (ref: ScopedThreadRef, tabId?: string) => (
    <Harness
      threadRef={ref}
      tabId={tabId}
      surface={surface}
      onPick={(handler) => (deliver = handler)}
      onPageKey={vi.fn()}
      onAppKey={vi.fn()}
    />
  );
  await using screen = await render(harness(threadRef), { router: false });
  const box = () => page.getByRole("textbox", { name: "Comment on this element" });
  const pickNext = (label: string) => {
    const request = elementPick.mock.calls.at(-1)![0] as { id: string };
    return act(() =>
      deliver({ id: request.id, pick: pick(label, { x: 10, y: 10, width: 40, height: 20 }) }),
    );
  };

  await page.getByRole("button", { name: "Annotate" }).click();
  await pickNext("h3");
  await userEvent.type(box(), "Half written");
  // Another tab and back: the box shows the text it still holds.
  await screen.rerender(harness(threadRef, "tab-2"));
  expect(box().query()).toBeNull();
  await screen.rerender(harness(threadRef));
  await expect.element(box()).toHaveValue("Half written");
  await pickNext("p.price");
  await expect.element(page.getByRole("button", { name: "Send all (2)" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByText("1 comment ready")).toBeVisible();

  await screen.rerender(
    harness({ environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("thread-2") }),
  );
  expect(page.getByText("1 comment ready").query()).toBeNull();
  await pickNext("button#choose");
  await userEvent.type(box(), "Other thread{Meta>}{Enter}{/Meta}");
  expect(mocks.startTurn).toHaveBeenCalledTimes(1);
  expect(mocks.startTurn.mock.calls[0]![0]).toMatchObject({ input: { threadId: "thread-2" } });
  expect(
    (
      mocks.startTurn.mock.calls[0]![0] as {
        input: { message: { context: { records: Array<{ kind: string }> } } };
      }
    ).input.message.context.records.filter((record) => record.kind === "preview-annotation"),
  ).toMatchObject([{ comment: "Other thread" }]);

  await screen.rerender(harness(threadRef));
  await expect.element(page.getByText("1 comment ready")).toBeVisible();
});

it("keeps a half-written comment waiting when the view switches", async () => {
  mocks.startTurn.mockClear();
  const elementPick = vi.fn<ServerBrowserHandle["elementPick"]>();
  const surface = {
    elementPick,
    focusPage: vi.fn(),
    canvas: () => document.querySelector("canvas"),
  } as unknown as ServerBrowserHandle;
  let deliver: (result: PreviewElementPickResult) => void = () => {};
  await using _screen = await render(
    <Harness
      surface={surface}
      onPick={(handler) => (deliver = handler)}
      onPageKey={vi.fn()}
      onAppKey={vi.fn()}
    />,
    { router: false },
  );
  const box = page.getByRole("textbox", { name: "Comment on this element" });

  await page.getByRole("button", { name: "Annotate" }).click();
  const request = elementPick.mock.calls.at(-1)![0] as { id: string };
  await act(() =>
    deliver({ id: request.id, pick: pick("h3", { x: 10, y: 10, width: 40, height: 20 }) }),
  );
  await userEvent.type(box, "Half written");
  await page.getByRole("button", { name: "Switch view" }).click();

  expect(box.query()).toBeNull();
  await expect.element(page.getByText("1 comment ready")).toBeVisible();
  expect(elementPick).toHaveBeenLastCalledWith({ type: "cancelPick" });
  await page.getByRole("button", { name: "Send all" }).click();
  expect(mocks.startTurn).toHaveBeenCalledTimes(1);
});

it("ends pick mode once a comment is sent, keeps it when the box closes, and Annotate starts a new pick", async () => {
  mocks.startTurn.mockClear();
  const elementPick = vi.fn<ServerBrowserHandle["elementPick"]>();
  const surface = {
    elementPick,
    focusPage: vi.fn(),
    canvas: () => document.querySelector("canvas"),
  } as unknown as ServerBrowserHandle;
  let deliver: (result: PreviewElementPickResult) => void = () => {};
  await using _screen = await render(
    <Harness
      surface={surface}
      onPick={(handler) => (deliver = handler)}
      onPageKey={vi.fn()}
      onAppKey={vi.fn()}
    />,
    { router: false },
  );
  const annotate = page.getByRole("button", { name: "Annotate" });
  const box = page.getByRole("textbox", { name: "Comment on this element" });
  const pickNext = (label: string) => {
    const request = elementPick.mock.calls.at(-1)![0] as { id: string };
    expect(request).toEqual({ type: "pickElement", id: expect.any(String) });
    return act(() =>
      deliver({ id: request.id, pick: pick(label, { x: 10, y: 10, width: 40, height: 20 }) }),
    );
  };

  await annotate.click();
  await expect.element(annotate).toHaveAttribute("aria-pressed", "true");
  await pickNext("h3");
  await userEvent.type(box, "Bigger{Meta>}{Enter}{/Meta}");
  expect(mocks.startTurn).toHaveBeenCalledTimes(1);
  // The page's picker is told to stop, so it no longer highlights what the mouse is over.
  expect(elementPick).toHaveBeenLastCalledWith({ type: "cancelPick" });
  await expect.element(annotate).toHaveAttribute("aria-pressed", "false");

  // Annotate again is a fresh pick; closing its box keeps that one armed for the next element.
  await annotate.click();
  await expect.element(annotate).toHaveAttribute("aria-pressed", "true");
  await pickNext("p.price");
  await userEvent.type(box, "never mind{Escape}");
  expect(box.query()).toBeNull();
  expect(elementPick).not.toHaveBeenLastCalledWith({ type: "cancelPick" });
  await expect.element(annotate).toHaveAttribute("aria-pressed", "true");
  await pickNext("h3");
  await expect.element(box).toBeVisible();
  expect(mocks.startTurn).toHaveBeenCalledTimes(1);
});

/** Picks `label` once Annotate is armed, as the page answers a click. */
function pickHarness(props: { readonly sendComposer?: () => void }) {
  mocks.startTurn.mockClear();
  const elementPick = vi.fn<ServerBrowserHandle["elementPick"]>();
  const surface = {
    elementPick,
    focusPage: vi.fn(),
    canvas: () => document.querySelector("canvas"),
  } as unknown as ServerBrowserHandle;
  let deliver: (result: PreviewElementPickResult) => void = () => {};
  const view = (
    <Harness
      surface={surface}
      onPick={(handler) => (deliver = handler)}
      onPageKey={vi.fn()}
      onAppKey={vi.fn()}
      {...props}
    />
  );
  const pickNext = (label: string) => {
    const request = elementPick.mock.calls.at(-1)![0] as { id: string };
    return act(() =>
      deliver({ id: request.id, pick: pick(label, { x: 10, y: 10, width: 40, height: 20 }) }),
    );
  };
  return { view, pickNext };
}

it("puts picked elements in the chat box beside what is typed there, comment or not", async () => {
  const sendComposer = vi.fn();
  const { view, pickNext } = pickHarness({ sendComposer });
  const draft = () => useComposerDraftStore.getState().getComposerDraft(threadRef);
  useComposerDraftStore.getState().setPrompt(threadRef, "Make both match");
  await using _screen = await render(view, { router: false });
  const box = page.getByRole("textbox", { name: "Comment on this element" });

  await page.getByRole("button", { name: "Annotate" }).click();
  await pickNext("h3");
  await userEvent.type(box, "Too big{Enter}");
  await pickNext("p.price");
  await page.getByRole("button", { name: "Add" }).click();

  await vi.waitFor(() => expect(draft()?.previewAnnotations).toHaveLength(2));
  expect(draft()?.previewAnnotations).toMatchObject([
    { comment: "Too big", pageDetails: { targetSummary: 'h3, text "Pro"' } },
    { comment: "", pageDetails: { targetSummary: 'p.price, text "Pro"' } },
  ]);
  expect(draft()?.prompt).toContain("Make both match");
  expect(draft()?.prompt.match(/t3-context:/g)).toHaveLength(2);
  expect(draft()?.images.map((image) => image.id)).toEqual(
    draft()?.previewAnnotations.map((annotation) => annotation.id),
  );
  // Nothing leaves until the user sends, and no second place holds the comments.
  expect(sendComposer).not.toHaveBeenCalled();
  expect(mocks.startTurn).not.toHaveBeenCalled();
  expect(page.getByRole("button", { name: "Send all" }).query()).toBeNull();

  await pickNext("button");
  await userEvent.type(box, "And this{Meta>}{Enter}{/Meta}");
  await vi.waitFor(() => expect(sendComposer).toHaveBeenCalledTimes(1));
  expect(draft()?.previewAnnotations).toHaveLength(3);
});

it("sends one note for all comments where no chat box shows", async () => {
  const { view, pickNext } = pickHarness({});
  await using _screen = await render(view, { router: false });
  await page.getByRole("button", { name: "Annotate" }).click();
  await pickNext("h3");
  await page.getByRole("button", { name: "Add" }).click();
  await pickNext("p.price");
  await page.getByRole("button", { name: "Add" }).click();
  await expect.element(page.getByText("2 comments ready")).toBeVisible();

  await userEvent.type(
    page.getByRole("textbox", { name: "Note for all comments" }),
    "Make both match{Enter}",
  );
  await vi.waitFor(() => expect(mocks.startTurn).toHaveBeenCalledTimes(1));
  const { message } = (
    mocks.startTurn.mock.calls[0]![0] as {
      input: { message: { text: string; context: { records: Array<{ kind: string }> } } };
    }
  ).input;
  expect(message.text).toMatch(/\n\nMake both match$/);
  expect(
    message.context.records.filter((record) => record.kind === "preview-annotation"),
  ).toHaveLength(2);
  await expect.element(page.getByText("2 comments ready")).not.toBeInTheDocument();
});
