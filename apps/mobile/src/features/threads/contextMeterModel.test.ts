import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { describe, expect, it } from "vite-plus/test";

import { buildContextMeterView, contextRingGeometry } from "./contextMeterModel";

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
      percentLabel: "42%",
    });
  });

  it("gives a short percent label for the composer's two-row layout", () => {
    const short = (usedPercentage: number) =>
      buildContextMeterView(snapshot({ usedPercentage }), "opencode");
    expect(short(45)).toMatchObject({ percentLabel: "45%" });
    expect(short(0.9456)).toMatchObject({ percentLabel: "0.9%" });
    expect(short(140)).toMatchObject({ percentLabel: "100%" });
  });

  it("colours the two-row percent text red from half full", () => {
    const at = (usedPercentage: number) =>
      buildContextMeterView(snapshot({ usedPercentage }), "claudeAgent");
    expect(at(45)).toMatchObject({ percentLabel: "45%", isWarning: false });
    expect(at(49.9)).toMatchObject({ percentLabel: "50%", isWarning: false });
    expect(at(50)).toMatchObject({ percentLabel: "50%", isWarning: true });
  });

  it("turns red from half full, not just below it", () => {
    const at = (usedPercentage: number) =>
      buildContextMeterView(snapshot({ usedPercentage }), "claudeAgent");
    expect(at(49.9)).toMatchObject({ isWarning: false });
    expect(at(50)).toMatchObject({ isWarning: true });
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
