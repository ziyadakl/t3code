import { EnvironmentId, ThreadId, type PreviewDirectOpenResult } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Redacted from "effect/Redacted";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../../../test/render";
import { usePreviewFastView } from "./usePreviewFastView";

const FRAME_ORIGIN = "http://127.0.0.1:10151";

const mocks = vi.hoisted(() => ({
  directOpen: vi.fn(),
  directClose: vi.fn(async (_input: unknown) => ({ _tag: "Success" as const, value: undefined })),
}));
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: { label: string }) =>
    command.label.includes("direct-open") ? mocks.directOpen : mocks.directClose,
}));

const available = (): PreviewDirectOpenResult => ({
  _tag: "available",
  origin: FRAME_ORIGIN,
  listenerPort: 10151,
  ticket: Redacted.make("ticket-1"),
  expiresAt: DateTime.makeUnsafe(0),
});

function setup(result: PreviewDirectOpenResult) {
  mocks.directOpen.mockReset();
  mocks.directOpen.mockResolvedValue({ _tag: "Success", value: result });
  return vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
}

function Harness(props: { readonly onFollow: (url: string) => void }) {
  const fast = usePreviewFastView({
    threadRef: { environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("thread-1") },
    runtimeTabId: "tab-1",
    tabUrl: "http://localhost:5173/dashboard?tab=1",
    enabled: true,
    baseUrl: "http://127.0.0.1:3773/",
    onFollow: props.onFollow,
  });
  return (
    <div>
      <output aria-label="Address">{fast.location?.url ?? ""}</output>
      <output aria-label="Fallback">{fast.fallbackReason ?? ""}</output>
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
