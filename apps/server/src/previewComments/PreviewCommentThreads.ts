/**
 * Reply threads and Open/Resolved on preview comments. A preview comment is a user message's
 * `preview-annotation` context record, named by its contextId; only comments someone replied
 * to or resolved have a row, so any other comment reads as open with no replies.
 */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { PreviewAnnotationContextRecord } from "@t3tools/contracts/composerContext";
import {
  PREVIEW_COMMENT_REPLIES_MAX,
  type PreviewCommentAuthor,
  PreviewCommentError,
  type PreviewCommentId,
  PreviewCommentReply,
  type PreviewCommentsSnapshot,
  type PreviewCommentStatus,
  PreviewCommentThread,
} from "@t3tools/contracts/previewCommentThreads";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as Struct from "effect/Struct";

interface ThreadRow {
  readonly commentId: string;
  readonly status: string;
  readonly statusBy: string | null;
  readonly repliesJson: string;
  readonly updatedAt: string;
}

const decodeThread = Schema.decodeUnknownEffect(PreviewCommentThread);
const decodeReplies = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(PreviewCommentReply)),
);

const encodeReply = Schema.encodeEffect(Schema.fromJsonString(PreviewCommentReply));

const isPreviewCommentError = Schema.is(PreviewCommentError);

// Only the fields a list row and a reply need; elements and style details can be large.
const decodeSlimRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    PreviewAnnotationContextRecord.mapFields(
      Struct.pick([
        "version",
        "contextId",
        "label",
        "kind",
        "annotationId",
        "pageUrl",
        "pageTitle",
        "comment",
        "targetSummary",
        "styleChanges",
      ]),
    ),
  ),
);

/** Storage and decoding failures keep their cause; the message says which step failed. */
const storageFailure = (message: string) =>
  Effect.mapError((cause: unknown) =>
    isPreviewCommentError(cause) ? cause : new PreviewCommentError({ message, cause }),
  );

export class PreviewCommentThreads extends Context.Service<
  PreviewCommentThreads,
  {
    readonly list: (
      threadId: ThreadId,
    ) => Effect.Effect<PreviewCommentsSnapshot, PreviewCommentError>;
    /** The current snapshot, then a fresh one after each change to that thread. */
    readonly subscribe: (
      threadId: ThreadId,
    ) => Stream.Stream<PreviewCommentsSnapshot, PreviewCommentError>;
    readonly reply: (input: {
      readonly threadId: ThreadId;
      readonly commentId: PreviewCommentId;
      readonly author: PreviewCommentAuthor;
      readonly text: string;
      /** Set with the reply in one write. A user's reply without it reopens the comment. */
      readonly status?: PreviewCommentStatus;
    }) => Effect.Effect<PreviewCommentThread, PreviewCommentError>;
    readonly setStatus: (input: {
      readonly threadId: ThreadId;
      readonly commentId: PreviewCommentId;
      readonly status: PreviewCommentStatus;
      readonly by: PreviewCommentAuthor;
    }) => Effect.Effect<PreviewCommentThread, PreviewCommentError>;
  }
>()("t3/previewComments/PreviewCommentThreads") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  // Changes are rare person or agent actions; every subscriber filters for its own thread.
  const changes = yield* PubSub.unbounded<ThreadId>();

  // Its own table rather than a numbered migration: the feature is fork-only,
  // and a migration number of ours would collide with upstream's next one.
  yield* sql`
    CREATE TABLE IF NOT EXISTS custom_preview_comment_threads (
      thread_id TEXT NOT NULL,
      comment_id TEXT NOT NULL,
      status TEXT NOT NULL,
      status_by TEXT,
      replies_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (thread_id, comment_id)
    )
  `;

  const columns = sql`
    comment_id AS "commentId", status, status_by AS "statusBy",
    replies_json AS "repliesJson", updated_at AS "updatedAt"
  `;

  // Per-row decoding is covered by the calling operation's span.
  const toThread = Effect.fnUntraced(function* (row: ThreadRow) {
    return yield* decodeThread({
      commentId: row.commentId,
      status: row.status,
      ...(row.statusBy === null ? {} : { statusBy: row.statusBy }),
      replies: yield* decodeReplies(row.repliesJson),
      updatedAt: row.updatedAt,
    });
  });

  // Reads upstream's message projection (a seam named in CUSTOM.md): a client has loaded only
  // the newest turns, so the thread's older comments come from here.
  const sentRecords = Effect.fnUntraced(function* (threadId: ThreadId) {
    const rows = yield* sql<{ readonly recordJson: string }>`
        SELECT record.value AS "recordJson"
        FROM orchestration_v2_projection_messages AS message,
          json_each(
            CASE WHEN json_valid(message.payload_json) THEN message.payload_json ELSE '{}' END,
            '$.context.records'
          ) AS record
        WHERE message.thread_id = ${threadId}
          AND message.role = 'user'
          AND instr(message.payload_json, 'preview-annotation') > 0
          AND json_extract(record.value, '$.kind') = 'preview-annotation'
        ORDER BY message.created_at, message.message_id, record.key
      `;
    const seen = new Set<string>();
    const records: PreviewAnnotationContextRecord[] = [];
    for (const { recordJson } of rows) {
      const record = Option.getOrUndefined(decodeSlimRecord(recordJson));
      // A reply message repeats its comment's record, so the first copy is the comment.
      if (record === undefined || seen.has(record.contextId)) continue;
      seen.add(record.contextId);
      records.push(record);
    }
    return records;
  });

  const list = Effect.fn("PreviewCommentThreads.list")(function* (threadId: ThreadId) {
    const rows = yield* sql<ThreadRow>`
        SELECT ${columns}
        FROM custom_preview_comment_threads
        WHERE thread_id = ${threadId}
        ORDER BY updated_at, comment_id
      `;
    return {
      threadId,
      records: yield* sentRecords(threadId),
      comments: yield* Effect.forEach(rows, toThread),
    };
  }, storageFailure("Could not read this thread's preview comments."));

  const subscribe: PreviewCommentThreads["Service"]["subscribe"] = (threadId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading so a change during the first read still re-emits.
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(list(threadId)),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((changed) => changed === threadId),
            Stream.mapEffect(() => list(threadId)),
          ),
        );
      }),
    );

  // Agents mistype ids, so only the contextId of a preview-annotation record on one of this
  // thread's user messages names a comment.
  const requireComment = Effect.fn("PreviewCommentThreads.requireComment")(function* (
    threadId: ThreadId,
    commentId: PreviewCommentId,
  ) {
    const found = yield* sql<{ readonly found: number }>`
        SELECT 1 AS found
        FROM orchestration_v2_projection_messages AS message,
          json_each(
            CASE WHEN json_valid(message.payload_json) THEN message.payload_json ELSE '{}' END,
            '$.context.records'
          ) AS record
        WHERE message.thread_id = ${threadId}
          AND message.role = 'user'
          AND instr(message.payload_json, ${commentId}) > 0
          AND json_extract(record.value, '$.kind') = 'preview-annotation'
          AND json_extract(record.value, '$.contextId') = ${commentId}
        LIMIT 1
      `;
    if (found.length === 0) {
      return yield* new PreviewCommentError({
        message: `No preview comment with id "${commentId}" in this thread. Pass the id from the comment's <context kind="preview-annotation" id="..."> exactly.`,
      });
    }
  }, storageFailure("Could not read this thread's messages."));

  const saved = Effect.fnUntraced(function* (threadId: ThreadId, rows: ReadonlyArray<ThreadRow>) {
    const [row] = rows;
    if (row === undefined) {
      return yield* new PreviewCommentError({
        message: `This comment already has ${PREVIEW_COMMENT_REPLIES_MAX} replies, the most it can hold.`,
      });
    }
    yield* PubSub.publish(changes, threadId);
    return yield* toThread(row);
  });

  const reply = Effect.fn("PreviewCommentThreads.reply")(function* (
    input: Parameters<PreviewCommentThreads["Service"]["reply"]>[0],
  ) {
    yield* Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId });
    yield* requireComment(input.threadId, input.commentId);
    const now = DateTime.formatIso(yield* DateTime.now);
    const entry = yield* encodeReply({
      id: yield* random.uuidV4(),
      author: input.author,
      text: input.text,
      createdAt: now,
    });
    // The user's reply asks for more work, so it reopens a resolved comment.
    const next = input.status ?? (input.author === "user" ? "open" : null);
    // One statement appends and sets the status, so concurrent replies never drop each other
    // and a reply that resolves never half-lands. At the cap it is skipped and returns no row.
    const rows = yield* sql<ThreadRow>`
        INSERT INTO custom_preview_comment_threads (
          thread_id, comment_id, status, status_by, replies_json, updated_at
        )
        VALUES (
          ${input.threadId}, ${input.commentId}, COALESCE(${next}, 'open'),
          CASE WHEN ${next} IS NULL THEN NULL ELSE ${input.author} END,
          json_array(json(${entry})), ${now}
        )
        ON CONFLICT (thread_id, comment_id) DO UPDATE SET
          replies_json = json_insert(replies_json, '$[#]', json(${entry})),
          status = COALESCE(${next}, status),
          status_by = CASE
            WHEN ${next} IS NULL OR ${next} = status THEN status_by
            ELSE ${input.author}
          END,
          updated_at = excluded.updated_at
        WHERE json_array_length(replies_json) < ${PREVIEW_COMMENT_REPLIES_MAX}
        RETURNING ${columns}
      `;
    return yield* saved(input.threadId, rows);
  }, storageFailure("Could not save the reply."));

  const setStatus = Effect.fn("PreviewCommentThreads.setStatus")(function* (
    input: Parameters<PreviewCommentThreads["Service"]["setStatus"]>[0],
  ) {
    yield* Effect.annotateCurrentSpan({ "orchestration_v2.thread_id": input.threadId });
    yield* requireComment(input.threadId, input.commentId);
    const now = DateTime.formatIso(yield* DateTime.now);
    const rows = yield* sql<ThreadRow>`
        INSERT INTO custom_preview_comment_threads (
          thread_id, comment_id, status, status_by, replies_json, updated_at
        )
        VALUES (${input.threadId}, ${input.commentId}, ${input.status}, ${input.by}, '[]', ${now})
        ON CONFLICT (thread_id, comment_id) DO UPDATE SET
          status = excluded.status,
          status_by = excluded.status_by,
          updated_at = excluded.updated_at
        RETURNING ${columns}
      `;
    return yield* saved(input.threadId, rows);
  }, storageFailure("Could not save the comment's status."));

  return PreviewCommentThreads.of({ list, subscribe, reply, setStatus });
});

export const layer = Layer.effect(PreviewCommentThreads, make);
