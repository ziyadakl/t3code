import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PreviewCommentId } from "@t3tools/contracts/previewCommentThreads";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as PreviewCommentThreads from "../../../previewComments/PreviewCommentThreads.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as PreviewCommentsHandlers from "./handlers.ts";
import { PreviewCommentsToolkit } from "./tools.ts";

it.effect("the agent replies and resolves the calling thread's comment in one call", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("preview-comments-thread");
    const scope: McpInvocationContext.McpInvocationScope = {
      environmentId: EnvironmentId.make("preview-comments-environment"),
      requestNamespace: "preview-comments-provider-session",
      thread: {
        threadId,
        providerSessionId: "preview-comments-provider-session",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set(),
      issuedAt: 0,
    };
    const sql = yield* SqlClient.SqlClient;
    const payload = JSON.stringify({
      text: "Fix this",
      context: {
        version: 1,
        records: [{ version: 1, kind: "preview-annotation", contextId: "ctx-comment" }],
      },
    });
    yield* sql`
      INSERT INTO orchestration_v2_projection_messages (
        message_id, thread_id, role, streaming, created_at, updated_at, payload_json
      )
      VALUES ('message-1', ${threadId}, 'user', 0, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', ${payload})
    `;
    const comments = yield* PreviewCommentThreads.PreviewCommentThreads;
    const dependencies = Layer.mergeAll(
      Layer.succeed(PreviewCommentThreads.PreviewCommentThreads, comments),
      Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
      McpToolAccessTestkit.liveThreadsLayer,
    );
    const toolkit = yield* PreviewCommentsToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(PreviewCommentsHandlers.layer).pipe(
          Layer.provide(dependencies),
        ),
      ),
    );
    const call = (
      commentId: string,
      params: { readonly text?: string; readonly resolve?: boolean } = {},
    ) =>
      toolkit
        .handle("t3_preview_comment_reply", {
          commentId: PreviewCommentId.make(commentId),
          ...params,
        })
        .pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.provide(dependencies),
          Effect.map((results) => results.at(-1)?.result),
        );

    expect(yield* call("ctx-comment")).toMatchObject({
      _tag: "OrchestratorMcpFailure",
      code: "invalid_request",
    });
    expect(yield* call("ctx-typo", { text: "Done" })).toMatchObject({
      _tag: "PreviewCommentError",
    });
    expect(yield* call("ctx-comment", { text: "Made it blue", resolve: true })).toEqual({
      status: "resolved",
      replyCount: 1,
    });
    expect((yield* comments.list(threadId)).comments).toMatchObject([
      {
        status: "resolved",
        statusBy: "agent",
        replies: [{ author: "agent", text: "Made it blue" }],
      },
    ]);
  }).pipe(
    Effect.provide(
      PreviewCommentThreads.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(SqlitePersistence.layerMemory, NodeCrypto.layer)),
      ),
    ),
  ),
);
