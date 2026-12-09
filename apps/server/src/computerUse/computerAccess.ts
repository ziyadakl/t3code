import type { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { ComputerUseError } from "./protocol.ts";

/**
 * Refuses a computer tool call unless the caller's thread is in full access now.
 * The session-creation gate is not enough: Codex, Antigravity and OpenCode switch
 * runtime mode in place, so a credential issued in full access outlives a lowered mode.
 * An unreadable thread is refused.
 */
export const requireFullAccessThread = Effect.fn("computerAccess.requireFullAccessThread")(
  function* (threadId: ThreadId) {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    if (shell?.runtimeMode !== "full-access")
      return yield* new ComputerUseError({ code: "requires_full_access" });
  },
);
