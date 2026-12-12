import { useGT } from "gt-react";
import { Video, Zap } from "lucide-react";

import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

export function PreviewFastViewToggle(props: {
  readonly fast: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const label = props.fast
    ? gt`Fast view: your browser draws the page. Click for the video view`
    : gt`Video view: the server streams the page. Click for the fast view`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          variant={props.fast ? "secondary" : "ghost"}
          size="icon-xs"
          onClick={props.onToggle}
          aria-label={gt`Fast view`}
          aria-pressed={props.fast ? "true" : "false"}
          type="button"
        />
      }
      label={label}
    >
      {props.fast ? <Zap /> : <Video />}
    </SharedTooltipTrigger>
  );
}

export function PreviewFastViewNotice(props: { readonly reason: string }) {
  return (
    <p
      role="status"
      className="shrink-0 border-b border-border/60 bg-muted/40 px-3 py-1 text-muted-foreground text-xs"
    >
      {props.reason}
    </p>
  );
}
