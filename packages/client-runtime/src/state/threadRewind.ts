/**
 * The rewind menu's code-restore preview query. Fork feature
 * (docs/adr/0003-fork-features-in-own-files.md); `orchestration.ts` spreads it.
 * The `rewind` thread command is one `threadCommand` line in `threadCommands.ts`.
 */
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function threadRewindQueryAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    // A dry run of a code restore for one message; always fresh, files change.
    threadRewindPreview: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:orchestration:thread-rewind-preview",
      tag: ORCHESTRATION_V2_WS_METHODS.previewThreadRewind,
      staleTimeMs: 0,
      idleTtlMs: 0,
    }),
  };
}
