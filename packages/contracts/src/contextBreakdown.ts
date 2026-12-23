import * as Schema from "effect/Schema";

import { IsoDateTime, ThreadId } from "./baseSchemas.ts";

export const ProviderContextBreakdownInput = Schema.Struct({ threadId: ThreadId });
export type ProviderContextBreakdownInput = typeof ProviderContextBreakdownInput.Type;

const ContextTokens = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const ContextLabel = Schema.String.check(Schema.isMaxLength(1024));

/** One row of Claude's /context table. `kind` classifies it; `id` is open so newer CLIs pass through. */
export const ProviderContextCategory = Schema.Struct({
  id: Schema.NullOr(ContextLabel),
  name: ContextLabel,
  tokens: ContextTokens,
  kind: Schema.Literals(["used", "free", "buffer", "deferred"]),
});
export type ProviderContextCategory = typeof ProviderContextCategory.Type;

export const ProviderContextItem = Schema.Struct({
  name: ContextLabel,
  /** MCP server, memory-file scope, or agent/skill source. */
  group: Schema.NullOr(ContextLabel),
  tokens: ContextTokens,
});
export type ProviderContextItem = typeof ProviderContextItem.Type;

/** What fills the agent's context window, as its own /context reports it. */
export const ProviderContextBreakdown = Schema.Struct({
  measuredAt: IsoDateTime,
  model: ContextLabel,
  totalTokens: ContextTokens,
  maxTokens: ContextTokens,
  /** Absent with auto-compaction off. */
  autoCompactThreshold: Schema.NullOr(ContextTokens),
  categories: Schema.Array(ProviderContextCategory),
  mcpTools: Schema.Array(ProviderContextItem),
  deferredMcpTools: Schema.Array(ProviderContextItem),
  /** Built-in tools whose schemas load on first use. */
  deferredSystemTools: Schema.Array(ProviderContextItem),
  memoryFiles: Schema.Array(ProviderContextItem),
  agents: Schema.Array(ProviderContextItem),
  skills: Schema.Array(ProviderContextItem),
});
export type ProviderContextBreakdown = typeof ProviderContextBreakdown.Type;

export const ProviderContextBreakdownResult = Schema.Struct({
  /** The live session's breakdown, else the thread's last saved one; null before any. */
  breakdown: Schema.NullOr(ProviderContextBreakdown),
});
export type ProviderContextBreakdownResult = typeof ProviderContextBreakdownResult.Type;

export class ProviderContextBreakdownError extends Schema.TaggedError<ProviderContextBreakdownError>()(
  "ProviderContextBreakdownError",
  {
    threadId: ThreadId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to read the context breakdown for thread ${this.threadId}.`;
  }
}
