import { PREVIEW_DIRECT_PING_PATH } from "@t3tools/contracts/preview";
import { create } from "zustand";

import type { FastViewLocation } from "./previewFastView.logic";

const PING_TIMEOUT_MS = 3_000;
// Well inside the listener's idle window: a page left open sends no requests of its own.
export const KEEPALIVE_MS = 3 * 60_000;
const PARKED_MAX = 4;
const PARKED_TTL_MS = 60 * 60_000;

/** Whether this browser reaches the listener at `origin`; the ping also keeps it from going idle. */
export const pingListener = (origin: string, signal?: AbortSignal) => {
  const timeout = AbortSignal.timeout(PING_TIMEOUT_MS);
  return fetch(`${origin}${PREVIEW_DIRECT_PING_PATH}`, {
    credentials: "omit",
    cache: "no-store",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }).then(
    (response) => response.ok,
    () => false,
  );
};

export interface FastViewReady {
  readonly key: string;
  readonly origin: string;
  readonly src: string;
}

/** One tab's fast view, kept while its thread is off screen so coming back continues it. */
interface FastViewSession {
  readonly generation: number;
  readonly ready: FastViewReady | null;
  /** The attempt whose frame finished loading. */
  readonly loadedKey: string | null;
  /** The attempt whose frame was asked to reload in place. */
  readonly reloadedKey: string | null;
  readonly reported: { readonly key: string; readonly location: FastViewLocation } | null;
  /** The page the user reached, which outlives the frame that showed it. */
  readonly lastUrl: string | null;
}

const NEW_SESSION: FastViewSession = {
  generation: 0,
  ready: null,
  loadedKey: null,
  reloadedKey: null,
  reported: null,
  lastUrl: null,
};

const useFastViewSessionStore = create<{
  readonly byTabId: Readonly<Record<string, FastViewSession>>;
}>(() => ({ byTabId: {} }));

export const useFastViewSession = (tabId: string | null) =>
  useFastViewSessionStore((state) => (tabId === null ? undefined : state.byTabId[tabId])) ??
  NEW_SESSION;

export const readFastViewSession = (tabId: string) =>
  useFastViewSessionStore.getState().byTabId[tabId] ?? NEW_SESSION;

export const patchFastViewSession = (tabId: string, patch: Partial<FastViewSession>) =>
  useFastViewSessionStore.setState(({ byTabId }) => ({
    byTabId: { ...byTabId, [tabId]: { ...(byTabId[tabId] ?? NEW_SESSION), ...patch } },
  }));

/** Enters a fresh listener, which loads the page again. */
export const restartFastView = (tabId: string) =>
  patchFastViewSession(tabId, { generation: readFastViewSession(tabId).generation + 1 });

interface Frame {
  readonly key: string;
  readonly element: HTMLIFrameElement;
  parked: { readonly since: number; readonly timer: ReturnType<typeof setInterval> } | null;
}

/** One frame per tab, oldest parked first. */
const frames = new Map<string, Frame>();
let parkingLot: HTMLElement | null = null;

type MovableParent = HTMLElement & { moveBefore?: (node: Node, child: Node | null) => void };

/** Moves a live frame without reloading it. False where the browser cannot (no `moveBefore`). */
function moveFrame(parent: MovableParent, element: HTMLIFrameElement): boolean {
  if (!parent.moveBefore || !element.isConnected || !parent.isConnected) return false;
  try {
    parent.moveBefore(element, null);
    return true;
  } catch {
    return false;
  }
}

function disposeFrame(tabId: string, frame: Frame) {
  clearInterval(frame.parked?.timer);
  frame.element.remove();
  if (frames.get(tabId) !== frame) return;
  frames.delete(tabId);
  // Its ticket is spent, so the next visit opens a new listener entry at `lastUrl`.
  if (readFastViewSession(tabId).ready?.key === frame.key) {
    patchFastViewSession(tabId, { ready: null, reported: null, loadedKey: null });
  }
}

/** Puts the tab's running frame in `slot`, or a new one when none is running for `key`. */
export function attachFrame(
  tabId: string,
  key: string,
  slot: HTMLElement,
  createFrame: () => HTMLIFrameElement,
): HTMLIFrameElement {
  const running = frames.get(tabId);
  if (running?.key === key) {
    clearInterval(running.parked?.timer);
    running.parked = null;
    if (running.element.parentElement === slot || moveFrame(slot, running.element)) {
      running.element.style.cssText = "";
      return running.element;
    }
  }
  if (running) {
    frames.delete(tabId);
    running.element.remove();
    clearInterval(running.parked?.timer);
  }
  const element = createFrame();
  slot.append(element);
  frames.set(tabId, { key, element, parked: null });
  return element;
}

/** Called before the slot leaves the page: keeps the frame running out of sight, or ends it. */
export function releaseFrame(tabId: string, key: string, keep: boolean) {
  const frame = frames.get(tabId);
  if (frame?.key !== key) return;
  if (!keep) return disposeFrame(tabId, frame);
  if (!parkingLot?.isConnected) {
    parkingLot = document.createElement("div");
    parkingLot.inert = true;
    // Not `display: none`, which drops the framed page's scroll position.
    parkingLot.style.cssText =
      "position:fixed;top:0;left:0;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none";
    document.body.append(parkingLot);
  }
  const { clientWidth, clientHeight } = frame.element;
  if (!moveFrame(parkingLot, frame.element)) {
    // StrictMode releases and attaches again in place; only a slot that really left ends the frame.
    setTimeout(() => {
      if (!frame.element.isConnected) disposeFrame(tabId, frame);
    });
    return;
  }
  // The same size, so the page does not lay itself out again.
  frame.element.style.cssText = `width:${clientWidth}px;height:${clientHeight}px`;
  const since = Date.now();
  const origin = readFastViewSession(tabId).ready?.origin;
  frame.parked = {
    since,
    timer: setInterval(() => {
      if (Date.now() - since > PARKED_TTL_MS || origin === undefined) {
        disposeFrame(tabId, frame);
      } else if (document.visibilityState === "visible") {
        void pingListener(origin);
      }
    }, KEEPALIVE_MS),
  };
  frames.delete(tabId);
  frames.set(tabId, frame);
  const parked = [...frames].filter(([, entry]) => entry.parked !== null);
  for (const [oldTabId, old] of parked.slice(0, -PARKED_MAX)) disposeFrame(oldTabId, old);
}
