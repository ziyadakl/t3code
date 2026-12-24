import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { OrchestrationV2ProviderTurnTokenUsage } from "@t3tools/contracts";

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
 * The provider's prompt cache for the conversation as it stands, or null when unknown. A
 * compaction newer than the usage report replaced the cached conversation, and the cache is per
 * model, so another selected model starts cold.
 */
export function derivePromptCacheWindow(input: {
  readonly usage: OrchestrationV2ProviderTurnTokenUsage | null;
  readonly contextWindow: Pick<ContextWindowSnapshot, "updatedAt"> | null;
  readonly cachedModel: string | null | undefined;
  readonly selectedModel: string | null;
}): PromptCacheWindow | null {
  const { usage, contextWindow, cachedModel, selectedModel } = input;
  if (usage?.promptCacheExpiresAt === undefined || usage.promptCacheTtlMs === undefined) {
    return null;
  }
  if (contextWindow?.updatedAt !== usage.updatedAt) return null;
  if (cachedModel != null && selectedModel !== null && cachedModel !== selectedModel) return null;
  if (!Number.isFinite(Date.parse(usage.promptCacheExpiresAt))) return null;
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
