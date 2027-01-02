import type {
  PreviewElementPickInput,
  PreviewElementPickResult,
} from "@t3tools/client-runtime/preview/server-browser-stream";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PreviewDirectUnavailableReason } from "@t3tools/contracts/preview";
import * as Redacted from "effect/Redacted";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { create } from "zustand";

import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";
import { FastViewFrame } from "./FastViewFrame";
import {
  KEEPALIVE_MS,
  patchFastViewSession,
  pingListener,
  readFastViewSession,
  restartFastView,
  useFastViewSession,
} from "./fastViewSessions";
import {
  acceptFastViewMessage,
  fastViewBlockedByMixedContent,
  fastViewEnterUrl,
  fastViewTarget,
  type FastViewTarget,
} from "./previewFastView.logic";

const KEEPALIVE_RETRY_MS = 5_000;
// Measured from the frame's load event; the bootstrap reports by DOMContentLoaded.
const REPORT_TIMEOUT_MS = 5_000;

type FallbackReason =
  | PreviewDirectUnavailableReason
  | "error"
  | "mixed-content"
  | "unreachable"
  | "no-report";

/** `key` names the tab, port and attempt that could not show the page. */
interface Fallback {
  readonly key: string;
  readonly reason: FallbackReason;
}

/** Tabs a viewer switched to video. A per-viewer choice: another device may still get fast. */
const useFastViewModeStore = create<{ readonly videoTabIds: Readonly<Record<string, true>> }>(
  () => ({ videoTabIds: {} }),
);

const isVideoChosen = (runtimeTabId: string) =>
  useFastViewModeStore.getState().videoTabIds[runtimeTabId] === true;

const setVideoChosen = (runtimeTabId: string, video: boolean) =>
  useFastViewModeStore.setState(({ videoTabIds }) => {
    const { [runtimeTabId]: _removed, ...rest } = videoTabIds;
    return { videoTabIds: video ? { ...rest, [runtimeTabId]: true } : rest };
  });

/**
 * Shows a server tab's loopback page in an iframe the user's browser draws, through the server's
 * direct preview listener, and falls back to the video view when that cannot work. The server tab
 * stays open for agents and follows the URL the user reaches here.
 */
export function usePreviewFastView(input: {
  readonly threadRef: ScopedThreadRef;
  /** Null when the tab is not a streamed server tab. */
  readonly runtimeTabId: string | null;
  /** The server tab's URL. */
  readonly tabUrl: string;
  /** Whether the tab is still open, so its page may keep running off screen. */
  readonly isTabOpen: () => boolean;
  /** Whether this viewer may open a listener (`terminal:operate`). */
  readonly enabled: boolean;
  /** The environment HTTP base URL this client is connected through. */
  readonly baseUrl: string | null;
  /** The page to enter on before this view has shown one, when it is not the server tab's. */
  readonly initialUrl?: string | null | undefined;
  /** Navigates the server tab; called once per new URL the framed page reports. */
  readonly onFollow: (url: string) => void;
}) {
  const { threadRef, runtimeTabId, tabUrl, enabled, baseUrl } = input;
  const gt = useGT();
  const directOpen = useAtomCommand(previewEnvironment.directOpen, { reportFailure: false });
  const videoChosen = useFastViewModeStore((state) =>
    runtimeTabId ? state.videoTabIds[runtimeTabId] === true : false,
  );
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const followedRef = useRef<string | null>(null);
  // The frame's picker answers without ids; this is the one pick it was asked for.
  const pickRef = useRef<{
    readonly id: string;
    readonly answer: (result: PreviewElementPickResult) => void;
  } | null>(null);
  const {
    generation,
    ready: opened,
    loadedKey,
    reloadedKey,
    reported,
  } = useFastViewSession(runtimeTabId);
  // An address-bar jump to another port, until the server tab arrives there.
  const [request, setRequest] = useState<{
    readonly tabId: string;
    readonly target: FastViewTarget;
  } | null>(null);
  const [fallback, setFallback] = useState<Fallback | null>(null);

  const tabTarget = fastViewTarget(tabUrl);
  const pending = request?.tabId === runtimeTabId ? request : null;
  if (pending && tabTarget?.port === pending.target.port) setRequest(null);
  const target = pending?.target ?? tabTarget;
  const port = target?.port ?? null;
  const available = enabled && runtimeTabId !== null && baseUrl !== null && port !== null;
  const wanted = available && !videoChosen;
  const key = `${runtimeTabId}|${port}|${generation}`;
  const ready = wanted && opened?.key === key ? opened : null;
  const location = reported?.key === key ? reported.location : null;

  // Reloads and switches keep the page the user reached, not the one the tab opened on.
  const entryPath = useEffectEvent(() => {
    const lastUrl =
      (runtimeTabId ? readFastViewSession(runtimeTabId).lastUrl : null) ?? input.initialUrl;
    const lastTarget = lastUrl ? fastViewTarget(lastUrl) : null;
    return lastTarget?.port === port ? lastTarget.path : (target?.path ?? "/");
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the server's direct listener and probes it from this browser before framing it
  useEffect(() => {
    if (!wanted || port === null || baseUrl === null || runtimeTabId === null) return;
    // The page kept running while another thread showed.
    if (readFastViewSession(runtimeTabId).ready?.key === key) return;
    const controller = new AbortController();
    const fallBack = (reason: FallbackReason) => {
      if (!controller.signal.aborted) setFallback({ key, reason });
    };
    void (async () => {
      const result = await directOpen(
        { environmentId: threadRef.environmentId, input: { port, baseUrl } },
        { signal: controller.signal },
      );
      if (result._tag !== "Success") return fallBack("error");
      const entry = result.value;
      if (entry._tag === "unavailable") return fallBack(entry.reason);
      if (fastViewBlockedByMixedContent(window.location.protocol, entry.origin)) {
        return fallBack("mixed-content");
      }
      if (!(await pingListener(entry.origin, controller.signal))) return fallBack("unreachable");
      if (controller.signal.aborted) return;
      setFallback(null);
      patchFastViewSession(runtimeTabId, {
        ready: {
          key,
          origin: entry.origin,
          src: fastViewEnterUrl({
            origin: entry.origin,
            ticket: Redacted.value(entry.ticket),
            path: entryPath(),
            parentOrigin: window.location.origin,
          }),
        },
      });
    })();
    return () => controller.abort();
  }, [baseUrl, directOpen, key, port, runtimeTabId, threadRef.environmentId, wanted]);

  const readyOrigin = ready?.origin ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the listener closes after minutes without a request, so a showing frame pings it, and enters a fresh one once it is gone
  useEffect(() => {
    if (readyOrigin === null || runtimeTabId === null) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setInterval> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    // Reopening reloads the frame and drops unsent input, so one lost ping only earns a quick retry.
    const ping = (secondTry = false) =>
      void pingListener(readyOrigin, controller.signal).then((alive) => {
        if (alive || controller.signal.aborted) return;
        if (secondTry) restartFastView(runtimeTabId);
        else retry = setTimeout(() => ping(true), KEEPALIVE_RETRY_MS);
      });
    const keepAlive = () => {
      clearInterval(timer);
      if (document.visibilityState === "visible") timer = setInterval(() => ping(), KEEPALIVE_MS);
    };
    // A tab hidden past the idle window comes back to a closed listener.
    const onVisibility = () => {
      if (document.visibilityState === "visible") ping();
      keepAlive();
    };
    // A page that ran off screen may have outlived its listener, as after the computer slept.
    if (readFastViewSession(runtimeTabId).loadedKey !== null) ping();
    keepAlive();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      controller.abort();
      clearInterval(timer);
      clearTimeout(retry);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [readyOrigin, runtimeTabId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a frame that never reports (blocked cookie, no bootstrap) falls back to video after a timeout
  useEffect(() => {
    if (!ready || !runtimeTabId || loadedKey !== key || reported?.key === key) return;
    const timer = setTimeout(() => {
      // A reload that never came back may have lost its cookie; a fresh entry tries once more.
      if (reloadedKey === key) return restartFastView(runtimeTabId);
      patchFastViewSession(runtimeTabId, { ready: null });
      setFallback({ key, reason: "no-report" });
    }, REPORT_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [key, loadedKey, ready, reloadedKey, reported?.key, runtimeTabId]);

  const onMessage = useEffectEvent((event: MessageEvent) => {
    if (!ready || !runtimeTabId || !target) return;
    const next = acceptFastViewMessage(event, {
      origin: ready.origin,
      source: iframeRef.current?.contentWindow ?? null,
      app: target,
    });
    if (!next) return;
    if (next.type !== "location") {
      const armed = pickRef.current;
      if (armed === null) return;
      if (next.type === "pick-cancelled") pickRef.current = null;
      armed.answer({ id: armed.id, pick: next.type === "pick" ? next.pick : null });
      return;
    }
    const reportedLocation = next.location;
    patchFastViewSession(runtimeTabId, {
      reported: { key, location: reportedLocation },
      lastUrl: reportedLocation.url,
    });
    if (reportedLocation.url === tabUrl || reportedLocation.url === followedRef.current) return;
    followedRef.current = reportedLocation.url;
    input.onFollow(reportedLocation.url);
  });

  const withdrawPick = useEffectEvent(() => {
    const armed = pickRef.current;
    if (armed === null) return;
    pickRef.current = null;
    armed.answer({ id: armed.id, pick: null });
  });
  const frameKey = ready ? key : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a frame that reloads or goes away takes its armed picker with it
  useEffect(() => {
    if (frameKey === null) return;
    return () => withdrawPick();
  }, [frameKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the framed page's postMessage location reports
  useEffect(() => {
    if (!ready) return;
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [ready]);

  const post = (message: Record<string, unknown>) => {
    if (!ready) return;
    iframeRef.current?.contentWindow?.postMessage(message, ready.origin);
  };

  const elementPick = (
    pickInput: PreviewElementPickInput,
    answer: (result: PreviewElementPickResult) => void,
  ) => {
    if (pickInput.type === "pickElement") {
      pickRef.current = { id: pickInput.id, answer };
      post({ type: "t3-preview:pick-start" });
      return;
    }
    pickRef.current = null;
    post({ type: "t3-preview:pick-cancel" });
  };

  const navigate = (url: string) => {
    const next = fastViewTarget(url);
    if (next?.port === port) {
      post({ type: "t3-preview:navigate", url });
      return;
    }
    if (runtimeTabId && next) {
      setRequest({ tabId: runtimeTabId, target: next });
      patchFastViewSession(runtimeTabId, { lastUrl: url });
    } else {
      setRequest(null);
    }
    followedRef.current = url;
    input.onFollow(url);
  };

  const toggle = () => {
    if (!runtimeTabId) return;
    if (videoChosen) {
      setVideoChosen(runtimeTabId, false);
      restartFastView(runtimeTabId);
      return;
    }
    // Other viewers may share this port's listener; the server closes it once idle.
    setVideoChosen(runtimeTabId, true);
  };

  const reload = () => {
    if (!runtimeTabId) return;
    if (location === null) {
      restartFastView(runtimeTabId);
      return;
    }
    // In place, so the frame keeps its back and forward history.
    patchFastViewSession(runtimeTabId, { reported: null, reloadedKey: key });
    post({ type: "t3-preview:reload" });
  };

  const fallbackReason =
    !wanted || ready || fallback?.key !== key ? null : fallbackText(fallback.reason);
  function fallbackText(reason: FallbackReason) {
    switch (reason) {
      case "disabled":
        return gt`Fast view is off because the preview tunnel setting is off.`;
      case "https-not-published":
      case "invalid-base-url":
        return gt`Fast view isn't available over this connection.`;
      case "publish-failed":
        return gt`Tailscale couldn't publish the fast view.`;
      case "mixed-content":
        return gt`This secure page can't show the fast view over plain http.`;
      case "unreachable":
        return gt`This browser can't reach the fast view.`;
      case "no-report":
        return gt`The page didn't load in the fast view.`;
      case "error":
        return gt`Fast view couldn't start.`;
    }
  }

  return {
    /** The tab can use the fast view here, so the switch shows. */
    available,
    fast: wanted,
    showing: ready !== null,
    fallbackReason,
    location,
    // Off until the page reports; a browser without the Navigation API reports null, so try.
    canGoBack: location ? (location.canGoBack ?? true) : false,
    canGoForward: location ? (location.canGoForward ?? true) : false,
    frame:
      ready && runtimeTabId ? (
        <FastViewFrame
          key={key}
          tabId={runtimeTabId}
          frameKey={key}
          src={ready.src}
          title={gt`Fast view`}
          frameRef={iframeRef}
          onLoad={() => {
            patchFastViewSession(runtimeTabId, { loadedKey: key });
            // A full page load (link, form, reload) took the armed picker with it. The page can't
            // say so itself: a message posted while it unloads arrives with no source.
            withdrawPick();
          }}
          onRelease={() => {
            if (pickRef.current) post({ type: "t3-preview:pick-cancel" });
          }}
          keepRunning={() =>
            readFastViewSession(runtimeTabId).generation === generation &&
            readFastViewSession(runtimeTabId).ready?.key === key &&
            !isVideoChosen(runtimeTabId) &&
            input.isTabOpen()
          }
        />
      ) : null,
    /** Annotate's handle on the framed page, null while no frame shows. */
    picker: ready
      ? {
          elementPick,
          // Escape must reach the picker inside the frame.
          focusPage: () => iframeRef.current?.focus(),
          frame: () => {
            const frame = iframeRef.current;
            return frame
              ? {
                  rect: frame.getBoundingClientRect(),
                  width: frame.clientWidth,
                  height: frame.clientHeight,
                }
              : null;
          },
        }
      : null,
    toggle,
    navigate,
    back: () => post({ type: "t3-preview:back" }),
    forward: () => post({ type: "t3-preview:forward" }),
    reload,
  };
}
