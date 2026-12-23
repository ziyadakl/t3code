import * as Effect from "effect/Effect";
import {
  describeComputerAccess,
  requireFullAccessThread,
} from "../../../computerUse/computerAccess.ts";
import * as ComputerUse from "../../../computerUse/ComputerUse.ts";
import { ComputerUseError } from "../../../computerUse/protocol.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ComputerContentToolkit, ComputerToolkit } from "./tools.ts";

// External OAuth callers have no thread and cannot reach the host computer.
// The thread's mode is read on every call: some providers lower it without a new credential.
// Parts are URI-encoded because thread ids such as "mcp:<uuid>" contain colons.
const caller = McpInvocationContext.requireMcpCapability("computer").pipe(
  Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, "computer use")),
  Effect.mapError((cause) => new ComputerUseError({ code: "disabled", cause })),
  Effect.tap((scope) => requireFullAccessThread(scope.thread.threadId)),
  Effect.map((scope) =>
    [
      scope.environmentId,
      scope.thread.threadId,
      scope.thread.providerInstanceId,
      scope.thread.providerSessionId,
    ]
      .map(encodeURIComponent)
      .join(":"),
  ),
);

// computer_status skips `caller`: a thread without access asks it why, and it touches no app.
// ComputerUse checks the live computer-use settings before every operation and batch step.
export const layer = McpToolAccess.toLayer(ComputerToolkit, {
  computer_status: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext.pipe(
        Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, "computer use")),
      );
      const status = yield* (yield* ComputerUse.ComputerUse).status;
      return yield* describeComputerAccess(
        scope.thread.threadId,
        scope.capabilities.has("computer"),
        status,
      );
    }),
  ),
});

export const layerContent = McpToolAccess.toLayer(ComputerContentToolkit, {
  computer_snapshot: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const id = yield* caller;
      return yield* (yield* ComputerUse.ComputerUse).snapshot(id, {
        ...input,
        includeImage: input.includeImage ?? false,
      });
    }),
  ),
  computer_action: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const id = yield* caller;
      return yield* (yield* ComputerUse.ComputerUse).act(id, input);
    }),
  ),
  computer_open: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const id = yield* caller;
      return yield* (yield* ComputerUse.ComputerUse).open(id, {
        app: input.app,
        activate: input.activate ?? false,
      });
    }),
  ),
});
