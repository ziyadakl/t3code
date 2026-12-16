import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { describe, expect, it } from "vite-plus/test";

import {
  buildContextMeterView,
  contextRingGeometry,
  deriveThreadContextWindow,
} from "./contextMeterModel";

function snapshot(overrides: Partial<ContextWindowSnapshot> = {}): ContextWindowSnapshot {
  return {
    usedTokens: 84_000,
    maxTokens: 200_000,
    totalProcessedTokens: null,
    inputTokens: null,
    cachedInputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    lastUsedTokens: null,
    lastInputTokens: null,
    lastCachedInputTokens: null,
    lastOutputTokens: null,
    lastReasoningOutputTokens: null,
    toolUses: null,
    durationMs: null,
    compactsAutomatically: null,
    autoCompactThreshold: null,
    cost: null,
    remainingTokens: 116_000,
    usedPercentage: 42,
    remainingPercentage: 58,
    updatedAt: "2026-12-16T00:00:00.000Z",
    ...overrides,
  };
}

describe("contextRingGeometry", () => {
  it("keeps every logo the same height and the ring inside the 44pt composer control", () => {
    for (const iconSize of [16, 20]) {
      const circle = contextRingGeometry("circle", iconSize, 44);
      const rect = contextRingGeometry("roundedRect4x5", iconSize, 44);
      expect(circle.logoSize).toBe(rect.logoSize);
      expect(circle.ringHeight).toBe(rect.ringHeight);
      expect(circle.box).toBeLessThanOrEqual(44);
      expect(rect.ringWidth / rect.ringHeight).toBeCloseTo(0.8);
    }
    // The approved design: a 16pt logo sits in a 34/40 ring, so the box is 16 * 40 / 17.6.
    expect(contextRingGeometry("circle", 16, 44)).toMatchObject({ logoSize: 16 });
    expect(contextRingGeometry("circle", 16, 44).box).toBeCloseTo(36.36, 2);
    // A 20pt logo would need a 45.5pt box, so it shrinks to fit 44.
    expect(contextRingGeometry("circle", 20, 44).box).toBe(44);
    expect(contextRingGeometry("circle", 20, 44).logoSize).toBeCloseTo(19.36, 2);
  });
});

describe("deriveThreadContextWindow", () => {
  // A thread that switched provider conversations: the earlier one reported last, but only the
  // active one describes the context the next message lands in.
  const projection = (activeProviderThreadId: string | null) =>
    ({
      thread: { id: "thread-1", activeProviderThreadId, forkedFrom: null },
      providerThreads: [
        { id: "provider-thread-earlier", contextUsage: null, updatedAt: null },
        { id: "provider-thread-current", contextUsage: null, updatedAt: null },
      ],
      providerTurns: [
        {
          providerThreadId: "provider-thread-current",
          runAttemptId: null,
          tokenUsage: { usedTokens: 84_000, maxTokens: 200_000, updatedAt: "2026-12-16T10:00:00Z" },
        },
        {
          providerThreadId: "provider-thread-earlier",
          runAttemptId: null,
          tokenUsage: {
            usedTokens: 150_000,
            maxTokens: 200_000,
            updatedAt: "2026-12-16T11:00:00Z",
          },
        },
      ],
      runs: [],
      attempts: [],
      contextTransfers: [],
      visibleTurnItems: [],
    }) as unknown as Parameters<typeof deriveThreadContextWindow>[0];

  it("reads the active provider conversation's newest report, not a newer one from another", () => {
    expect(deriveThreadContextWindow(projection("provider-thread-current"))).toMatchObject({
      usedTokens: 84_000,
      maxTokens: 200_000,
      usedPercentage: 42,
    });
  });

  it("falls back to the newest report of any conversation when none is active", () => {
    expect(deriveThreadContextWindow(projection(null))).toMatchObject({ usedTokens: 150_000 });
  });

  it("is null for a thread with no usage reported", () => {
    expect(
      deriveThreadContextWindow({
        ...projection("provider-thread-current"),
        providerTurns: [],
      }),
    ).toBeNull();
  });
});

describe("buildContextMeterView", () => {
  it("is hidden when the provider reported no usage", () => {
    expect(buildContextMeterView(null, "claudeAgent")).toEqual({ kind: "hidden" });
  });

  it("is hidden when the provider reported usage without a window size", () => {
    expect(
      buildContextMeterView(snapshot({ maxTokens: null, usedPercentage: null }), "claudeAgent"),
    ).toEqual({ kind: "hidden" });
    expect(
      buildContextMeterView(snapshot({ maxTokens: 0, usedPercentage: 42 }), "claudeAgent"),
    ).toEqual({ kind: "hidden" });
  });

  it("shows a Claude thread at 84k of 200k as a 42% circle", () => {
    expect(buildContextMeterView(snapshot(), "claudeAgent")).toEqual({
      kind: "visible",
      shape: "circle",
      usedFraction: 0.42,
      isWarning: false,
      label: "42% · 84k/200k",
      percent: 42,
      percentLabel: "42%",
    });
  });

  it("gives the label, the section bar and the screen reader one percent number", () => {
    const view = (usedPercentage: number) =>
      buildContextMeterView(snapshot({ usedTokens: 9_000, usedPercentage }), "claudeAgent");
    expect(view(4.5)).toMatchObject({
      percent: 4.5,
      percentLabel: "4.5%",
      label: "4.5% · 9k/200k",
    });
    expect(view(63.7458)).toMatchObject({ percent: 64, percentLabel: "64%" });
  });

  it("gives a short percent label for the composer's two-row layout", () => {
    const short = (usedPercentage: number) =>
      buildContextMeterView(snapshot({ usedPercentage }), "opencode");
    expect(short(45)).toMatchObject({ percentLabel: "45%" });
    expect(short(0.9456)).toMatchObject({ percentLabel: "0.9%" });
    expect(short(140)).toMatchObject({ percentLabel: "100%" });
  });

  it("turns red whenever the label it shows reads 50% or more", () => {
    const at = (usedPercentage: number) =>
      buildContextMeterView(snapshot({ usedPercentage }), "claudeAgent");
    expect(at(45)).toMatchObject({ percentLabel: "45%", isWarning: false });
    expect(at(49.4)).toMatchObject({ percentLabel: "49%", isWarning: false });
    expect(at(49.5)).toMatchObject({ percentLabel: "50%", isWarning: true });
    expect(at(49.9)).toMatchObject({ percentLabel: "50%", isWarning: true });
    expect(at(50)).toMatchObject({ percentLabel: "50%", isWarning: true });
  });

  it("draws OpenCode's ring as its logo's 4:5 rectangle and every other ring as a circle", () => {
    const shapeFor = (provider: string | undefined) => buildContextMeterView(snapshot(), provider);
    expect(shapeFor("opencode")).toMatchObject({ shape: "roundedRect4x5" });
    for (const provider of ["claudeAgent", "codex", "antigravity", "someNewProvider", undefined]) {
      expect(shapeFor(provider)).toMatchObject({ shape: "circle" });
    }
  });

  it("labels million-token windows and small shares the way the web meter does", () => {
    const label = (usedTokens: number, usedPercentage: number) =>
      buildContextMeterView(
        snapshot({ usedTokens, maxTokens: 1_000_000, usedPercentage }),
        "claudeAgent",
      );
    expect(label(637_458, 63.7458)).toMatchObject({ label: "64% · 637k/1m" });
    expect(label(9_456, 0.9456)).toMatchObject({ label: "0.9% · 9.5k/1m" });
    expect(label(5_000, 0.5)).toMatchObject({ label: "0.5% · 5k/1m" });
    expect(label(999_600, 99.96)).toMatchObject({ label: "100% · 1m/1m" });
  });

  it("never draws the ring past full or below empty", () => {
    expect(
      buildContextMeterView(snapshot({ usedTokens: 250_000, usedPercentage: 125 }), "claudeAgent"),
    ).toMatchObject({ usedFraction: 1, isWarning: true, label: "100% · 250k/200k" });
    expect(
      buildContextMeterView(snapshot({ usedTokens: 0, usedPercentage: -5 }), "claudeAgent"),
    ).toMatchObject({ usedFraction: 0, isWarning: false, label: "0% · 0/200k" });
  });
});
