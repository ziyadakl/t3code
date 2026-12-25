import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ComposerContextId,
  type PreviewAnnotationContextRecord,
} from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PreviewCommentThread } from "@t3tools/contracts/previewCommentThreads";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../../test/render";
import { PreviewCommentThreadSection } from "./PreviewCommentThreadSection";

const success = { _tag: "Success" as const, value: undefined };
const mocks = vi.hoisted(() => ({
  state: { supported: true, comments: [] as Array<unknown> },
  reply: vi.fn(),
  setStatus: vi.fn(),
  startTurn: vi.fn(),
}));
vi.mock("~/state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => mocks.startTurn,
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { label: string }) =>
    command.label.endsWith(":reply") ? mocks.reply : mocks.setStatus) as never,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: (() => ({
    runtimeMode: "full-access",
    interactionMode: "default",
  })) as never,
  useServerConfigs: (() =>
    new Map([
      [
        "env-1",
        { environment: { capabilities: { previewCommentThreads: mocks.state.supported } } },
      ],
    ])) as never,
}));
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((atom: unknown) => ({
    data: atom === null ? null : { threadId: "thread-1", comments: mocks.state.comments },
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      replyToPreviewComment: {
        ...actual.serverEnvironment.replyToPreviewComment,
        permissionAtom: (() => Atom.make(true)) as never,
      },
    },
  };
});

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
};
const record: PreviewAnnotationContextRecord = {
  version: 1,
  kind: "preview-annotation",
  contextId: ComposerContextId.make("comment-a"),
  label: "div.card",
  annotationId: "comment-a",
  pageUrl: "http://localhost:5173/pricing",
  pageTitle: "Pricing",
  comment: "Make this bigger",
  targetSummary: "div.card",
  styleChanges: [],
  screenshotContextId: ComposerContextId.make("comment-a"),
};
const thread: PreviewCommentThread = {
  commentId: record.contextId,
  status: "open",
  replies: [
    { id: "r1", author: "agent", text: "Bigger now?", createdAt: "2026-12-11T10:00:00.000Z" },
  ],
  updatedAt: "2026-12-11T10:00:00.000Z",
};

function setup() {
  mocks.state.supported = true;
  mocks.state.comments = [thread];
  mocks.reply.mockReset().mockResolvedValue(success);
  mocks.setStatus.mockReset().mockResolvedValue(success);
  mocks.startTurn.mockReset().mockResolvedValue(success);
}

it("stores a reply and starts a turn on the comment, resolves it, and hides without the server's support", async () => {
  setup();
  mocks.startTurn.mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Offline"))));
  // The section reads no route.
  await using screen = await render(
    <PreviewCommentThreadSection threadRef={threadRef} record={record} />,
    { router: false },
  );
  const box = page.getByRole("textbox", { name: "Reply to this comment" });
  await expect.element(page.getByText("Bigger now?")).toBeVisible();
  await expect.element(page.getByText("Agent")).toBeVisible();

  // The turn fails: the text stays, and the retry does not store the reply twice.
  await userEvent.type(box, "Still small{Enter}");
  await expect.element(page.getByRole("alert")).toHaveTextContent("Offline");
  await expect.element(box).toHaveValue("Still small");
  await userEvent.type(box, "{Enter}");
  await expect.element(box).toHaveValue("");

  expect(mocks.reply).toHaveBeenCalledTimes(1);
  expect(mocks.reply).toHaveBeenCalledWith({
    environmentId: "env-1",
    input: { threadId: "thread-1", commentId: "comment-a", text: "Still small" },
  });
  expect(mocks.startTurn).toHaveBeenCalledTimes(2);
  const turn = mocks.startTurn.mock.calls[1]![0] as {
    input: { message: { text: string; context: { records: Array<Record<string, unknown>> } } };
  };
  expect(turn).toMatchObject({
    environmentId: "env-1",
    input: { threadId: "thread-1", dispatchMode: "auto", message: { role: "user" } },
  });
  expect(turn.input.message.text).toMatch(/^Reply on \[div\.card\]\(.+\): Still small$/);
  expect(turn.input.message.context.records).toEqual([
    expect.objectContaining({ contextId: "comment-a", comment: "Make this bigger" }),
  ]);
  expect(turn.input.message.context.records[0]).not.toHaveProperty("screenshotContextId");

  await page.getByRole("button", { name: "Resolve" }).click();
  expect(mocks.setStatus).toHaveBeenCalledWith({
    environmentId: "env-1",
    input: { threadId: "thread-1", commentId: "comment-a", status: "resolved" },
  });

  mocks.state.supported = false;
  await screen.rerender(<PreviewCommentThreadSection threadRef={threadRef} record={record} />);
  expect(page.getByRole("button", { name: "Resolve" }).query()).toBeNull();
  expect(box.query()).toBeNull();
});
