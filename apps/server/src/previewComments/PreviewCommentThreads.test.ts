import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { PreviewCommentId } from "@t3tools/contracts/previewCommentThreads";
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
  it.effect(
    "lists sent comments, replies, resolves, reopens on the user's reply, and rejects unknown ids",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const record = (contextId: string, comment: string) => ({
          version: 1,
          kind: "preview-annotation",
          contextId,
          label: comment,
          annotationId: contextId,
          pageUrl: "http://localhost:3000/",
          pageTitle: "Pricing",
          comment,
          targetSummary: "button",
          styleChanges: [],
          elements: [{ big: "dropped from the list" }],
        });
        const message = (...records: ReadonlyArray<unknown>) =>
          JSON.stringify({ text: "Fix this", context: { version: 1, records } });
        const first = message(record(commentId, "Rename it"));
        // A reply repeats its comment's record; the thread's second comment rides with it.
        const replyWithSecond = message(
          record(commentId, "Rename it"),
          record("ctx-second-comment", "Make it purple"),
        );
        yield* sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, role, streaming, created_at, updated_at, payload_json
        )
        VALUES
          ('message-1', ${threadId}, 'user', 0, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', ${first}),
          ('message-2', ${threadId}, 'user', 0, '2026-12-01T00:00:01.000Z', '2026-12-01T00:00:01.000Z', '{not json'),
          ('message-3', ${threadId}, 'user', 0, '2026-12-01T00:00:02.000Z', '2026-12-01T00:00:02.000Z', ${replyWithSecond})
      `;
        const service = yield* PreviewCommentThreads.PreviewCommentThreads;
        const pull = yield* Stream.toPull(service.subscribe(threadId));

        const [initial] = yield* pull;
        assert.deepEqual(
          initial?.records.map((sent) => [sent.contextId, sent.comment, "elements" in sent]),
          [
            [commentId, "Rename it", false],
            ["ctx-second-comment", "Make it purple", false],
          ],
        );
        assert.deepEqual(initial?.comments, []);

        yield* service.reply({ threadId, commentId, author: "user", text: "Still red" });
        assert.equal((yield* pull)[0].comments[0]?.replies.length, 1);

        const resolved = yield* service.reply({
          threadId,
          commentId,
          author: "agent",
          text: "Done",
          status: "resolved",
        });
        assert.deepEqual(
          resolved.replies.map(({ author, text }) => [author, text]),
          [
            ["user", "Still red"],
            ["agent", "Done"],
          ],
        );
        assert.equal(resolved.status, "resolved");
        assert.equal(resolved.statusBy, "agent");
        assert.deepEqual((yield* pull)[0].comments, [resolved]);

        const reopened = yield* service.reply({
          threadId,
          commentId,
          author: "user",
          text: "Not yet",
        });
        assert.equal(reopened.status, "open");
        assert.equal(reopened.statusBy, "user");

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
