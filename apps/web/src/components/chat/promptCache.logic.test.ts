import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { derivePromptCacheWindow, readPromptCache } from "./promptCache.logic";

const expiresAt = "2026-12-24T01:00:00.000Z";
const updatedAt = "2026-12-24T00:00:05.000Z";
const cache = { expiresAt, ttlMs: 60 * 60_000 };
const read = (secondsLeft: number) =>
  readPromptCache(cache, Date.parse(expiresAt) - secondsLeft * 1000);

describe("readPromptCache", () => {
  it("counts minutes, turns low at ten, and counts seconds from two", () => {
    expect(read(52 * 60 + 30)).toMatchObject({ kind: "minutes", minutes: 52, low: false });
    expect(read(10 * 60 + 1)).toMatchObject({ kind: "minutes", minutes: 10, low: false });
    expect(read(10 * 60)).toMatchObject({ kind: "minutes", minutes: 10, low: true });
    expect(read(121)).toMatchObject({ kind: "minutes", minutes: 2, low: true });
    expect(read(120)).toMatchObject({ kind: "seconds", clock: "2:00" });
    expect(read(62)).toMatchObject({ kind: "seconds", clock: "1:02" });
    expect(read(1)).toMatchObject({ kind: "seconds", clock: "0:01" });
    expect(read(0)).toEqual({ kind: "expired" });
  });

  it("drains with the time left and never overfills when the clocks disagree", () => {
    expect(read(30 * 60)).toMatchObject({ fill: 50 });
    expect(read(61 * 60)).toMatchObject({ minutes: 60, fill: 100 });
  });
});

describe("derivePromptCacheWindow", () => {
  const account = ProviderInstanceId.make("claudeAgent");
  const opus = { instanceId: account, model: "claude-opus-5-6" };
  const sonnet = { instanceId: account, model: "claude-sonnet-5-6" };
  const usage = {
    usedTokens: 138_000,
    promptCacheTtlMs: cache.ttlMs,
    promptCacheExpiresAt: expiresAt,
    updatedAt,
  };
  // Opus reported the cache; a Sonnet run has started since and reported nothing yet.
  const projection = {
    providerTurns: [
      { runAttemptId: "attempt-1", tokenUsage: usage },
      { runAttemptId: "attempt-2" },
    ],
    attempts: [
      { id: "attempt-1", runId: "run-1" },
      { id: "attempt-2", runId: "run-2" },
    ],
    runs: [
      { id: "run-1", modelSelection: opus },
      { id: "run-2", modelSelection: sonnet },
    ],
  } as unknown as NonNullable<Parameters<typeof derivePromptCacheWindow>[0]["projection"]>;
  const input = { projection, usage, contextWindow: { updatedAt }, next: opus };

  it("belongs to the run that reported it, not the newest run", () => {
    expect(derivePromptCacheWindow(input)).toEqual(cache);
    expect(derivePromptCacheWindow({ ...input, next: sonnet })).toBeNull();
  });

  it("is gone on another account, in a new conversation, and after a compaction", () => {
    const otherAccount = { ...opus, instanceId: ProviderInstanceId.make("claude-two") };
    expect(derivePromptCacheWindow({ ...input, next: otherAccount })).toBeNull();
    expect(derivePromptCacheWindow({ ...input, next: null })).toBeNull();
    const compacted = { updatedAt: "2026-12-24T00:10:00.000Z" };
    expect(derivePromptCacheWindow({ ...input, contextWindow: compacted })).toBeNull();
  });

  it("is unknown without a reported expiry or the run behind it", () => {
    const silent = { usedTokens: 138_000, updatedAt };
    expect(derivePromptCacheWindow({ ...input, usage: silent })).toBeNull();
    expect(derivePromptCacheWindow({ ...input, usage: { ...usage } })).toBeNull();
  });
});
