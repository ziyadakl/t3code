// Fork feature (CUSTOM.md, "Context window meter on mobile"): a ring around the composer's model
// icon and a Context window section at the top of Thread settings. Both read the thread's usage
// with the same derivation as web and render from `buildContextMeterView`.
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigation } from "@react-navigation/native";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react-native";
import { createContext, use, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { Path, Svg } from "react-native-svg";
import { useResolveClassNames } from "uniwind";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { appAtomRegistry } from "../../state/atom-registry";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import {
  buildContextMeterView,
  contextRingGeometry,
  deriveThreadContextWindow,
  formatContextWindowCost,
  formatContextWindowTokens,
  type ContextMeterView,
} from "./contextMeterModel";

/** The composer control is a fixed 44pt tall, so a box up to that never makes the bar taller. */
const COMPOSER_CONTROL_HEIGHT = 44;
/** The track is the muted stroke, faded. */
const TRACK_OPACITY = 0.28;

function useContextMeterView(thread: ScopedThreadRef | null, provider: string | null | undefined) {
  const locale = useFormattingLocale();
  // The quiet structure skips streamed text but updates when a reply's usage or a compaction lands.
  const structure = useQuietThreadStructure(thread);
  const snapshot = structure === null ? null : deriveThreadContextWindow(structure.projection);
  return { snapshot, view: buildContextMeterView(snapshot, provider, locale), locale };
}

/** The one warning → colour rule: red at the warning threshold, else the surface's muted colour. */
function warningTone(isWarning: boolean, muted = "text-foreground-muted"): string {
  return isWarning ? "text-danger-foreground" : muted;
}

function colorOf(style: ReturnType<typeof useResolveClassNames>): string | undefined {
  const color = StyleSheet.flatten(style)?.color;
  return typeof color === "string" ? color : undefined;
}

function useContextMeterColors(isWarning: boolean) {
  const track = colorOf(useResolveClassNames("text-icon-muted"));
  const progress = colorOf(useResolveClassNames(warningTone(isWarning, "text-icon-muted")));
  return { track, progress };
}

function ContextRing(props: {
  readonly view: Extract<ContextMeterView, { kind: "visible" }>;
  readonly iconSize: number;
  readonly children: (logoSize: number) => ReactNode;
}) {
  const geometry = contextRingGeometry(props.view.shape, props.iconSize, COMPOSER_CONTROL_HEIGHT);
  const colors = useContextMeterColors(props.view.isWarning);
  const progress = geometry.length * props.view.usedFraction;
  return (
    <View
      testID="context-meter-ring"
      style={{
        width: geometry.box,
        height: geometry.box,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Svg
        width={geometry.box}
        height={geometry.box}
        style={{ position: "absolute", left: 0, top: 0 }}
        pointerEvents="none"
      >
        <Path
          d={geometry.path}
          fill="none"
          stroke={colors.track}
          strokeOpacity={TRACK_OPACITY}
          strokeWidth={geometry.strokeWidth}
        />
        {progress > 0 ? (
          <Path
            d={geometry.path}
            fill="none"
            stroke={colors.progress}
            strokeWidth={geometry.strokeWidth}
            strokeLinecap="round"
            strokeDasharray={`${progress} ${geometry.length}`}
          />
        ) : null}
      </Svg>
      {props.children(geometry.logoSize)}
    </View>
  );
}

/**
 * The thread's meter view and its spoken label ("Context window 42% · 84k/200k"), or a null label
 * with no usage. The composer's model control speaks the label, since the ring itself is silent.
 */
export function useContextMeter(
  thread: ScopedThreadRef | null | undefined,
  provider: string | null | undefined,
) {
  const gt = useGT();
  const { view } = useContextMeterView(thread ?? null, provider);
  return {
    view,
    accessibilityLabel:
      view.kind === "visible" ? gt`Context window ${{ label: view.label }}` : null,
  };
}

/**
 * Wraps the composer's provider logo in the context ring. With no usage it draws the logo exactly
 * as before: `renderLogo(iconSize)`.
 */
export function ContextMeterIcon(props: {
  readonly view: ContextMeterView;
  readonly iconSize: number;
  readonly renderLogo: (size: number) => ReactNode;
}) {
  const { view } = props;
  if (view.kind === "hidden") return props.renderLogo(props.iconSize);
  return (
    <ContextRing view={view} iconSize={props.iconSize}>
      {(logoSize) => props.renderLogo(logoSize)}
    </ContextRing>
  );
}

/**
 * The two-row composer's short "45%" beside the + button; the ring stays on the model icon.
 * Nothing without usage.
 */
export function ContextMeterPercent(props: {
  readonly thread: ScopedThreadRef;
  readonly size: "regular" | "large";
}) {
  const { view, accessibilityLabel } = useContextMeter(props.thread, null);
  if (view.kind === "hidden") return null;
  return (
    <View
      className="h-[44px] shrink-0 justify-center pl-1"
      accessible
      accessibilityLabel={accessibilityLabel ?? undefined}
    >
      <Text
        className={[
          props.size === "large" ? "text-sm" : "text-xs",
          "tabular-nums",
          warningTone(view.isWarning),
        ].join(" ")}
      >
        {view.percentLabel}
      </Text>
    </View>
  );
}

/** The text the web Compact button sends; the server and providers treat it as a compaction. */
export const COMPACT_COMMAND = "/compact";

/**
 * A Compact context tap in Thread settings. The sheet closes and the thread's composer sends
 * `/compact` through its normal send path, so the tap gets the same checks as a typed one.
 */
export const compactRequestAtom = Atom.make<{
  readonly threadKey: string;
  readonly requestedAt: number;
} | null>(null).pipe(Atom.keepAlive, Atom.withLabel("mobile:context-meter-compact-request"));

const ContextMeterThreadContext = createContext<ScopedThreadRef | null>(null);

/** Thread settings is its own navigator, so the thread it belongs to comes down through context. */
export function ContextMeterThreadProvider(props: {
  readonly thread: ScopedThreadRef | null;
  readonly children: ReactNode;
}) {
  return (
    <ContextMeterThreadContext value={props.thread}>{props.children}</ContextMeterThreadContext>
  );
}

/**
 * Puts the Context window section above Thread settings' rail and list. The section takes the
 * header inset; with no usage the list keeps it. The wrapper is always there, so the list never
 * remounts when the section appears.
 */
export function ThreadSettingsContextFrame(props: {
  readonly topInset: number;
  readonly children: (topInset: number) => ReactNode;
}) {
  const thread = use(ContextMeterThreadContext);
  const navigation = useNavigation();
  const { snapshot, view, locale } = useContextMeterView(thread, null);
  const showSection = view.kind === "visible" && snapshot !== null;
  const onCompact =
    thread === null
      ? null
      : () => {
          appAtomRegistry.set(compactRequestAtom, {
            threadKey: scopedThreadKey(thread.environmentId, thread.threadId),
            requestedAt: Date.now(),
          });
          navigation.goBack();
        };
  return (
    <View className="flex-1 bg-screen">
      {showSection ? (
        <View style={{ paddingTop: props.topInset }}>
          <ContextSection view={view} snapshot={snapshot} locale={locale} onCompact={onCompact} />
        </View>
      ) : null}
      {props.children(showSection ? 0 : props.topInset)}
    </View>
  );
}

function ContextSection(props: {
  readonly view: Extract<ContextMeterView, { kind: "visible" }>;
  readonly snapshot: NonNullable<ReturnType<typeof deriveThreadContextWindow>>;
  readonly locale: string | undefined;
  readonly onCompact: (() => void) | null;
}) {
  const gt = useGT();
  const colors = useContextMeterColors(props.view.isWarning);
  const { snapshot, locale } = props;
  const { percent } = props.view;
  const totalProcessed = snapshot.totalProcessedTokens;
  const threshold = snapshot.autoCompactThreshold;
  return (
    <View className="mx-3 mt-1 mb-2 gap-2 rounded-xl bg-subtle px-3.5 py-3">
      <View className="flex-row items-center justify-between gap-3">
        <Text className="text-sm font-t3-semibold text-foreground" accessibilityRole="header">
          {gt`Context window`}
        </Text>
        <Text className={`text-xs tabular-nums ${warningTone(props.view.isWarning)}`}>
          {props.view.label}
        </Text>
      </View>
      <View
        accessibilityRole="progressbar"
        accessibilityLabel={gt`Context window usage`}
        accessibilityValue={{ min: 0, max: 100, now: percent }}
        className="h-1.5 w-full overflow-hidden rounded-full"
      >
        <View
          className="absolute inset-0 rounded-full"
          style={{ backgroundColor: colors.track, opacity: TRACK_OPACITY }}
        />
        <View
          className="h-full rounded-full"
          style={{ width: `${percent}%`, backgroundColor: colors.progress }}
        />
      </View>
      {totalProcessed != null && totalProcessed > 0 ? (
        <ContextDetailRow
          label={gt`Total processed`}
          value={formatContextWindowTokens(totalProcessed, locale)}
        />
      ) : null}
      {snapshot.cost != null ? (
        <ContextDetailRow label={gt`Cost`} value={formatContextWindowCost(snapshot.cost)} />
      ) : null}
      {snapshot.compactsAutomatically ? (
        <Text className="text-xs text-foreground-muted">
          {threshold != null && threshold > 0
            ? gt`Compacts automatically at about ${{ tokens: threshold.toLocaleString(locale) }} tokens.`
            : gt`Context compacts automatically when needed.`}
        </Text>
      ) : null}
      {props.onCompact ? (
        <Button
          label={gt`Compact context`}
          accessibilityHint={gt`Closes Thread settings and sends /compact to this thread`}
          icon="arrow.down.right.and.arrow.up.left"
          tone="secondary"
          size="compact"
          onPress={props.onCompact}
        />
      ) : null}
    </View>
  );
}

function ContextDetailRow(props: { readonly label: string; readonly value: string }) {
  return (
    <View className="flex-row items-center justify-between gap-3">
      <Text className="text-xs text-foreground-muted">{props.label}</Text>
      <Text className="text-xs font-t3-medium tabular-nums text-foreground-muted">
        {props.value}
      </Text>
    </View>
  );
}
