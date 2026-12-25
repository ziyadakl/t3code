import type {
  ProviderContextBreakdown,
  ProviderContextCategory,
  ProviderContextItem,
} from "@t3tools/contracts/contextBreakdown";
import type {
  ProviderDriverKind,
  ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";

export type ContextSectionKey =
  | "mcpTools"
  | "memoryFiles"
  | "agents"
  | "skills"
  | "deferredMcpTools"
  | "deferredSystemTools";

/** Rows Claude's own panel links to their list below. */
const CATEGORY_SECTIONS: Partial<Record<string, ContextSectionKey>> = {
  skills: "skills",
  memory_files: "memoryFiles",
  custom_agents: "agents",
  mcp_tools_deferred: "deferredMcpTools",
  system_tools_deferred: "deferredSystemTools",
};

export interface ContextBreakdownRow {
  readonly key: string;
  /** Claude's stable row id, or null from a CLI that predates it. */
  readonly id: string | null;
  readonly name: string;
  readonly tokens: number;
  /** Share of the window, one decimal. Null for deferred rows, which sit outside it. */
  readonly percent: number | null;
  readonly kind: ProviderContextCategory["kind"];
  readonly section: ContextSectionKey | null;
}

export interface ContextBreakdownSectionItem {
  readonly key: string;
  readonly label: string;
  readonly title: string;
  readonly tokens: number;
}

export interface ContextBreakdownSection {
  readonly key: ContextSectionKey;
  readonly count: number;
  readonly items: ReadonlyArray<ContextBreakdownSectionItem>;
}

export interface ContextBreakdownView {
  readonly totalTokens: number;
  readonly maxTokens: number;
  /** Whole percent of the window in use. */
  readonly usedPercent: number;
  readonly autoCompactThreshold: number | null;
  /** In-window content, largest first. These also make up the bar. */
  readonly used: ReadonlyArray<ContextBreakdownRow>;
  /** Free space, then the compaction reserve. */
  readonly reserve: ReadonlyArray<ContextBreakdownRow>;
  readonly deferred: ReadonlyArray<ContextBreakdownRow>;
  readonly sections: ReadonlyArray<ContextBreakdownSection>;
}

const SECTION_ORDER: ReadonlyArray<ContextSectionKey> = [
  "mcpTools",
  "memoryFiles",
  "agents",
  "skills",
  "deferredMcpTools",
  "deferredSystemTools",
];

const basename = (path: string) => path.split(/[\\/]/).findLast((part) => part.length > 0) ?? path;

function sectionItem(
  section: ContextSectionKey,
  item: ProviderContextItem,
  index: number,
): ContextBreakdownSectionItem {
  const key = `${section}:${index}:${item.group ?? ""}:${item.name}`;
  switch (section) {
    case "mcpTools":
    case "deferredMcpTools": {
      const label = item.group ? `${item.group} · ${item.name}` : item.name;
      return { key, label, title: label, tokens: item.tokens };
    }
    case "memoryFiles":
      return {
        key,
        label: item.group ? `${item.group} · ${basename(item.name)}` : basename(item.name),
        title: item.name,
        tokens: item.tokens,
      };
    case "agents":
    case "skills":
    case "deferredSystemTools":
      return { key, label: item.name, title: item.name, tokens: item.tokens };
  }
}

function percentOf(tokens: number, maxTokens: number) {
  return maxTokens > 0 ? Math.round((tokens / maxTokens) * 1000) / 10 : 0;
}

/** Claude's /context breakdown as the rows its desktop panel shows. */
export function deriveContextBreakdownView(
  breakdown: ProviderContextBreakdown,
): ContextBreakdownView {
  const { maxTokens } = breakdown;
  const rows = breakdown.categories.map((category, index): ContextBreakdownRow => ({
    key: category.id ?? `${category.kind}:${index}:${category.name}`,
    id: category.id,
    name: category.name,
    tokens: category.tokens,
    percent: category.kind === "deferred" ? null : percentOf(category.tokens, maxTokens),
    kind: category.kind,
    section: category.id === null ? null : (CATEGORY_SECTIONS[category.id] ?? null),
  }));
  const ofKind = (kind: ContextBreakdownRow["kind"]) =>
    rows.filter((row) => row.kind === kind && (row.tokens > 0 || kind === "free"));
  const sections = SECTION_ORDER.flatMap((key): ContextBreakdownSection[] => {
    const items = breakdown[key];
    return items.length === 0
      ? []
      : [
          {
            key,
            count: items.length,
            items: items.map((item, index) => sectionItem(key, item, index)),
          },
        ];
  });
  return {
    totalTokens: breakdown.totalTokens,
    maxTokens,
    usedPercent: maxTokens > 0 ? Math.round((breakdown.totalTokens / maxTokens) * 100) : 0,
    autoCompactThreshold: breakdown.autoCompactThreshold,
    used: ofKind("used").sort((a, b) => b.tokens - a.tokens),
    reserve: [...ofKind("free"), ...ofKind("buffer")],
    deferred: ofKind("deferred"),
    sections,
  };
}

/** Token counts as Claude's panel prints them: 300, 1.1K, 2K, 138.5K, 1M. */
export function formatContextBreakdownTokens(value: number, locale?: string): string {
  const format = (amount: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false }).format(amount);
  if (value < 1_000) return format(Math.round(value));
  if (value < 999_950) return `${format(Math.round(value / 100) / 10)}K`;
  return `${format(Math.round(value / 100_000) / 10)}M`;
}

const AUTO_COMPACT_PRESETS = [100_000, 200_000, 300_000, 500_000, 750_000];

/** Smaller windows the auto-compact menu offers below the model's own. */
export function autoCompactPresets(maxTokens: number | null): ReadonlyArray<number> {
  return maxTokens === null ? [] : AUTO_COMPACT_PRESETS.filter((size) => size < maxTokens);
}

// Claude compacts this many tokens short of its window (ClaudeAdapter's CLAUDE_AUTO_COMPACT_RESERVE_TOKENS).
const AUTO_COMPACT_RESERVE_TOKENS = 33_000;

/**
 * The smaller window Claude reports compacting against, such as one from Claude's own settings
 * file or environment. Null when Claude uses the model's full window or reports no threshold.
 */
export function reportedAutoCompactWindow(
  breakdown: Pick<ProviderContextBreakdown, "maxTokens" | "autoCompactThreshold"> | null,
): number | null {
  if (breakdown?.autoCompactThreshold == null) return null;
  const window = breakdown.autoCompactThreshold + AUTO_COMPACT_RESERVE_TOKENS;
  return window < breakdown.maxTokens ? window : null;
}

const instanceConfig = (instance: ProviderInstanceConfig | undefined) =>
  typeof instance?.config === "object" && instance.config !== null
    ? (instance.config as Record<string, unknown>)
    : {};

/** The Claude instance's "Auto-compact after" setting in tokens, or null for Claude's own default. */
export function instanceAutoCompactWindow(
  instance: ProviderInstanceConfig | undefined,
): number | null {
  const value = Number(instanceConfig(instance).autoCompactWindow);
  return Number.isInteger(value) && value > 0 ? value : null;
}

/** The instance with only its auto-compact window changed; null clears it back to Claude's default. */
export function withAutoCompactWindow(
  instance: ProviderInstanceConfig | undefined,
  driver: ProviderDriverKind,
  window: number | null,
): ProviderInstanceConfig {
  const { autoCompactWindow: _previous, ...config } = instanceConfig(instance);
  return {
    ...(instance ?? { driver }),
    config: window === null ? config : { ...config, autoCompactWindow: String(window) },
  };
}
