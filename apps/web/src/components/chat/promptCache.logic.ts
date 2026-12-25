import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import type { OrchestrationV2ProviderTurnTokenUsage } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

const MINUTE_MS = 60_000;
/** The row turns yellow for the last ten minutes. */
const LOW_MS = 10 * MINUTE_MS;
/** The row counts seconds for the last two minutes. */
const SECONDS_MS = 2 * MINUTE_MS;

export interface PromptCacheWindow {
  readonly expiresAt: string;
  readonly ttlMs: number;
}

/**
 * The prompt cache the next message would read, or null when there is none or its expiry is
 * unknown. A compaction newer than the usage report replaced the cached conversation. The cache
 * belongs to the account and model of the run that reported it, so `next` must match both; pass
 * null when the next message starts another conversation.
 */
export function derivePromptCacheWindow(input: {
  readonly projection: Pick<ThreadStructure, "providerTurns" | "attempts" | "runs"> | null;
  readonly usage: OrchestrationV2ProviderTurnTokenUsage | null;
  readonly contextWindow: Pick<ContextWindowSnapshot, "updatedAt"> | null;
  readonly next: {
    readonly instanceId: ProviderInstanceId | null;
    readonly model: string | null;
  } | null;
}): PromptCacheWindow | null {
  const { projection, usage, contextWindow, next } = input;
  if (usage?.promptCacheExpiresAt === undefined || usage.promptCacheTtlMs === undefined) {
    return null;
  }
  if (contextWindow?.updatedAt !== usage.updatedAt) return null;
  if (!Number.isFinite(Date.parse(usage.promptCacheExpiresAt))) return null;
  const turn = projection?.providerTurns.find((entry) => entry.tokenUsage === usage);
  const attempt = projection?.attempts.find((entry) => entry.id === turn?.runAttemptId);
  const cached = projection?.runs.find((entry) => entry.id === attempt?.runId)?.modelSelection;
  if (cached === undefined || next === null) return null;
  if (cached.instanceId !== next.instanceId || cached.model !== next.model) return null;
  return { expiresAt: usage.promptCacheExpiresAt, ttlMs: usage.promptCacheTtlMs };
}

export type PromptCacheReading =
  | { readonly kind: "expired" }
  | {
      readonly kind: "minutes";
      readonly minutes: number;
      readonly low: boolean;
      readonly fill: number;
    }
  | { readonly kind: "seconds"; readonly clock: string; readonly low: true; readonly fill: number };

export function readPromptCache(cache: PromptCacheWindow, nowMs: number): PromptCacheReading {
  const left = Math.min(cache.ttlMs, Date.parse(cache.expiresAt) - nowMs);
  if (left <= 0) return { kind: "expired" };
  const fill = (left / cache.ttlMs) * 100;
  if (left > SECONDS_MS) {
    return { kind: "minutes", minutes: Math.floor(left / MINUTE_MS), low: left <= LOW_MS, fill };
  }
  const seconds = Math.ceil(left / 1000);
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return { kind: "seconds", clock, low: true, fill };
}
