import type {
  PreviewElementPickInput,
  PreviewElementPickResult,
} from "@t3tools/client-runtime/preview/server-browser-stream";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  PREVIEW_DIRECT_PING_PATH,
  type PreviewDirectUnavailableReason,
} from "@t3tools/contracts/preview";
import * as Redacted from "effect/Redacted";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { create } from "zustand";

import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  acceptFastViewMessage,
  fastViewBlockedByMixedContent,
  fastViewEnterUrl,
  fastViewTarget,
  type FastViewLocation,
  type FastViewTarget,
} from "./previewFastView.logic";

const PING_TIMEOUT_MS = 3_000;
// Well inside the listener's idle window: a page left open sends no requests of its own.
const KEEPALIVE_MS = 3 * 60_000;
const KEEPALIVE_RETRY_MS = 5_000;
// Measured from the frame's load event; the bootstrap reports by DOMContentLoaded.
const REPORT_TIMEOUT_MS = 5_000;

type FallbackReason =
  | PreviewDirectUnavailableReason
  | "error"
  | "mixed-content"
  | "unreachable"
  | "no-report";

type FastResult =
  | { readonly _tag: "ready"; readonly origin: string; readonly src: string }
  | { readonly _tag: "fallback"; readonly reason: FallbackReason };
/** `key` names the tab, port and attempt the result belongs to. */
type FastState = FastResult & { readonly key: string };

/** Whether this browser reaches the listener at `origin`; the ping also keeps it from going idle. */
const pingListener = (origin: string, signal: AbortSignal) =>
  fetch(`${origin}${PREVIEW_DIRECT_PING_PATH}`, {
    credentials: "omit",
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(PING_TIMEOUT_MS)]),
  }).then(
    (response) => response.ok,
    () => false,
  );

/** Tabs a viewer switched to video. A per-viewer choice: another device may still get fast. */
const useFastViewModeStore = create<{ readonly videoTabIds: Readonly<Record<string, true>> }>(
  () => ({ videoTabIds: {} }),
);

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
  /** Whether this viewer may open a listener (`terminal:operate`). */
  readonly enabled: boolean;
  /** The environment HTTP base URL this client is connected through. */
  readonly baseUrl: string | null;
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
  const lastLocationRef = useRef<{ readonly tabId: string; readonly url: string } | null>(null);
  const followedRef = useRef<string | null>(null);
  // The frame's picker answers without ids; this is the one pick it was asked for.
  const pickRef = useRef<{
    readonly id: string;
    readonly answer: (result: PreviewElementPickResult) => void;
  } | null>(null);
  const [generation, setGeneration] = useState(0);
  // An address-bar jump to another port, until the server tab arrives there.
  const [request, setRequest] = useState<{
    readonly tabId: string;
    readonly target: FastViewTarget;
  } | null>(null);
  const [state, setState] = useState<FastState | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  // The attempt whose frame was asked to reload in place.
  const [reloadedKey, setReloadedKey] = useState<string | null>(null);
  const [reported, setReported] = useState<{
    readonly key: string;
    readonly location: FastViewLocation;
  } | null>(null);

  const tabTarget = fastViewTarget(tabUrl);
  const pending = request?.tabId === runtimeTabId ? request : null;
  if (pending && tabTarget?.port === pending.target.port) setRequest(null);
  const target = pending?.target ?? tabTarget;
  const port = target?.port ?? null;
  const available = enabled && runtimeTabId !== null && baseUrl !== null && port !== null;
  const wanted = available && !videoChosen;
  const key = `${runtimeTabId}|${port}|${generation}`;
  const current = state?.key === key ? state : null;
  const ready = wanted && current?._tag === "ready" ? current : null;
  const location = reported?.key === key ? reported.location : null;

  // Reloads and switches keep the page the user reached, not the one the tab opened on.
  const entryPath = useEffectEvent(() => {
    const last = lastLocationRef.current;
    const lastTarget = last?.tabId === runtimeTabId ? fastViewTarget(last.url) : null;
    return lastTarget?.port === port ? lastTarget.path : (target?.path ?? "/");
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the server's direct listener and probes it from this browser before framing it
  useEffect(() => {
    if (!wanted || port === null || baseUrl === null) return;
    const controller = new AbortController();
    const settle = (next: FastResult) => {
      if (!controller.signal.aborted) setState({ ...next, key });
    };
    const fallback = (reason: FallbackReason) => settle({ _tag: "fallback", reason });
    void (async () => {
      const result = await directOpen(
        { environmentId: threadRef.environmentId, input: { port, baseUrl } },
        { signal: controller.signal },
      );
      if (result._tag !== "Success") return fallback("error");
      const opened = result.value;
      if (opened._tag === "unavailable") return fallback(opened.reason);
      if (fastViewBlockedByMixedContent(window.location.protocol, opened.origin)) {
        return fallback("mixed-content");
      }
      if (!(await pingListener(opened.origin, controller.signal))) return fallback("unreachable");
      settle({
        _tag: "ready",
        origin: opened.origin,
        src: fastViewEnterUrl({
          origin: opened.origin,
          ticket: Redacted.value(opened.ticket),
          path: entryPath(),
          parentOrigin: window.location.origin,
        }),
      });
    })();
    return () => controller.abort();
  }, [baseUrl, directOpen, key, port, threadRef.environmentId, wanted]);

  const readyOrigin = ready?.origin ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the listener closes after minutes without a request, so a showing frame pings it, and enters a fresh one once it is gone
  useEffect(() => {
    if (readyOrigin === null) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setInterval> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    // Reopening reloads the frame and drops unsent input, so one lost ping only earns a quick retry.
    const ping = (secondTry = false) =>
      void pingListener(readyOrigin, controller.signal).then((alive) => {
        if (alive || controller.signal.aborted) return;
        if (secondTry) setGeneration((value) => value + 1);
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
    keepAlive();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      controller.abort();
      clearInterval(timer);
      clearTimeout(retry);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [readyOrigin]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a frame that never reports (blocked cookie, no bootstrap) falls back to video after a timeout
  useEffect(() => {
    if (!ready || loadedKey !== key || reported?.key === key) return;
    const timer = setTimeout(
      () =>
        // A reload that never came back may have lost its cookie; a fresh entry tries once more.
        reloadedKey === key
          ? setGeneration((value) => value + 1)
          : setState({ _tag: "fallback", key, reason: "no-report" }),
      REPORT_TIMEOUT_MS,
    );
    return () => clearTimeout(timer);
  }, [key, loadedKey, ready, reloadedKey, reported?.key]);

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
    setReported({ key, location: reportedLocation });
    lastLocationRef.current = { tabId: runtimeTabId, url: reportedLocation.url };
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
      lastLocationRef.current = { tabId: runtimeTabId, url };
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
      setGeneration((value) => value + 1);
      return;
    }
    // Other viewers may share this port's listener; the server closes it once idle.
    setVideoChosen(runtimeTabId, true);
  };

  const reload = () => {
    if (location === null) {
      setGeneration((value) => value + 1);
      return;
    }
    // In place, so the frame keeps its back and forward history.
    setReported(null);
    setReloadedKey(key);
    post({ type: "t3-preview:reload" });
  };

  const fallbackReason =
    !wanted || current?._tag !== "fallback" ? null : fallbackText(current.reason);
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
    frame: ready ? (
      <iframe
        key={key}
        ref={iframeRef}
        title={gt`Fast view`}
        src={ready.src}
        // The frame is another origin, so it cannot lift the sandbox; the sandbox stops it navigating the T3 tab.
        // oxlint-disable-next-line react/iframe-missing-sandbox -- the app needs its own origin for cookies and storage
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
        onLoad={() => {
          setLoadedKey(key);
          // A full page load (link, form, reload) took the armed picker with it. The page can't
          // say so itself: a message posted while it unloads arrives with no source.
          withdrawPick();
        }}
        className="absolute inset-0 h-full w-full border-0 bg-white"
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
