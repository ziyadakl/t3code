import type { PreviewElementPickResult } from "@t3tools/client-runtime/preview/server-browser-stream";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import type { ServerBrowserHandle } from "~/browser/ServerBrowserSurface";
import { act, render } from "../../../../test/render";
import { useServerElementPick } from "./useServerElementPick";

const mocks = vi.hoisted(() => ({
  startTurn: vi.fn(async (_input: unknown) => ({ _tag: "Success" as const, value: undefined })),
}));
vi.mock("~/state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => mocks.startTurn,
}));
vi.mock("~/state/entities", () => ({
  useQuietThreadShell: () => ({ runtimeMode: "full-access", interactionMode: "default" }),
}));

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
};
const PAYLOAD = 'Page: http://localhost:5173/pricing\nLocation: main > div.card\nText: "Pro"';

function Harness(props: {
  readonly surface: ServerBrowserHandle;
  readonly onPick: (handler: (result: PreviewElementPickResult) => void) => void;
  readonly onPageKey: () => void;
  readonly onAppKey: (key: string) => void;
}) {
  const surfaceRef = useRef(props.surface);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pick = useServerElementPick({ threadRef, runtimeTabId: "tab-1", surfaceRef, containerRef });
  props.onPick(pick.onPick);
  return (
    <div onKeyDown={(event) => props.onAppKey(`${event.shiftKey ? "Shift+" : ""}${event.key}`)}>
      <button type="button" onClick={pick.toggle}>
        Annotate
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

it("arms the page, opens a comment box at the pick, sends it with mode auto, and keeps picking", async () => {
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

  await page.getByRole("button", { name: "Annotate" }).click();
  const firstArm = elementPick.mock.calls[0]![0];
  expect(firstArm).toEqual({ type: "pickElement", id: expect.any(String) });
  const pickId = (firstArm as { id: string }).id;

  await act(() =>
    deliver({
      id: pickId,
      pick: {
        payload: PAYLOAD,
        label: "div.card.featured",
        rect: { x: 100, y: 50, width: 200, height: 80 },
        viewport: { width: 1600, height: 1200 },
      },
    }),
  );
  // Picking stays on: a fresh request went out for the next element.
  expect(elementPick.mock.calls[1]![0]).toEqual({ type: "pickElement", id: expect.any(String) });
  await expect.element(page.getByText("div.card.featured")).toBeVisible();

  const box = page.getByRole("textbox", { name: "Comment on this element" });
  await userEvent.type(box, "Make this bigger{Shift>}{Enter}{/Shift}please{Enter}");

  expect(mocks.startTurn).toHaveBeenCalledTimes(1);
  expect(mocks.startTurn.mock.calls[0]![0]).toMatchObject({
    environmentId: "env-1",
    input: {
      threadId: "thread-1",
      message: { role: "user", text: `Make this bigger\nplease\n\n${PAYLOAD}`, attachments: [] },
      runtimeMode: "full-access",
      interactionMode: "default",
      dispatchMode: "auto",
    },
  });
  await expect.element(page.getByRole("status")).toHaveTextContent("Sent");
  expect(page.getByRole("textbox", { name: "Comment on this element" }).query()).toBeNull();

  const nextId = (elementPick.mock.calls[1]![0] as { id: string }).id;
  await act(() =>
    deliver({
      id: nextId,
      pick: {
        payload: PAYLOAD,
        label: "button#choose",
        rect: { x: 10, y: 10, width: 40, height: 20 },
        viewport: { width: 1600, height: 1200 },
      },
    }),
  );
  await userEvent.type(
    page.getByRole("textbox", { name: "Comment on this element" }),
    "draft{Escape}",
  );
  expect(page.getByRole("textbox", { name: "Comment on this element" }).query()).toBeNull();
  expect(mocks.startTurn).toHaveBeenCalledTimes(1);
  expect(elementPick).not.toHaveBeenCalledWith({ type: "cancelPick" });

  // Typing in the box never reached the page's key field; sending Enter and Escape stayed in the box.
  expect(onPageKey).not.toHaveBeenCalled();
  expect(appKeys).not.toContain("Enter");
  expect(appKeys).not.toContain("Escape");

  await page.getByRole("button", { name: "Annotate" }).click();
  expect(elementPick).toHaveBeenLastCalledWith({ type: "cancelPick" });
});
