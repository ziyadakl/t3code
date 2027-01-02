import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PreviewTabId, type PreviewDirectOpenResult } from "@t3tools/contracts/preview";
import * as DateTime from "effect/DateTime";
import * as Redacted from "effect/Redacted";
import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render } from "../../../../test/render";
import { usePreviewElementScreenshot } from "../serverElementPick/usePreviewElementScreenshot";
import { useServerElementPick } from "../serverElementPick/useServerElementPick";
import { usePreviewFastView } from "./usePreviewFastView";

const FRAME_ORIGIN = "http://127.0.0.1:10151";

const mocks = vi.hoisted(() => ({
  directOpen: vi.fn(),
  otherCommand: vi.fn(async (_input: unknown) => ({ _tag: "Success" as const, value: undefined })),
  elementScreenshot: vi.fn(),
  startTurn: vi.fn(async (_input: unknown) => ({ _tag: "Success" as const, value: undefined })),
}));
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: { label: string }) =>
    command.label.includes("direct-open")
      ? mocks.directOpen
      : command.label.includes("element-screenshot")
        ? mocks.elementScreenshot
        : mocks.otherCommand,
}));
vi.mock("~/state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => mocks.startTurn,
}));
vi.mock("~/state/entities", () => ({
  useQuietThreadShell: () => ({ runtimeMode: "full-access", interactionMode: "default" }),
  useProject: () => null,
}));

const available = (origin = FRAME_ORIGIN): PreviewDirectOpenResult => ({
  _tag: "available",
  origin,
  listenerPort: 10151,
  ticket: Redacted.make("ticket-1"),
  expiresAt: DateTime.makeUnsafe(0),
});

// A tab's fast view outlives its component, so each test has its own tab.
let testCount = 0;
let runtimeTab = "";

function setup(result: PreviewDirectOpenResult) {
  testCount += 1;
  runtimeTab = `tab-${testCount}`;
  mocks.directOpen.mockReset();
  mocks.directOpen.mockResolvedValue({ _tag: "Success", value: result });
  return vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
}

function Harness(props: {
  readonly onFollow: (url: string) => void;
  readonly tabId?: string;
  readonly isTabOpen?: () => boolean;
  readonly initialUrl?: string;
}) {
  const fast = usePreviewFastView({
    threadRef: { environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("thread-1") },
    runtimeTabId: props.tabId ?? runtimeTab,
    isTabOpen: props.isTabOpen ?? (() => false),
    tabUrl: "http://localhost:5173/dashboard?tab=1",
    enabled: true,
    initialUrl: props.initialUrl,
    baseUrl: "http://127.0.0.1:3773/",
    onFollow: props.onFollow,
  });
  return (
    <div>
      <output aria-label="Address">{fast.location?.url ?? ""}</output>
      <output aria-label="Fallback">{fast.fallbackReason ?? ""}</output>
      <button type="button" disabled={!fast.canGoBack} onClick={fast.back}>
        Back
      </button>
      <button type="button" onClick={fast.reload}>
        Reload
      </button>
      <button type="button" onClick={fast.toggle}>
        Switch view
      </button>
      <div style={{ position: "relative", width: 400, height: 300 }}>{fast.frame}</div>
    </div>
  );
}

const post = (data: unknown, origin: string, source: MessageEventSource | null) =>
  act(() => window.dispatchEvent(new MessageEvent("message", { data, origin, source })));

it("frames the tab's page and takes its location only from that frame", async () => {
  using fetch = setup(available());
  const onFollow = vi.fn();
  await using _screen = await render(<Harness onFollow={onFollow} />, {
    router: false, // The hook needs no route.
  });

  const frame = page.getByTitle("Fast view");
  await expect.element(frame).toBeInTheDocument();
  expect(mocks.directOpen).toHaveBeenCalledWith(
    { environmentId: "env-1", input: { port: 5173, baseUrl: "http://127.0.0.1:3773/" } },
    expect.anything(),
  );
  expect(fetch).toHaveBeenCalledWith(
    `${FRAME_ORIGIN}/__t3/ping`,
    expect.objectContaining({ credentials: "omit" }),
  );
  const element = frame.element() as HTMLIFrameElement;
  const src = new URL(element.src);
  expect(src.origin + src.pathname).toBe(`${FRAME_ORIGIN}/__t3/enter`);
  expect(Object.fromEntries(src.searchParams)).toEqual({
    ticket: "ticket-1",
    to: "/dashboard?tab=1",
    parent: window.location.origin,
  });

  const report = { type: "t3-preview:location", url: "http://localhost:5173/settings", title: "S" };
  await post(report, "http://127.0.0.1:9999", element.contentWindow);
  await post(report, FRAME_ORIGIN, window);
  await expect.element(page.getByLabelText("Address")).toHaveTextContent("");

  await post(report, FRAME_ORIGIN, element.contentWindow);
  await post(report, FRAME_ORIGIN, element.contentWindow);
  await expect
    .element(page.getByLabelText("Address"))
    .toHaveTextContent("http://localhost:5173/settings");
  expect(onFollow.mock.calls).toEqual([["http://localhost:5173/settings"]]);
});

it("keeps the video view and says why when the listener is unavailable", async () => {
  using _fetch = setup({ _tag: "unavailable", reason: "https-not-published" });
  await using _screen = await render(<Harness onFollow={vi.fn()} />, {
    router: false, // The hook needs no route.
  });

  await expect.element(page.getByLabelText("Fallback")).not.toHaveTextContent("");
  expect(page.getByTitle("Fast view").query()).toBeNull();
});

const loadedFrame = async () =>
  (await vi.waitFor(() => {
    const frame = document.querySelector("iframe");
    if (frame?.contentDocument?.readyState !== "complete") throw new Error("frame loading");
    return frame;
  })) as HTMLIFrameElement;

it("reloads the framed page in place so its history stays, and back waits for the page", async () => {
  // The frame shares this origin so the test can hear what the T3 page posts into it.
  using _fetch = setup(available(window.location.origin));
  await using _screen = await render(<Harness onFollow={vi.fn()} />, { router: false });
  const element = await loadedFrame();
  const heard: unknown[] = [];
  element.contentWindow!.addEventListener("message", (event) => heard.push(event.data));
  const back = page.getByRole("button", { name: "Back" });

  await expect.element(back).toBeDisabled();
  const report = {
    type: "t3-preview:location",
    url: "http://localhost:5173/dashboard?tab=1",
    title: "D",
    canGoBack: true,
    canGoForward: false,
  };
  await post(report, window.location.origin, element.contentWindow);
  await expect.element(back).toBeEnabled();

  await page.getByRole("button", { name: "Reload" }).click();
  await vi.waitFor(() => expect(heard).toEqual([{ type: "t3-preview:reload" }]));
  expect(document.querySelector("iframe")).toBe(element);
  expect(mocks.directOpen).toHaveBeenCalledTimes(1);
});

it("switching to video sends nothing, so the listener stays open for other viewers of the port", async () => {
  using _fetch = setup(available());
  mocks.otherCommand.mockClear();
  await using _screen = await render(<Harness onFollow={vi.fn()} />, { router: false });
  await expect.element(page.getByTitle("Fast view")).toBeInTheDocument();

  await page.getByRole("button", { name: "Switch view" }).click();
  await expect.element(page.getByTitle("Fast view")).not.toBeInTheDocument();
  expect(mocks.otherCommand).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Switch view" }).click();
});

it("keeps an idle page's listener open while it shows, and reopens it when a ping fails", async () => {
  using fetch = setup(available());
  let visibility: DocumentVisibilityState = "visible";
  using _visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockImplementation(() => visibility);
  using _timers = fakeTimers();
  await using screen = await render(<Harness onFollow={vi.fn()} />, { router: false });
  const frame = page.getByTitle("Fast view");
  await expect.element(frame).toBeInTheDocument();
  const report = { type: "t3-preview:location", url: "http://localhost:5173/settings", title: "S" };
  await post(report, FRAME_ORIGIN, (frame.element() as HTMLIFrameElement).contentWindow);
  const pings = () =>
    fetch.mock.calls.filter(([url]) => url === `${FRAME_ORIGIN}/__t3/ping`).length;
  expect(pings()).toBe(1);

  // Reading one page for ten minutes, with no request from it, keeps pinging the listener.
  await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
  expect(pings()).toBe(4);
  expect(fetch).toHaveBeenLastCalledWith(
    `${FRAME_ORIGIN}/__t3/ping`,
    expect.objectContaining({ credentials: "omit", cache: "no-store" }),
  );

  // One lost ping retries instead of reloading the frame and its unsent input.
  fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await act(() => vi.advanceTimersByTimeAsync(3 * 60_000));
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(pings()).toBe(6);
  expect(mocks.directOpen).toHaveBeenCalledTimes(1);

  // A hidden tab lets the listener go idle.
  visibility = "hidden";
  await act(() => document.dispatchEvent(new Event("visibilitychange")));
  await act(() => vi.advanceTimersByTimeAsync(20 * 60_000));
  expect(pings()).toBe(6);

  // Back on the tab, the closed listener fails its ping and retry, and the frame enters a fresh one.
  fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  mocks.directOpen.mockResolvedValueOnce({
    _tag: "Success",
    value: { ...available(), ticket: Redacted.make("ticket-2") },
  });
  visibility = "visible";
  await act(() => document.dispatchEvent(new Event("visibilitychange")));
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  await vi.waitFor(() =>
    expect(
      Object.fromEntries(new URL((frame.element() as HTMLIFrameElement).src).searchParams),
    ).toEqual({ ticket: "ticket-2", to: "/settings", parent: window.location.origin }),
  );
  expect(mocks.directOpen).toHaveBeenCalledTimes(2);

  await screen.unmount();
  const afterUnmount = pings();
  await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
  expect(pings()).toBe(afterUnmount);
});

const threadRef = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
};

/** The fast view's frame drives Annotate, as PreviewView wires it. */
function AnnotateHarness() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const screenshot = usePreviewElementScreenshot(threadRef);
  const fast = usePreviewFastView({
    threadRef,
    runtimeTabId: runtimeTab,
    isTabOpen: () => false,
    tabUrl: "http://localhost:5173/list",
    enabled: true,
    baseUrl: "http://127.0.0.1:3773/",
    onFollow: () => {},
  });
  const annotate = useServerElementPick({
    threadRef,
    surfaceKey: "tab-1",
    surface: () =>
      fast.picker && {
        ...fast.picker,
        screenshot: (pick) => screenshot(PreviewTabId.make("tab-1"), pick),
      },
    containerRef,
  });
  return (
    <div>
      <button type="button" aria-pressed={annotate.active} onClick={annotate.toggle}>
        Annotate
      </button>
      <div ref={containerRef} style={{ position: "relative", width: 400, height: 300 }}>
        {fast.frame}
        {annotate.overlay}
      </div>
    </div>
  );
}

const listPick = (overrides: Record<string, unknown> = {}) => ({
  pageUrl: "http://localhost:5173/list",
  pageTitle: "List",
  tagName: "li",
  label: "li.card",
  location: "main > ul.list > li.card",
  selector: "html > body > main > ul > li:nth-of-type(2)",
  text: "Item",
  html: '<li class="card">Item</li>',
  rect: { x: 8, y: 96, width: 384, height: 80 },
  viewport: { width: 400, height: 300 },
  ...overrides,
});

it("annotates the framed page: picks only from that frame, crops on the server tab, sends the app's URL", async () => {
  // The frame shares this origin so the test can hear what the T3 page posts into it.
  using _fetch = setup(available(window.location.origin));
  mocks.startTurn.mockClear();
  mocks.elementScreenshot.mockReset();
  mocks.elementScreenshot.mockResolvedValue({
    _tag: "Success",
    value: { dataUrl: "data:image/png;base64,iVBORw0KGgo=" },
  });
  await using _screen = await render(<AnnotateHarness />, { router: false });
  const element = (await vi.waitFor(() => {
    const frame = document.querySelector("iframe");
    if (frame?.contentDocument?.readyState !== "complete") throw new Error("frame loading");
    return frame;
  })) as HTMLIFrameElement;
  const frameWindow = element.contentWindow!;
  const heard: unknown[] = [];
  frameWindow.addEventListener("message", (event) => heard.push(event.data));
  const box = page.getByRole("textbox", { name: "Comment on this element" });
  const annotate = page.getByRole("button", { name: "Annotate" });

  await annotate.click();
  await vi.waitFor(() => expect(heard).toEqual([{ type: "t3-preview:pick-start" }]));
  // Escape must reach the picker inside the frame.
  expect(document.activeElement).toBe(element);

  // Another origin, another window, or a malformed pick never opens the box.
  await post({ type: "t3-preview:pick", result: listPick() }, "http://127.0.0.1:9999", frameWindow);
  await post({ type: "t3-preview:pick", result: listPick() }, window.location.origin, window);
  await post(
    { type: "t3-preview:pick", result: listPick({ rect: "nope" }) },
    window.location.origin,
    frameWindow,
  );
  expect(box.query()).toBeNull();

  await post({ type: "t3-preview:pick", result: listPick() }, window.location.origin, frameWindow);
  await expect.element(box).toBeVisible();
  await expect.element(page.getByText("li.card")).toBeVisible();
  expect(mocks.elementScreenshot).toHaveBeenCalledWith({
    environmentId: "env-1",
    input: {
      threadId: "thread-1",
      tabId: "tab-1",
      pageUrl: "http://localhost:5173/list",
      selector: "html > body > main > ul > li:nth-of-type(2)",
      tagName: "li",
      text: "Item",
    },
  });
  // Pick mode stays on for the next element, as on video.
  await vi.waitFor(() => expect(heard).toHaveLength(2));
  await userEvent.type(box, "Make the second card blue{Meta>}{Enter}{/Meta}");

  expect(mocks.startTurn).toHaveBeenCalledTimes(1);
  const message = (
    mocks.startTurn.mock.calls[0]![0] as {
      input: {
        message: {
          attachments: ReadonlyArray<{ type: string; dataUrl: string }>;
          context: { records: Array<{ kind: string }> };
        };
      };
    }
  ).input.message;
  expect(message.attachments).toMatchObject([
    { type: "image", dataUrl: "data:image/png;base64,iVBORw0KGgo=" },
  ]);
  expect(
    message.context.records.filter((record) => record.kind === "preview-annotation"),
  ).toMatchObject([
    {
      comment: "Make the second card blue",
      pageUrl: "http://localhost:5173/list",
      elements: [{ pageUrl: "http://localhost:5173/list" }],
    },
  ]);

  // Escape in the frame ends pick mode; the button disarms a pick it started.
  await post({ type: "t3-preview:pick-cancelled" }, window.location.origin, frameWindow);
  await expect.element(annotate).toHaveAttribute("aria-pressed", "false");
  await annotate.click();
  await annotate.click();
  await vi.waitFor(() =>
    expect(heard.slice(-2)).toEqual([
      { type: "t3-preview:pick-start" },
      { type: "t3-preview:pick-cancel" },
    ]),
  );
});

it("keeps a typed fast-view comment waiting when the next element is picked", async () => {
  using _fetch = setup(available(window.location.origin));
  mocks.startTurn.mockClear();
  mocks.elementScreenshot.mockReset();
  mocks.elementScreenshot.mockResolvedValue({ _tag: "Success", value: null });
  await using _screen = await render(<AnnotateHarness />, { router: false });
  const element = (await vi.waitFor(() => {
    const frame = document.querySelector("iframe");
    if (frame?.contentDocument?.readyState !== "complete") throw new Error("frame loading");
    return frame;
  })) as HTMLIFrameElement;
  const box = page.getByRole("textbox", { name: "Comment on this element" });

  await page.getByRole("button", { name: "Annotate" }).click();
  await post(
    { type: "t3-preview:pick", result: listPick() },
    window.location.origin,
    element.contentWindow,
  );
  await userEvent.type(box, "First card");
  await post(
    { type: "t3-preview:pick", result: listPick({ label: "li.other", selector: "#other" }) },
    window.location.origin,
    element.contentWindow,
  );
  await expect.element(page.getByText("li.other")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Send all (2)" })).toBeVisible();
  await userEvent.type(box, "Second card{Meta>}{Enter}{/Meta}");

  expect(mocks.startTurn).toHaveBeenCalledTimes(1);
  const records = (
    mocks.startTurn.mock.calls[0]![0] as {
      input: { message: { context: { records: Array<{ kind: string; comment?: string }> } } };
    }
  ).input.message.context.records.filter((record) => record.kind === "preview-annotation");
  expect(records.map((record) => record.comment)).toEqual(["First card", "Second card"]);
});

it("a page load in the frame ends Annotate, since it takes the picker with it", async () => {
  using _fetch = setup(available(window.location.origin));
  await using _screen = await render(<AnnotateHarness />, { router: false });
  const element = await loadedFrame();
  const annotate = page.getByRole("button", { name: "Annotate" });
  // A frame that reported stays up; one that never reports falls back to video after a while.
  await post(
    { type: "t3-preview:location", url: "http://localhost:5173/list", title: "List" },
    window.location.origin,
    element.contentWindow,
  );

  await annotate.click();
  await expect.element(annotate).toHaveAttribute("aria-pressed", "true");
  element.contentWindow!.location.reload();
  await expect.element(annotate).toHaveAttribute("aria-pressed", "false");
});

it("sends a fast-view comment without an image when the server tab cannot crop it", async () => {
  using _fetch = setup(available(window.location.origin));
  mocks.startTurn.mockClear();
  mocks.elementScreenshot.mockReset();
  mocks.elementScreenshot.mockResolvedValue({ _tag: "Success", value: null });
  await using _screen = await render(<AnnotateHarness />, { router: false });
  const element = (await vi.waitFor(() => {
    const frame = document.querySelector("iframe");
    if (frame?.contentDocument?.readyState !== "complete") throw new Error("frame loading");
    return frame;
  })) as HTMLIFrameElement;

  await page.getByRole("button", { name: "Annotate" }).click();
  await post(
    { type: "t3-preview:pick", result: listPick() },
    window.location.origin,
    element.contentWindow,
  );
  await userEvent.type(
    page.getByRole("textbox", { name: "Comment on this element" }),
    "Hi{Meta>}{Enter}{/Meta}",
  );

  expect(mocks.startTurn).toHaveBeenCalledTimes(1);
  expect(mocks.startTurn.mock.calls[0]![0]).toMatchObject({
    input: { message: { attachments: [] } },
  });
});

const SETTINGS = { type: "t3-preview:location", url: "http://localhost:5173/settings", title: "S" };

it.each([
  ["a thread without a browser", <p key="other">Another thread</p>],
  [
    "a thread with its own browser tab",
    <Harness key="other" tabId="other-tab" onFollow={vi.fn()} />,
  ],
])("keeps the page running while %s shows, and ends it with the tab", async (_name, other) => {
  using _fetch = setup(available(window.location.origin));
  let tabOpen = true;
  const isTabOpen = () => tabOpen;
  const view = <Harness isTabOpen={isTabOpen} onFollow={vi.fn()} />;
  await using screen = await render(view, { router: false });
  const element = await loadedFrame();
  await post(SETTINGS, window.location.origin, element.contentWindow);
  // Typed text, scroll and in-app state live in the page's own window.
  Object.assign(element.contentWindow!, { stillRunning: true });

  await screen.rerender(other);
  await expect.element(element).not.toBeVisible();
  await screen.rerender(view);

  await expect.element(element).toBeVisible();
  expect(element.contentWindow).toHaveProperty("stillRunning", true);
  await expect.element(page.getByLabelText("Address")).toHaveTextContent(SETTINGS.url);

  tabOpen = false;
  await screen.rerender(<p>Closed</p>);
  expect(element.isConnected).toBe(false);
});

it("returns to the page the user reached in a browser that cannot move a live frame", async () => {
  using _fetch = setup(available(window.location.origin));
  using _noMove = vi
    .spyOn(Element.prototype as unknown as { moveBefore: () => void }, "moveBefore")
    .mockImplementation(() => {
      throw new Error("unsupported");
    });
  const view = <Harness isTabOpen={() => true} onFollow={vi.fn()} />;
  await using screen = await render(view, { router: false });
  await post(SETTINGS, window.location.origin, (await loadedFrame()).contentWindow);
  await screen.rerender(<p>Another thread</p>);
  await vi.waitFor(() => expect(document.querySelector("iframe")).toBeNull());
  await screen.rerender(view);
  await vi.waitFor(() =>
    expect(new URL(document.querySelector("iframe")!.src).searchParams.get("to")).toBe("/settings"),
  );
});

it("opens the separate window on the page the sidebar showed, query included", async () => {
  using _fetch = setup(available());
  await using _screen = await render(
    <Harness initialUrl="http://localhost:5173/tracker?variant=J" onFollow={vi.fn()} />,
    { router: false },
  );
  const frame = page.getByTitle("Fast view");
  await expect.element(frame).toBeInTheDocument();
  expect(new URL((frame.element() as HTMLIFrameElement).src).searchParams.get("to")).toBe(
    "/tracker?variant=J",
  );
});
