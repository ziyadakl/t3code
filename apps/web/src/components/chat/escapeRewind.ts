import { useEffect, useEffectEvent, useRef } from "react";

import { FLOATING_LAYER_SELECTOR } from "~/lib/floatingLayer";
import { isTerminalFocused } from "~/lib/terminalFocus";

/** How close two Escape presses must be to count as a double press. */
const DOUBLE_ESCAPE_WINDOW_MS = 500;

export interface EscapeState {
  /** When the last unblocked press landed, or null when none is remembered. */
  readonly lastPressAt: number | null;
}

export const INITIAL_ESCAPE_STATE: EscapeState = { lastPressAt: null };

export interface EscapePressInput {
  readonly now: number;
  readonly blocked: boolean;
  readonly canRewind: boolean;
}

export type EscapeAction = "open-picker" | "none";

export function resolveEscapePress(
  state: EscapeState,
  input: EscapePressInput,
): { action: EscapeAction; nextState: EscapeState } {
  if (input.blocked) return { action: "none", nextState: INITIAL_ESCAPE_STATE };
  if (
    input.canRewind &&
    state.lastPressAt !== null &&
    input.now - state.lastPressAt <= DOUBLE_ESCAPE_WINDOW_MS
  ) {
    return { action: "open-picker", nextState: INITIAL_ESCAPE_STATE };
  }
  return { action: "none", nextState: { lastPressAt: input.now } };
}

/**
 * Whether this Escape press belongs to something other than rewind:
 * a handler that already claimed it, an IME composition, or an open
 * dialog, menu or popover that Escape should close instead, or a focused
 * terminal, where the shell (vim, less, a REPL) reads Escape itself.
 */
export function isEscapeOwnedElsewhere(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || isTerminalFocused()) return true;
  return document.querySelector(FLOATING_LAYER_SELECTOR) !== null;
}

export interface UseDoubleEscapeToRewindOptions {
  /** Off while there is no active thread, so Escape keeps its default meaning. */
  readonly enabled: boolean;
  /** The thread has at least one user message the picker could rewind to. */
  readonly canRewind: boolean;
  readonly onOpenPicker: () => void;
}

/**
 * Escape twice within 500 ms opens the rewind picker, idle or while a turn runs. Stopping a
 * turn on one Escape is Upstream's `thread.stop` keybinding (#50351), not this hook.
 *
 * Listens on `document` in the bubble phase: after the composer's menus and base-ui dialogs,
 * which close on Escape first and keep it, but before Upstream's stop listener on `window`.
 * So a press Upstream stops on still counts as the first of a pair, whatever order the
 * listeners were added in, and the second press's `preventDefault` keeps Upstream from
 * stopping again.
 */
export function useDoubleEscapeToRewind(options: UseDoubleEscapeToRewindOptions): void {
  const stateRef = useRef(INITIAL_ESCAPE_STATE);
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.repeat) return;
    const { action, nextState } = resolveEscapePress(stateRef.current, {
      now: Date.now(),
      canRewind: options.canRewind,
      blocked: isEscapeOwnedElsewhere(event),
    });
    stateRef.current = nextState;
    if (action === "none") return;
    event.preventDefault();
    options.onOpenPicker();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes a document keydown listener (an external system) while enabled
  useEffect(() => {
    if (!options.enabled) return;
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [options.enabled]);
}
