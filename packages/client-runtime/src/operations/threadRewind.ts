/**
 * The client command behind the rewind menu (`thread.rewind`). Fork feature
 * (docs/adr/0003-fork-features-in-own-files.md); `commands.ts` re-exports it so
 * existing importers keep working.
 */
import { CommandId, type MessageId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import type { ThreadRewindChoice } from "@t3tools/contracts/threadRewind";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import { request } from "../rpc/client.ts";
import type { ThreadCommandInput } from "./commands.ts";

export interface RewindThreadInput extends ThreadCommandInput {
  readonly messageId: MessageId;
  readonly choice: ThreadRewindChoice;
  readonly instructions?: string;
}

export const rewindThread = Effect.fn("EnvironmentCommands.rewindThread")(function* (
  input: RewindThreadInput,
) {
  const instructions = input.instructions?.trim() ?? "";
  const commandId =
    input.commandId ?? CommandId.make(yield* (yield* SecureRandom.SecureRandom).uuidV4());
  return yield* request(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
    type: "thread.rewind",
    commandId,
    threadId: input.threadId,
    messageId: input.messageId,
    choice: input.choice,
    ...(instructions.length === 0
      ? {}
      : { instructions: TrimmedNonEmptyString.make(instructions) }),
  });
});
