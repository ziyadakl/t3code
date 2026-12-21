import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../persistence/Migrations.ts";
import { readScheduledTaskRunLengths, summarizeRunLengths } from "./runLengths.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

const MINUTE = 60_000;
const at = (minutes: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(Date.UTC(2026, 11, 1) + minutes * MINUTE));

layer("scheduled task run lengths", (it) => {
  it.effect("measures completed scheduled runs to the later of run end and helper end", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      let ordinal = 0;
      const insertRun = (input: {
        readonly taskId: string | null;
        readonly status?: string;
        readonly start: number;
        readonly end: number | null;
        readonly helperEnd?: number;
      }) =>
        Effect.gen(function* () {
          ordinal += 1;
          const runId = `run-${ordinal}`;
          const messageId = `message-${ordinal}`;
          yield* sql`
            INSERT INTO orchestration_v2_projection_runs (
              run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json
            ) VALUES (
              ${runId}, 'thread', ${ordinal}, 'codex', ${input.status ?? "completed"},
              ${at(input.start)}, ${input.end === null ? null : at(input.end)},
              ${JSON.stringify({ userMessageId: messageId, startedAt: at(input.start) })}
            )
          `;
          yield* sql`
            INSERT INTO orchestration_v2_projection_messages (
              message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json
            ) VALUES (
              ${messageId}, 'thread', ${runId}, 'user', 0, ${at(input.start)}, ${at(input.start)},
              ${JSON.stringify(input.taskId === null ? {} : { scheduledTaskId: input.taskId })}
            )
          `;
          if (input.helperEnd !== undefined) {
            yield* sql`
              INSERT INTO orchestration_v2_projection_subagents (
                subagent_id, thread_id, run_id, parent_node_id, provider, origin, status,
                started_at, completed_at, updated_at, payload_json
              ) VALUES (
                ${`helper-${ordinal}`}, 'thread', ${runId}, 'node', 'codex', 'provider',
                'completed', ${at(input.start)}, ${at(input.helperEnd)}, ${at(input.helperEnd)}, '{}'
              )
            `;
          }
        });

      yield* insertRun({ taskId: "sync", start: 0, end: 20 });
      yield* insertRun({ taskId: "sync", start: 100, end: 130, helperEnd: 211 });
      yield* insertRun({ taskId: "sync", start: 300, end: 349 });
      // Not counted: still running, failed, or sent by hand.
      yield* insertRun({ taskId: "sync", status: "running", start: 400, end: null });
      yield* insertRun({ taskId: "sync", status: "failed", start: 500, end: 900 });
      yield* insertRun({ taskId: null, start: 600, end: 1600 });
      yield* insertRun({ taskId: "watcher", start: 0, end: 1, helperEnd: 0 });

      const lengths = yield* readScheduledTaskRunLengths();
      assert.deepEqual(lengths.get("sync"), {
        typicalRunMs: 49 * MINUTE,
        longestRunMs: 111 * MINUTE,
      });
      assert.deepEqual(lengths.get("watcher"), { typicalRunMs: MINUTE, longestRunMs: MINUTE });
      assert.strictEqual(lengths.size, 2);
    }),
  );
});

it("takes the median of an even sample and ignores impossible lengths", () => {
  assert.deepEqual(summarizeRunLengths([10, 40, 20, 30, Number.NaN, -5]), {
    typicalRunMs: 25,
    longestRunMs: 40,
  });
  assert.strictEqual(summarizeRunLengths([]), undefined);
});
