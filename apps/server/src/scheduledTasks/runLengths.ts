import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Recent runs only, so a task whose work changed is judged by what it does now. */
const RUN_LENGTH_SAMPLE_SIZE = 30;

export interface ScheduledTaskRunLength {
  readonly typicalRunMs: number;
  readonly longestRunMs: number;
}

export function summarizeRunLengths(
  durationsMs: ReadonlyArray<number>,
): ScheduledTaskRunLength | undefined {
  const sorted = durationsMs
    .filter((ms) => Number.isFinite(ms) && ms >= 0)
    .toSorted((a, b) => a - b);
  if (sorted.length === 0) return undefined;
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
  return { typicalRunMs: Math.round(median), longestRunMs: Math.round(sorted.at(-1)!) };
}

interface RunTimingRow {
  readonly task_id: string;
  readonly started_at: string;
  readonly ended_at: string;
}

/**
 * Each completed run a scheduled task sent, newest first, capped per task. A run ends when its
 * last helper agent does, since helpers can outlive the turn that started them.
 */
export const readScheduledTaskRunLengths = Effect.fn("ScheduledTaskService.readRunLengths")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<RunTimingRow>`
      SELECT task_id, started_at, ended_at FROM (
        SELECT
          timed.task_id,
          timed.started_at,
          max(timed.run_end, coalesce(timed.helper_end, '')) AS ended_at,
          row_number() OVER (PARTITION BY timed.task_id ORDER BY timed.started_at DESC) AS recency
        FROM (
          SELECT
            json_extract(message.payload_json, '$.scheduledTaskId') AS task_id,
            coalesce(json_extract(run.payload_json, '$.startedAt'), run.requested_at) AS started_at,
            coalesce(run.completed_at, json_extract(run.payload_json, '$.completedAt')) AS run_end,
            (
              SELECT max(helper.completed_at) FROM orchestration_v2_projection_subagents helper
              WHERE helper.run_id = run.run_id
            ) AS helper_end
          FROM orchestration_v2_projection_messages message
          JOIN orchestration_v2_projection_runs run ON run.run_id = message.run_id
          WHERE message.role = 'user'
            AND json_extract(message.payload_json, '$.scheduledTaskId') IS NOT NULL
            AND json_extract(run.payload_json, '$.userMessageId') = message.message_id
            AND run.status = 'completed'
        ) timed
        WHERE timed.run_end IS NOT NULL
      )
      WHERE recency <= ${RUN_LENGTH_SAMPLE_SIZE}
    `.pipe(NodeSqliteClient.readOnly);
    const durations = new Map<string, number[]>();
    for (const row of rows) {
      const ms = Date.parse(row.ended_at) - Date.parse(row.started_at);
      if (!Number.isFinite(ms)) continue;
      const list = durations.get(row.task_id);
      if (list) list.push(ms);
      else durations.set(row.task_id, [ms]);
    }
    const lengths = new Map<string, ScheduledTaskRunLength>();
    for (const [taskId, list] of durations) {
      const summary = summarizeRunLengths(list);
      if (summary) lengths.set(taskId, summary);
    }
    return lengths as ReadonlyMap<string, ScheduledTaskRunLength>;
  },
);
