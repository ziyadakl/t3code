import { toServerClock } from "@t3tools/client-runtime/clock";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";

import { useNowSecond } from "../../hooks/useNowSecond";
import { usePrimarySettings } from "../../hooks/useSettings";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { readPromptCache, type PromptCacheWindow } from "./promptCache.logic";
import { UsageRow } from "./ThreadDetailsUsage";

/** Counts down to the moment the next message reloads the whole conversation uncached. */
export function ThreadDetailsCacheRow({
  cache,
  usedTokens,
  environmentId,
}: {
  readonly cache: PromptCacheWindow;
  readonly usedTokens: number;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const now = useNowSecond();
  // The host stamped the expiry, so compare it with the host's clock.
  const reading = readPromptCache(cache, toServerClock(environmentId, now));
  const tokens = formatContextWindowTokens(usedTokens, locale);
  const expired = reading.kind === "expired";
  const value =
    reading.kind === "expired"
      ? gt({ context: "prompt cache row value" })`Expired`
      : reading.kind === "seconds"
        ? reading.clock
        : gt({ context: "minutes, abbreviated" })`${{ count: reading.minutes }}m`;
  const time = formatUpcomingTimestamp(cache.expiresAt, timestampFormat, now, undefined, m);
  return (
    <UsageRow
      label={gt({ context: "prompt cache row label" })`Cache`}
      fill={expired ? 0 : reading.fill}
      tone={!expired && reading.low ? "warning" : null}
      muted
      quietValue={expired}
      value={value}
      tooltip={
        <>
          <span className="text-foreground">
            {expired ? gt`Cache expired` : gt`Cache expires at ${{ time }}`}
          </span>
          <span className="text-muted-foreground">
            {expired
              ? gt`Your next message reloads all ${{ tokens }} tokens.`
              : gt`After that, your next message reloads all ${{ tokens }} tokens.`}
          </span>
        </>
      }
    />
  );
}
