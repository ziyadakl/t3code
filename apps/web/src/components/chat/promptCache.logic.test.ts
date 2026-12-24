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
  const usage = {
    usedTokens: 138_000,
    promptCacheTtlMs: cache.ttlMs,
    promptCacheExpiresAt: expiresAt,
    updatedAt,
  };
  const input = {
    usage,
    contextWindow: { updatedAt },
    cachedModel: "claude-opus-5-6",
    selectedModel: "claude-opus-5-6",
  };

  it("returns the reported expiry", () => {
    expect(derivePromptCacheWindow(input)).toEqual(cache);
  });

  it("is unknown without a report, after a compaction, and on another model", () => {
    expect(derivePromptCacheWindow({ ...input, usage: null })).toBeNull();
    expect(
      derivePromptCacheWindow({ ...input, usage: { usedTokens: 138_000, updatedAt } }),
    ).toBeNull();
    expect(
      derivePromptCacheWindow({
        ...input,
        contextWindow: { updatedAt: "2026-12-24T00:10:00.000Z" },
      }),
    ).toBeNull();
    expect(derivePromptCacheWindow({ ...input, selectedModel: "claude-sonnet-5-6" })).toBeNull();
  });
});
