import { useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderContextBreakdown } from "@t3tools/contracts/contextBreakdown";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  autoCompactPresets,
  type ContextBreakdownRow,
  type ContextBreakdownSection,
  type ContextSectionKey,
  deriveContextBreakdownView,
  formatContextBreakdownTokens,
  instanceAutoCompactWindow,
  reportedAutoCompactWindow,
  withAutoCompactWindow,
} from "@t3tools/client-runtime/state/context-breakdown";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { useNowMinute } from "../../hooks/useNowMinute";
import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatShortTimestamp } from "../../timestampFormat";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { PopoverPopup } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export interface ContextBreakdownTarget {
  readonly environmentId: EnvironmentId;
  /** Null for a draft, which has no session to ask. */
  readonly threadId: ThreadId | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly driver: ProviderDriverKind | null;
}

const CLAUDE_DRIVER = "claudeAgent";

// Claude's own palette, from T3's tokens where one exists.
const SWATCH: Partial<Record<string, string>> = {
  messages: "bg-info",
  mcp_tools: "bg-orange-500 dark:bg-orange-400",
  system_tools: "bg-success",
  system_prompt: "bg-warning",
  skills: "bg-pink-400 dark:bg-pink-300",
};
const OTHER_SWATCH = "bg-muted-foreground/70";
const FREE_SWATCH = "bg-muted-foreground/12 ring-1 ring-inset ring-muted-foreground/15";
const DEFERRED_SWATCH = "bg-muted-foreground/30";

function swatchClass(row: ContextBreakdownRow) {
  if (row.kind === "free") return FREE_SWATCH;
  if (row.kind === "deferred" || row.kind === "buffer") return DEFERRED_SWATCH;
  return (row.id !== null && SWATCH[row.id]) || OTHER_SWATCH;
}

function useCategoryLabels() {
  const gt = useGT();
  const labels: Record<string, string> = {
    messages: gt`Messages`,
    mcp_tools: gt`MCP tools`,
    system_tools: gt`System tools`,
    system_prompt: gt`System prompt`,
    skills: gt`Skills`,
    memory_files: gt`Memory files`,
    mcp_instructions: gt`MCP server instructions`,
    custom_agents: gt`Custom agents`,
    free_space: gt`Free space`,
    autocompact_buffer: gt`Autocompact buffer`,
    compact_buffer: gt`Compact buffer`,
    mcp_tools_deferred: gt`MCP tools (deferred)`,
    system_tools_deferred: gt`System tools (deferred)`,
  };
  const sections: Record<ContextSectionKey, string> = {
    mcpTools: gt`MCP tools`,
    memoryFiles: gt`Memory files`,
    agents: gt`Custom agents`,
    skills: gt`Skills`,
    deferredMcpTools: gt`MCP tools (deferred)`,
    deferredSystemTools: gt`System tools (deferred)`,
  };
  const views: Record<ContextSectionKey, string> = {
    mcpTools: gt`View MCP tools`,
    memoryFiles: gt`View memory files`,
    agents: gt`View custom agents`,
    skills: gt`View skills`,
    deferredMcpTools: gt`View deferred MCP tools`,
    deferredSystemTools: gt`View deferred system tools`,
  };
  return {
    row: (row: ContextBreakdownRow) => (row.id !== null && labels[row.id]) || row.name,
    section: (key: ContextSectionKey) => sections[key],
    view: (key: ContextSectionKey) => views[key],
  };
}

/** The Context row's popover: Claude desktop's context panel, with T3's look. */
export function ThreadDetailsContextBreakdown({
  usage,
  target,
}: {
  readonly usage: ContextWindowSnapshot;
  readonly target: ContextBreakdownTarget;
}) {
  return (
    <PopoverPopup
      side="left"
      align="start"
      sideOffset={16}
      padding="compact"
      className="w-88 max-w-[calc(100vw-2rem)]"
    >
      {/* Claude's panel stops at about 36rem and scrolls; the padding keeps row highlights unclipped. */}
      <div className="-mx-0.5 max-h-[min(36rem,calc(var(--available-height)-1rem))] overflow-y-auto overflow-x-hidden px-0.5 text-xs">
        {target.driver === CLAUDE_DRIVER && target.threadId !== null ? (
          <ClaudeBreakdown usage={usage} target={{ ...target, threadId: target.threadId }} />
        ) : (
          <ContextSummary usage={usage} note={<OtherProviderNote />} />
        )}
      </div>
    </PopoverPopup>
  );
}

function OtherProviderNote() {
  const gt = useGT();
  return <>{gt`A breakdown is only available for Claude threads.`}</>;
}

function ClaudeBreakdown({
  usage,
  target,
}: {
  readonly usage: ContextWindowSnapshot;
  readonly target: ContextBreakdownTarget & { readonly threadId: ThreadId };
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const nowMinute = useNowMinute();
  // Mounted only while the popover is open; an open more than 10 s after the last answer asks again.
  const result = useAtomValue(
    serverEnvironment.contextBreakdown({
      environmentId: target.environmentId,
      input: { threadId: target.threadId },
    }),
  );
  const breakdown = AsyncResult.getOrElse(result, () => null)?.breakdown ?? null;
  const loading = result.waiting || AsyncResult.isInitial(result);
  const autoCompact = <AutoCompactControl usage={usage} target={target} breakdown={breakdown} />;
  if (breakdown === null) {
    return (
      <ContextSummary
        usage={usage}
        loading={loading}
        autoCompact={autoCompact}
        note={loading ? gt`Measuring…` : gt`The breakdown appears after Claude's next reply.`}
      />
    );
  }
  const view = deriveContextBreakdownView(breakdown);
  const measuredAt = formatShortTimestamp(breakdown.measuredAt, timestampFormat, locale);
  return (
    <ContextBreakdownBody
      view={view}
      loading={loading}
      autoCompact={autoCompact}
      // An ended session keeps its last reply; say when it was taken.
      note={
        !loading && Date.parse(`${nowMinute}:00Z`) - Date.parse(breakdown.measuredAt) > 120_000
          ? gt`As of ${{ time: measuredAt }}`
          : null
      }
      locale={locale}
    />
  );
}

function Header({
  usedPercent,
  totalTokens,
  maxTokens,
  loading = false,
  locale,
}: {
  readonly usedPercent: number | null;
  readonly totalTokens: number;
  readonly maxTokens: number | null;
  readonly loading?: boolean;
  readonly locale: string | undefined;
}) {
  const gt = useGT();
  return (
    <>
      <div className="flex h-6 items-center gap-1.5">
        <h2 className="font-medium text-sm text-foreground">{gt`Context`}</h2>
        {loading ? <Spinner size="xs" tone="muted" /> : null}
      </div>
      <div className="mt-1.5 flex items-baseline justify-between gap-3 text-sm">
        <span className="text-foreground">
          {usedPercent !== null
            ? gt`${{ percent: usedPercent }}% used`
            : gt`${{ tokens: formatContextBreakdownTokens(totalTokens, locale) }} used`}
        </span>
        <span className="text-muted-foreground tabular-nums">
          {maxTokens !== null
            ? `${formatContextBreakdownTokens(totalTokens, locale)} / ${formatContextBreakdownTokens(maxTokens, locale)}`
            : null}
        </span>
      </div>
    </>
  );
}

function ContextSummary({
  usage,
  loading = false,
  autoCompact = null,
  note,
}: {
  readonly usage: ContextWindowSnapshot;
  readonly loading?: boolean;
  readonly autoCompact?: ReactNode;
  readonly note: ReactNode;
}) {
  const locale = useFormattingLocale();
  const maxTokens = usage.maxTokens != null && usage.maxTokens > 0 ? usage.maxTokens : null;
  const percent =
    maxTokens !== null ? Math.min(100, Math.round((usage.usedTokens / maxTokens) * 100)) : null;
  return (
    <div className="px-1">
      <Header
        usedPercent={percent}
        totalTokens={usage.usedTokens}
        maxTokens={maxTokens}
        loading={loading}
        locale={locale}
      />
      {percent !== null ? (
        <div className="mt-2 flex h-1 overflow-hidden rounded-full bg-muted-foreground/15">
          <span
            className="h-full rounded-full bg-muted-foreground"
            style={{ width: `${percent}%` }}
          />
        </div>
      ) : null}
      {autoCompact}
      <p className="mt-3 text-muted-foreground">{note}</p>
    </div>
  );
}

/** The breakdown itself, without its data source; exported for its browser test. */
export function ContextBreakdownBody({
  view,
  loading,
  autoCompact,
  note,
  locale,
}: {
  readonly view: ReturnType<typeof deriveContextBreakdownView>;
  readonly loading: boolean;
  readonly autoCompact: ReactNode;
  readonly note: string | null;
  readonly locale: string | undefined;
}) {
  const labels = useCategoryLabels();
  const [open, setOpen] = useState<ReadonlySet<ContextSectionKey>>(() => new Set());
  const sectionRefs = useRef(new Map<ContextSectionKey, HTMLDivElement>());
  const toggle = (key: ContextSectionKey, next: boolean) =>
    setOpen((current) => {
      const updated = new Set(current);
      if (next) updated.add(key);
      else updated.delete(key);
      return updated;
    });
  const jumpTo = (key: ContextSectionKey) => {
    toggle(key, true);
    sectionRefs.current.get(key)?.scrollIntoView({ block: "start", behavior: "smooth" });
  };
  const sectionKeys = new Set(view.sections.map((section) => section.key));
  const viewProps = (row: ContextBreakdownRow) => {
    const section = row.section;
    return section !== null && sectionKeys.has(section)
      ? { view: labels.view(section), onView: () => jumpTo(section) }
      : {};
  };
  return (
    <div className="px-1">
      <Header
        usedPercent={view.usedPercent}
        totalTokens={view.totalTokens}
        maxTokens={view.maxTokens}
        loading={loading}
        locale={locale}
      />
      <div
        className="mt-2 flex h-1 gap-0.5 overflow-hidden rounded-full bg-muted-foreground/15"
        role="img"
        aria-label={view.used.map((row) => `${labels.row(row)} ${row.percent ?? 0}%`).join(", ")}
      >
        {view.used.map((row) => (
          <span
            key={row.key}
            className={cn("h-full shrink-0 rounded-full", swatchClass(row))}
            style={{ width: `${Math.max(row.percent ?? 0, 0.6)}%` }}
          />
        ))}
      </div>
      {autoCompact}
      {note !== null ? <p className="mt-2 text-muted-foreground">{note}</p> : null}
      <div className="mt-3 grid grid-cols-[auto_minmax(0,1fr)_auto_3.25rem] items-center">
        {view.used.map((row) => (
          <CategoryRow
            key={row.key}
            row={row}
            label={labels.row(row)}
            locale={locale}
            {...viewProps(row)}
          />
        ))}
        {view.reserve.length > 0 ? <div className="col-span-4 h-4" /> : null}
        {view.reserve.map((row) => (
          <CategoryRow key={row.key} row={row} label={labels.row(row)} locale={locale} />
        ))}
        {view.deferred.length > 0 ? <div className="col-span-4 h-1.5" /> : null}
        {view.deferred.map((row) => (
          <CategoryRow
            key={row.key}
            row={row}
            label={labels.row(row)}
            locale={locale}
            {...viewProps(row)}
          />
        ))}
      </div>
      {view.sections.length > 0 ? (
        <div className="mt-1.5">
          {view.sections.map((section) => (
            <BreakdownSection
              key={section.key}
              section={section}
              title={labels.section(section.key)}
              open={open.has(section.key)}
              onOpenChange={(next) => toggle(section.key, next)}
              sectionRef={(node) => {
                if (node === null) sectionRefs.current.delete(section.key);
                else sectionRefs.current.set(section.key, node);
              }}
              locale={locale}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function CategoryRow({
  row,
  label,
  locale,
  view,
  onView,
}: {
  readonly row: ContextBreakdownRow;
  readonly label: string;
  readonly locale: string | undefined;
  readonly view?: string;
  readonly onView?: () => void;
}) {
  const cells = (
    <>
      <span aria-hidden className={cn("me-3 size-2.5 rounded-xs", swatchClass(row))} />
      <span className="truncate text-muted-foreground">
        {onView ? (
          <span className="underline decoration-dotted decoration-muted-foreground/60 underline-offset-3">
            {label}
          </span>
        ) : (
          label
        )}
      </span>
      <span className="ps-3 text-end text-muted-foreground tabular-nums">
        {formatContextBreakdownTokens(row.tokens, locale)}
      </span>
      <span
        className={cn(
          "text-end tabular-nums",
          row.percent === null ? "text-muted-foreground" : "text-foreground",
        )}
      >
        {row.percent === null ? <NotInWindow /> : `${row.percent.toFixed(1)}%`}
      </span>
    </>
  );
  const rowClass = "col-span-4 grid h-6 grid-cols-subgrid items-center rounded-md px-1.5 -mx-1.5";
  if (!onView) return <div className={rowClass}>{cells}</div>;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            onClick={onView}
            className={cn(
              rowClass,
              "cursor-pointer text-start outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.08]",
            )}
          />
        }
      >
        {cells}
      </TooltipTrigger>
      <TooltipPopup side="top">{view}</TooltipPopup>
    </Tooltip>
  );
}

/** Claude prints an em dash where a deferred row has no share of the window. */
function NotInWindow() {
  const gt = useGT();
  return (
    <>
      <span aria-hidden className="inline-block h-px w-3 bg-muted-foreground align-middle" />
      <span className="sr-only">{gt`Not loaded`}</span>
    </>
  );
}

function BreakdownSection({
  section,
  title,
  open,
  onOpenChange,
  sectionRef,
  locale,
}: {
  readonly section: ContextBreakdownSection;
  readonly title: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly sectionRef: (node: HTMLDivElement | null) => void;
  readonly locale: string | undefined;
}) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <div ref={sectionRef} className="scroll-mt-2">
        <CollapsibleTrigger className="group/section -mx-1.5 flex h-6 w-[calc(100%+--spacing(3))] items-center gap-2 rounded-md px-1.5 text-muted-foreground outline-none hover:bg-black/[0.035] hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.08]">
          <ChevronRightIcon
            aria-hidden
            className="size-3.5 shrink-0 transition-transform group-aria-expanded/section:rotate-90 motion-reduce:transition-none rtl:-scale-x-100"
          />
          <span className="truncate">{title}</span>
          <span className="ms-auto tabular-nums">{section.count}</span>
        </CollapsibleTrigger>
      </div>
      <CollapsiblePanel>
        <ul className="grid grid-cols-[minmax(0,1fr)_auto_3.25rem] pb-1 ps-5.5">
          {section.items.map((item) => (
            <li
              key={item.key}
              className="col-span-3 grid h-6 grid-cols-subgrid items-center text-muted-foreground"
            >
              <span className="truncate">{item.label}</span>
              <span className="ps-3 text-end tabular-nums">
                {formatContextBreakdownTokens(item.tokens, locale)}
              </span>
            </li>
          ))}
        </ul>
      </CollapsiblePanel>
    </Collapsible>
  );
}

/** Claude's "Auto-compact after" setting for this thread's Claude instance. */
function AutoCompactControl({
  usage,
  target,
  breakdown,
}: {
  readonly usage: ContextWindowSnapshot;
  readonly target: ContextBreakdownTarget;
  /** Claude's last reply: the window it measured against and the threshold it compacts at. */
  readonly breakdown: ProviderContextBreakdown | null;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const canWrite = useEnvironmentScope(target.environmentId, AuthSettingsWriteScope);
  const config = useAtomValue(serverEnvironment.configValueAtom(target.environmentId));
  const mutateProviderInstance = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
  });
  const instance =
    target.providerInstanceId === null
      ? undefined
      : config?.settings.providerInstances[target.providerInstanceId];
  const selected = instanceAutoCompactWindow(instance);
  const modelWindow =
    usage.maxTokens != null && usage.maxTokens > 0
      ? usage.maxTokens
      : (breakdown?.maxTokens ?? null);
  // Claude's own settings file or environment can set a smaller window than the model's.
  const autoWindow = reportedAutoCompactWindow(breakdown) ?? modelWindow;
  const presets = autoCompactPresets(modelWindow);
  const format = (tokens: number) => formatContextBreakdownTokens(tokens, locale);
  const autoLabel = autoWindow !== null ? gt`Auto (${{ window: format(autoWindow) }})` : gt`Auto`;
  const options = [
    ...(selected !== null && !presets.includes(selected) ? [selected] : []),
    ...presets,
  ].toSorted((a, b) => b - a);
  const save = async (window: number | null) => {
    if (target.providerInstanceId === null || target.driver === null || config === null) return;
    const result = await mutateProviderInstance({
      environmentId: target.environmentId,
      input: {
        patch: {},
        providerInstanceMutation: {
          operation: "upsert",
          instanceId: target.providerInstanceId,
          instance: withAutoCompactWindow(instance, target.driver, window),
        },
      },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const cause = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not change auto-compact`,
        ...(cause instanceof Error ? { description: cause.message } : {}),
      });
    }
  };
  const editable = canWrite && config !== null && target.providerInstanceId !== null;
  const value = selected === null ? "auto" : String(selected);
  return (
    <div className="mt-3">
      <div className="flex h-7 items-center justify-between gap-3 text-sm">
        <span className="text-foreground">{gt`Auto-compact at`}</span>
        {editable ? (
          <Select
            value={value}
            onValueChange={(next) => {
              if (next === null || next === value) return;
              void save(next === "auto" ? null : Number(next));
            }}
          >
            <SelectTrigger
              size="sm"
              variant="ghost"
              className="-me-2 w-auto min-w-0"
              aria-label={gt`Auto-compact at`}
            >
              <SelectValue>
                {(current: string) => (current === "auto" ? autoLabel : format(Number(current)))}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false} matchTriggerWidth={false}>
              <SelectItem value="auto">{autoLabel}</SelectItem>
              {options.map((size) => (
                <SelectItem key={size} value={String(size)}>
                  {format(size)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : (
          <span className="text-muted-foreground tabular-nums">
            {selected === null ? autoLabel : format(selected)}
          </span>
        )}
      </div>
      <p className="mt-1 text-pretty text-muted-foreground">
        {gt`Lower uses less of your limit. Claude summarizes older messages sooner. A change applies from Claude's next session.`}
      </p>
    </div>
  );
}
