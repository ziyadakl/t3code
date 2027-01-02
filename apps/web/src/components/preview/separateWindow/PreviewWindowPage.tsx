import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T } from "gt-react";

import { useThreadPreviewState } from "~/previewStateStore";

import { PreviewPanel } from "../PreviewPanel";
import { usePreviewSession } from "../usePreviewSession";

/** One browser tab filling its own window, apart from the chat it belongs to. */
export function PreviewWindowPage(props: {
  readonly threadRef: ScopedThreadRef;
  readonly tabId: string;
  readonly initialUrl: string | null;
  readonly onPopup: (tabId: string) => void;
}) {
  usePreviewSession(props.threadRef);
  const { listLoaded, sessions } = useThreadPreviewState(props.threadRef);
  const open = sessions[props.tabId] !== undefined;
  return (
    <main className="flex h-dvh w-full min-w-0 flex-col bg-background">
      {open ? (
        <PreviewPanel
          mode="embedded"
          threadRef={props.threadRef}
          tabId={props.tabId}
          visible
          separateWindow={{ initialUrl: props.initialUrl, onPopup: props.onPopup }}
        />
      ) : (
        <p className="m-auto max-w-sm p-8 text-center text-muted-foreground text-sm">
          {listLoaded ? (
            <T>This browser tab is closed. You can close this window.</T>
          ) : (
            <T>Opening the browser tab…</T>
          )}
        </p>
      )}
    </main>
  );
}
