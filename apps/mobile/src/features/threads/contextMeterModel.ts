// Fork feature (CUSTOM.md, "Context window meter on mobile"): the ring around the composer's model
// icon and the Context window section of Thread settings both render from this view model.
import {
  deriveLatestContextWindowSnapshot,
  keptProviderTurns,
  latestProviderTurnTokenUsage,
  type ContextWindowSnapshot,
} from "@t3tools/client-runtime/state/context-window";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";

export type ContextMeterShape = "circle" | "roundedRect4x5";

export type ContextMeterView =
  | { readonly kind: "hidden" }
  | {
      readonly kind: "visible";
      readonly shape: ContextMeterShape;
      /** 0 to 1, clamped. */
      readonly usedFraction: number;
      readonly isWarning: boolean;
      /** The percent every surface shows: one decimal below 10, whole from 10 up. */
      readonly percent: number;
      /** "42% · 84k/200k" */
      readonly label: string;
      /** "42%" */
      readonly percentLabel: string;
    };

/** The owner's choice: red from half full. Web keeps its own 90% threshold. */
const CONTEXT_METER_WARNING_PERCENT = 50;

const HIDDEN: ContextMeterView = { kind: "hidden" };

export function buildContextMeterView(
  snapshot: ContextWindowSnapshot | null | undefined,
  provider: string | null | undefined,
  locale?: string,
): ContextMeterView {
  if (snapshot == null) return HIDDEN;
  const { maxTokens, usedPercentage } = snapshot;
  if (maxTokens == null || !(maxTokens > 0) || usedPercentage === null) return HIDDEN;
  const clampedPercent = Math.max(0, Math.min(100, usedPercentage));
  const percent = roundContextPercentage(clampedPercent);
  const percentLabel = `${percent}%`;
  return {
    kind: "visible",
    shape: provider?.trim().toLowerCase() === "opencode" ? "roundedRect4x5" : "circle",
    usedFraction: clampedPercent / 100,
    // Judge the percent the user reads, so a label of "50%" is always red.
    isWarning: percent >= CONTEXT_METER_WARNING_PERCENT,
    label: `${percentLabel} · ${formatContextWindowTokens(
      snapshot.usedTokens,
      locale,
    )}/${formatContextWindowTokens(maxTokens, locale)}`,
    percent,
    percentLabel,
  };
}

/** The same derivation as web's ChatView: the active provider thread's newest report. */
export function deriveThreadContextWindow(
  projection: Pick<
    ThreadStructure,
    | "thread"
    | "providerThreads"
    | "providerTurns"
    | "runs"
    | "attempts"
    | "contextTransfers"
    | "visibleTurnItems"
  >,
): ContextWindowSnapshot | null {
  const providerThread = projection.providerThreads.find(
    (thread) => thread.id === projection.thread.activeProviderThreadId,
  );
  const liveUsage = latestProviderTurnTokenUsage(
    keptProviderTurns(projection),
    projection,
    providerThread,
  );
  return deriveLatestContextWindowSnapshot(projection.visibleTurnItems, liveUsage, providerThread);
}

// Ported from web's ContextWindowMeter.tsx and lib/contextWindow.ts, which mobile cannot import.
function roundContextPercentage(value: number): number {
  return value < 10 ? Math.round(value * 10) / 10 : Math.round(value);
}

const fractionFormats = new Map<string, Intl.NumberFormat>();

function formatFraction(value: number, locale: string | undefined): string {
  const key = locale ?? "";
  let format = fractionFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false });
    fractionFormats.set(key, format);
  }
  return format.format(value);
}

export function formatContextWindowTokens(value: number | null, locale?: string): string {
  if (value === null || !Number.isFinite(value)) return "0";
  if (value < 1_000) return `${Math.round(value)}`;
  if (value < 10_000) return `${formatFraction(Math.round(value / 100) / 10, locale)}k`;
  if (value < 999_500) return `${Math.round(value / 1_000)}k`;
  return `${formatFraction(Math.round(value / 100_000) / 10, locale)}m`;
}

export function formatContextWindowCost(cost: {
  readonly amount: number;
  readonly currency: string;
}): string {
  const fractionDigits = Math.abs(cost.amount) > 0 && Math.abs(cost.amount) < 0.01 ? 4 : 2;
  return `${cost.currency} ${cost.amount.toFixed(fractionDigits)}`;
}

/**
 * The approved design, in units: a 40-unit box, a ring 34 tall with a 2.4 stroke, and every logo
 * 17.6 tall. OpenCode's rectangle is 0.8 x the height wide with an 8/34 corner radius.
 */
const DESIGN_BOX = 40;
const DESIGN_RING_HEIGHT = 34;
const DESIGN_STROKE = 2.4;
const DESIGN_LOGO = 17.6;
const DESIGN_CORNER_RADIUS = 8;

export interface ContextRingGeometry {
  readonly box: number;
  readonly logoSize: number;
  readonly strokeWidth: number;
  /** Outer width and height of the ring, centred in the box. */
  readonly ringWidth: number;
  readonly ringHeight: number;
  /** Starts at top centre and runs clockwise; draw the progress as a dash of `length * fraction`. */
  readonly path: string;
  readonly length: number;
}

/**
 * Scales the design so the logo keeps the control's current icon size, unless the box would be
 * taller than the control (`maxBox`); then the box takes `maxBox` and the logo shrinks with it.
 */
export function contextRingGeometry(
  shape: ContextMeterShape,
  iconSize: number,
  maxBox: number,
): ContextRingGeometry {
  const scale = Math.min(iconSize / DESIGN_LOGO, maxBox / DESIGN_BOX);
  const box = DESIGN_BOX * scale;
  const strokeWidth = DESIGN_STROKE * scale;
  const ringHeight = DESIGN_RING_HEIGHT * scale;
  const ringWidth = shape === "circle" ? ringHeight : ringHeight * 0.8;
  // The stroke is centred on the path, so the path sits half a stroke inside the ring's outer edge.
  const height = ringHeight - strokeWidth;
  const width = ringWidth - strokeWidth;
  const cx = box / 2;
  const cy = box / 2;
  const top = cy - height / 2;
  if (shape === "circle") {
    const r = height / 2;
    return {
      box,
      logoSize: DESIGN_LOGO * scale,
      strokeWidth,
      ringWidth,
      ringHeight,
      path: `M ${cx} ${top} A ${r} ${r} 0 1 1 ${cx} ${top + height} A ${r} ${r} 0 1 1 ${cx} ${top}`,
      length: 2 * Math.PI * r,
    };
  }
  const left = cx - width / 2;
  const right = left + width;
  const bottom = top + height;
  const r = Math.min(
    (DESIGN_CORNER_RADIUS / DESIGN_RING_HEIGHT) * ringHeight - strokeWidth / 2,
    width / 2,
  );
  const arc = (x: number, y: number) => `A ${r} ${r} 0 0 1 ${x} ${y}`;
  return {
    box,
    logoSize: DESIGN_LOGO * scale,
    strokeWidth,
    ringWidth,
    ringHeight,
    path: [
      `M ${cx} ${top}`,
      `H ${right - r}`,
      arc(right, top + r),
      `V ${bottom - r}`,
      arc(right - r, bottom),
      `H ${left + r}`,
      arc(left, bottom - r),
      `V ${top + r}`,
      arc(left + r, top),
      `H ${cx}`,
    ].join(" "),
    length: 2 * (width - 2 * r) + 2 * (height - 2 * r) + 2 * Math.PI * r,
  };
}
