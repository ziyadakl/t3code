import { useGT } from "gt-react";
import { AppWindow, Monitor } from "lucide-react";

import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

export function PreviewWindowActions(props: {
  readonly desktopView: boolean;
  readonly onToggleDesktopView: () => void;
  /** Absent in the separate window itself. */
  readonly onOpenWindow?: (() => void) | undefined;
}) {
  const gt = useGT();
  return (
    <>
      <SharedTooltipTrigger
        render={
          <Button
            variant={props.desktopView ? "secondary" : "ghost"}
            size="icon-xs"
            onClick={props.onToggleDesktopView}
            aria-label={gt`Desktop view`}
            aria-pressed={props.desktopView ? "true" : "false"}
            type="button"
          />
        }
        label={props.desktopView ? gt`Back to the panel's width` : gt`Desktop view, scaled to fit`}
      >
        <Monitor />
      </SharedTooltipTrigger>
      {props.onOpenWindow ? (
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={props.onOpenWindow}
              aria-label={gt`Open in separate window`}
              type="button"
            />
          }
          label={gt`Open in separate window`}
        >
          <AppWindow />
        </SharedTooltipTrigger>
      ) : null}
    </>
  );
}
