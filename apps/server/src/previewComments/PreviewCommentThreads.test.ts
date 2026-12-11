import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { PreviewCommentId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PreviewCommentThreads from "./PreviewCommentThreads.ts";

const threadId = ThreadId.make("thread-preview-comments");
const commentId = PreviewCommentId.make("ctx-preview-comment");

const layer = it.layer(
  PreviewCommentThreads.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(SqlitePersistence.layerMemory, NodeCrypto.layer)),
  ),
);

layer("PreviewCommentThreads", (it) => {
  it.effect("replies, resolves, streams each change, and rejects ids that name no comment", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const payload = JSON.stringify({
        text: "Fix this",
        context: {
          version: 1,
          records: [{ version: 1, kind: "preview-annotation", contextId: commentId }],
        },
      });
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, role, streaming, created_at, updated_at, payload_json
        )
        VALUES
          ('message-1', ${threadId}, 'user', 0, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', ${payload}),
          ('message-2', ${threadId}, 'user', 0, '2026-12-01T00:00:01.000Z', '2026-12-01T00:00:01.000Z', '{not json')
      `;
      const service = yield* PreviewCommentThreads.PreviewCommentThreads;
      const pull = yield* Stream.toPull(service.subscribe(threadId));

      assert.deepEqual(yield* pull, [{ threadId, comments: [] }]);

      yield* service.reply({ threadId, commentId, author: "user", text: "Still red" });
      assert.equal((yield* pull)[0].comments[0]?.replies.length, 1);
      const replied = yield* service.reply({ threadId, commentId, author: "agent", text: "Done" });
      assert.deepEqual(
        replied.replies.map(({ author, text }) => [author, text]),
        [
          ["user", "Still red"],
          ["agent", "Done"],
        ],
      );
      assert.equal(replied.status, "open");
      assert.deepEqual((yield* pull)[0].comments, [replied]);

      const resolved = yield* service.setStatus({
        threadId,
        commentId,
        status: "resolved",
        by: "agent",
      });
      assert.equal(resolved.status, "resolved");
      assert.equal(resolved.statusBy, "agent");
      assert.equal(resolved.replies.length, 2);
      assert.deepEqual((yield* pull)[0].comments, [resolved]);

      const unknown = yield* service
        .reply({
          threadId,
          commentId: PreviewCommentId.make("ctx-typo"),
          author: "agent",
          text: "Done",
        })
        .pipe(Effect.flip);
      assert.include(unknown.message, 'No preview comment with id "ctx-typo"');
      const otherThread = yield* service
        .setStatus({
          threadId: ThreadId.make("thread-other"),
          commentId,
          status: "resolved",
          by: "user",
        })
        .pipe(Effect.flip);
      assert.include(otherThread.message, "No preview comment");
    }),
  );
});
