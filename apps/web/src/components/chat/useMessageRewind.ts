import type { EnvironmentThreadShell, ThreadOutline } from "@t3tools/client-runtime/state/shell";
import type { ComposerThreadTarget } from "../../composerDraftStore";
import type { ComposerHandleRef } from "../../composerHandleContext";
import type { SessionPhase } from "../../types";
import { msg, useMessages } from "gt-react";
import { useRef, useState, useEffect, type ComponentProps } from "react";
import { toastManager } from "../ui/toast";
import { useStableCallback } from "../../hooks/useStableCallback";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadRewindChoice } from "@t3tools/contracts/threadRewind";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { readLocalApi } from "../../localApi";
import { findRevertCheckpoint } from "@t3tools/client-runtime/state/thread-checkpoints";
import {
  rewindFileRestoreNeedsTaskFolder,
  threadRewindFileRestore,
} from "@t3tools/client-runtime/state/thread-repositories";
import { filesystemEnvironment } from "../../state/filesystem";
import { type ChatMessage } from "../../types";
import { useComposerDraftStore } from "../../composerDraftStore";
import { threadEnvironment } from "../../state/threads";
import { openRevertConfirm } from "./ChatOverlayHosts";
import { assetEnvironment } from "../../state/assets";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import type { makeThreadErrorSetter } from "../ChatView.logic";
import type { MessageRewindOverlays } from "./MessageRewindOverlays";
import { keepRewindPickerOpen, rewindPickerItems } from "./RewindPicker.logic";
import { useDoubleEscapeToRewind } from "./escapeRewind";
import {
  checkpointRewindPreview,
  decideMessageRewindStart,
  routeMessageRewindChoice,
  deriveMessageRewindMenu,
  deriveMessageRewindTargets,
  loadThreadRewindPreview,
  messageRewindBlockedReason,
  planMessageRewind,
  revertTouchesFiles,
  waitForThreadToStop,
} from "./messageRewind.logic";
import { rewindToMessageWithChoice, type RevertAction } from "./messageRewindSend";

/** What restoring code to before a sent message would change, while its rewind menu is open. */
function useThreadRewindPreview(
  target: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly messageId: MessageId;
  } | null,
) {
  return useEnvironmentQuery(
    target === null
      ? null
      : orchestrationEnvironment.threadRewindPreview({
          environmentId: target.environmentId,
          input: { threadId: target.threadId, messageId: target.messageId },
        }),
  );
}

type RewindTargetsInput = Parameters<typeof deriveMessageRewindTargets>[0];

export interface MessageRewindInput {
  readonly environmentId: EnvironmentId;
  readonly routeThreadRef: ScopedThreadRef;
  readonly routeThreadKey: string;
  readonly currentRouteThreadKeyRef: { readonly current: string | null };
  readonly serverProjection: ThreadOutline | null;
  readonly activeThread: EnvironmentThreadShell | undefined;
  readonly timelineMessages: ReadonlyArray<ChatMessage>;
  readonly phase: SessionPhase;
  readonly isSendBusy: boolean;
  readonly isRevertingCheckpoint: boolean;
  readonly supportsConversationRollback: boolean;
  readonly activeEnvironmentUnavailable: boolean;
  readonly activeEnvironmentUnavailableLabel: string | null;
  readonly promptRef: { current: string };
  readonly composerRef: ComposerHandleRef;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly setThreadError: ReturnType<typeof makeThreadErrorSetter>;
  readonly supportsMessageRewind: boolean;
  /** False: the provider cannot restore code (OpenCode); T3 Code's checkpoints restore it. */
  readonly providerRestoresCode: boolean;
  readonly canInterruptRunningThread: boolean;
  readonly isWorking: boolean;
  readonly isServerThread: boolean;
  readonly timelineEntries: Parameters<typeof deriveMessageRewindTargets>[0]["timelineEntries"];
  readonly turnDiffSummaries: Parameters<typeof revertTouchesFiles>[0];
  // The same inputs the timeline passes, so the Esc picker and the timeline pick one turn count.
  readonly historyGaps: RewindTargetsInput["historyGaps"];
  readonly threadStartCheckpointReady: boolean;
  readonly availableRevertTurnCounts: RewindTargetsInput["availableRevertTurnCounts"];
  readonly unsettledRunId: Exclude<RewindTargetsInput["unsettledRunId"], undefined>;
}

/**
 * Going back to an earlier message: the Claude and OpenCode rewind menu (code, conversation or
 * both), the Esc picker, and Upstream's checkpoint revert for providers without it. Replaces what Upstream's
 * `useTimelineRewind` returns for reverting; that hook keeps the fork-from-run part.
 */
export function useMessageRewind(input: MessageRewindInput) {
  const {
    environmentId,
    routeThreadRef,
    routeThreadKey,
    currentRouteThreadKeyRef,
    serverProjection,
    activeThread,
    timelineMessages,
    phase,
    isSendBusy,
    isRevertingCheckpoint,
    supportsConversationRollback,
    activeEnvironmentUnavailable,
    activeEnvironmentUnavailableLabel,
    promptRef,
    composerRef,
    composerDraftTarget,
    setThreadError,
    supportsMessageRewind,
    providerRestoresCode,
    canInterruptRunningThread,
    isWorking,
    isServerThread,
    timelineEntries,
    turnDiffSummaries,
  } = input;
  const m = useMessages();
  // A provider that rewinds only the conversation (OpenCode) gets its code back
  // from T3 Code's checkpoints, through Upstream's checkpoint revert; these are
  // the checkpoint turn counts that revert uses for each message.
  const checkpointRevertTargets =
    supportsMessageRewind && !providerRestoresCode
      ? deriveMessageRewindTargets({
          timelineEntries,
          turnDiffSummaries,
          historyGaps: input.historyGaps,
          supportsConversationRollback: true,
          supportsMessageRewind: false,
          threadStartCheckpointReady: input.threadStartCheckpointReady,
          availableRevertTurnCounts: input.availableRevertTurnCounts,
          unsettledRunId: input.unsettledRunId,
        })
      : null;
  const worktreePath = activeThread?.worktreePath ?? null;
  const revertCheckpointFor = (messageId: MessageId) =>
    findRevertCheckpoint(serverProjection, checkpointRevertTargets?.get(messageId));
  // Whether code can be restored follows Upstream's revert dialog (`threadRewindFileRestore`).
  const localRewindPreview = (
    messageId: MessageId,
    taskFolder: Parameters<typeof threadRewindFileRestore>[0]["taskFolder"],
  ) =>
    checkpointRewindPreview(
      {
        checkpoints: turnDiffSummaries,
        revertTurnCount: checkpointRevertTargets?.get(messageId),
        worktreePath,
        fileRestore:
          serverProjection === null
            ? null
            : threadRewindFileRestore({
                projection: serverProjection,
                checkpoint: revertCheckpointFor(messageId),
                taskFolder,
                worktreePath,
              }),
      },
      m,
    );
  const createAttachmentAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });

  const revertThreadCheckpoint = useOrchestrationCommand(threadEnvironment.revertCheckpoint, {
    reportFailure: false,
  });
  const interruptThreadTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const rewindThread = useAtomCommand(threadEnvironment.rewind, { reportFailure: false });

  const [pendingRewind, setPendingRewind] = useState<{
    readonly turnCount: number;
    readonly messageId: MessageId;
    readonly routeThreadKey: string;
  } | null>(null);
  if (pendingRewind && pendingRewind.routeThreadKey !== routeThreadKey) {
    setPendingRewind(null);
  }
  // While a Claude message's rewind menu is open, Claude dry-runs a code
  // restore; the code choices show only when it would change files. Without a
  // provider restore, the preview comes from T3 Code's checkpoints instead.
  const rewindPreview = useThreadRewindPreview(
    supportsMessageRewind && providerRestoresCode && pendingRewind !== null && activeThread
      ? { environmentId, threadId: activeThread.id, messageId: pendingRewind.messageId }
      : null,
  );
  // Only a missing snapshot needs the task folder: its repositories may still restore.
  const pendingRevertCheckpoint =
    checkpointRevertTargets === null || pendingRewind === null
      ? undefined
      : revertCheckpointFor(pendingRewind.messageId);
  const taskFolderQuery = useEnvironmentQuery(
    rewindFileRestoreNeedsTaskFolder(pendingRevertCheckpoint) && worktreePath !== null
      ? filesystemEnvironment.taskFolder({ environmentId, input: { worktreePath } })
      : null,
  );
  const messageRewindMenu = deriveMessageRewindMenu(
    providerRestoresCode || pendingRewind === null
      ? { preview: rewindPreview.data, error: rewindPreview.error }
      : {
          preview: localRewindPreview(pendingRewind.messageId, taskFolderQuery.data?.taskFolder),
          error: null,
          restoresCodeAlone: false,
        },
    m,
  );

  // Shows "Rewinding conversation" on this thread while `run` works.
  const withRewindProgress = async (run: () => Promise<void>) => {
    useComposerDraftStore.setState((store) => ({
      rewindingThreadKeys: new Set(store.rewindingThreadKeys).add(routeThreadKey),
    }));
    // `.finally` rather than try/finally: React Compiler cannot compile a
    // `finally` without a `catch`.
    await run().finally(() => {
      useComposerDraftStore.setState((store) => {
        const remaining = new Set(store.rewindingThreadKeys);
        remaining.delete(routeThreadKey);
        return { rewindingThreadKeys: remaining };
      });
    });
  };
  /**
   * Rewinds to before `messageId` with `chosenAction`; without one, rewinds
   * the conversation when no files could change, or opens the rewind menu.
   * Unguarded: callers make sure nothing runs and show the progress.
   */
  const performRewind = async (
    turnCount: number,
    messageId: MessageId,
    chosenAction?: RevertAction,
  ) => {
    const localApi = readLocalApi();
    if (
      !localApi ||
      !activeThread ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    )
      return;
    const message = timelineMessages.find((message) => message.id === messageId);
    if (!message || message.role !== "user") return;
    if (!supportsConversationRollback && !supportsMessageRewind) {
      setThreadError(
        activeThread.id,
        m(
          msg(
            "This provider does not support reverting conversation history. Start a new thread instead.",
          ),
        ),
      );
      return;
    }
    if (activeEnvironmentUnavailable && activeEnvironmentUnavailableLabel) {
      setThreadError(
        activeThread.id,
        m(
          msg`Reconnect ${{ environment: activeEnvironmentUnavailableLabel }} before reverting checkpoints.`,
        ),
      );
      return;
    }
    const rewindBlockedReason = supportsMessageRewind
      ? messageRewindBlockedReason(serverProjection?.runs ?? [], m)
      : null;
    if (rewindBlockedReason !== null) {
      setThreadError(activeThread.id, rewindBlockedReason);
      return;
    }
    // With no file changes since the revert point there is nothing to ask:
    // rewind the conversation and keep the workspace as it is.
    const action: RevertAction | undefined =
      chosenAction ??
      (supportsMessageRewind || revertTouchesFiles(turnDiffSummaries, turnCount)
        ? undefined
        : { type: "checkpoint", restoreFiles: false });
    if (action === undefined) {
      if (supportsMessageRewind) {
        setPendingRewind({ turnCount, messageId, routeThreadKey });
      } else {
        openRevertConfirm(routeThreadKey, { turnCount, messageId });
      }
      return;
    }

    setThreadError(activeThread.id, null);
    const rewind = await rewindToMessageWithChoice({
      message,
      environmentId,
      routeThreadRef,
      threadId: activeThread.id,
      turnCount,
      action,
      // Keep the live checkpoint identity when command context refetches a bounded window.
      checkpoint:
        serverProjection === undefined || serverProjection === null
          ? undefined
          : findRevertCheckpoint(serverProjection, turnCount),
      draftTarget: composerDraftTarget,
      composerHasPendingAttachments: composerRef.current?.hasPendingAttachments() === true,
      createAssetUrl: createAttachmentAssetUrl,
      revertThreadCheckpoint,
      rewindThread,
    });
    if (rewind.error !== null) {
      setThreadError(activeThread.id, rewind.error);
      return;
    }
    if (rewind.notice !== null) {
      toastManager.add({
        type: "warning",
        title: m(msg("Rewind finished")),
        description: rewind.notice,
      });
    }
    if (rewind.prompt !== null && currentRouteThreadKeyRef.current === routeThreadKey) {
      const nextPrompt = rewind.prompt;
      promptRef.current = nextPrompt;
      composerRef.current?.resetCursorState({ prompt: nextPrompt, cursor: nextPrompt.length });
      requestAnimationFrame(() => {
        if (currentRouteThreadKeyRef.current === routeThreadKey) composerRef.current?.focusAtEnd();
      });
    }
  };
  /** The rewind dialogs' entry: refused while a turn runs or a rewind is under way. */
  const onRevertToTurnCount = async (
    turnCount: number,
    messageId: MessageId,
    action?: RevertAction,
  ) => {
    if (!activeThread || isRevertingCheckpoint) return;
    if (phase === "running" || isSendBusy) {
      setThreadError(
        activeThread.id,
        m(msg("Interrupt the current turn before reverting checkpoints.")),
      );
      return;
    }
    await withRewindProgress(() => performRewind(turnCount, messageId, action));
  };
  const onConfirmRevert = (turnCount: number, messageId: MessageId, restoreFiles: boolean) => {
    void onRevertToTurnCount(turnCount, messageId, { type: "checkpoint", restoreFiles });
  };
  const onConfirmRevertStable = useStableCallback(onConfirmRevert);
  /** Runs a menu choice, or says why it cannot run. */
  const runRewindChoice = async (
    turnCount: number,
    messageId: MessageId,
    choice: ThreadRewindChoice,
    instructions?: string,
  ) => {
    const route = routeMessageRewindChoice(
      {
        choice,
        instructions,
        turnCount,
        codeFromCheckpoints: checkpointRevertTargets !== null,
        checkpointTurnCount: checkpointRevertTargets?.get(messageId),
      },
      m,
    );
    if (route.kind === "refuse") {
      if (activeThread) setThreadError(activeThread.id, route.reason);
      return;
    }
    await onRevertToTurnCount(route.turnCount, messageId, route.action);
  };

  // The dry run a click fetched stays mounted while its rewind menu is open,
  // so the menu shows it without asking Claude again, and is released when
  // the menu closes.
  const heldRewindPreviewRef = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the held dry-run preview when the rewind menu closes, a cleanup of an external subscription
  useEffect(() => {
    if (pendingRewind !== null) return;
    heldRewindPreviewRef.current?.();
    heldRewindPreviewRef.current = null;
  }, [pendingRewind]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the held dry-run preview on unmount, a cleanup of an external subscription
  useEffect(() => {
    const held = heldRewindPreviewRef;
    return () => held.current?.();
  }, []);
  const messageRewindStartingRef = useRef(false);
  /**
   * The rewind arrow's one entry. Stops a running turn first, then rewinds
   * the conversation at once when no code choice could apply (the prompt
   * returns to the composer), or opens the rewind menu.
   */
  const requestMessageRewind = async (turnCount: number, messageId: MessageId) => {
    if (!activeThread || isRevertingCheckpoint || messageRewindStartingRef.current) return;
    const threadId = activeThread.id;
    let step = planMessageRewind(
      {
        canInterrupt: canInterruptRunningThread,
        isWorking,
        supportsMessageRewind,
        afterStop: false,
        runs: serverProjection?.runs ?? [],
      },
      m,
    );
    if (step.kind === "refuse") {
      setThreadError(threadId, step.reason);
      return;
    }
    const askInMenu = () => setPendingRewind({ turnCount, messageId, routeThreadKey });
    messageRewindStartingRef.current = true;
    await withRewindProgress(async () => {
      let heldPreview: (() => void) | null = null;
      // Promise `.catch`/`.finally` below, not try/catch/finally: React Compiler
      // cannot compile `finally`, nor a `throw` inside a `try`.
      const start = async () => {
        if (step.kind === "stop-first") {
          const result = await interruptThreadTurn({ environmentId, input: { threadId } });
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            throw squashAtomCommandFailure(result);
          }
          step = planMessageRewind(
            {
              canInterrupt: false,
              isWorking: false,
              supportsMessageRewind,
              afterStop: true,
              runs: await waitForThreadToStop(routeThreadRef),
            },
            m,
          );
        }
        switch (step.kind) {
          case "refuse":
            throw new Error(step.reason);
          case "ask":
            askInMenu();
            return;
          case "check-files": {
            if (!providerRestoresCode) {
              // The task folder is not loaded yet, so a missing snapshot asks in the menu.
              const decision = decideMessageRewindStart({
                preview: localRewindPreview(messageId, undefined),
                asksWhenUnavailable: true,
              });
              if (decision.kind === "ask") {
                if (currentRouteThreadKeyRef.current === routeThreadKey) askInMenu();
                return;
              }
              const route = routeMessageRewindChoice(
                {
                  choice: "conversation",
                  turnCount,
                  codeFromCheckpoints: true,
                  checkpointTurnCount: checkpointRevertTargets?.get(messageId),
                },
                m,
              );
              if (route.kind === "refuse") throw new Error(route.reason);
              await performRewind(route.turnCount, messageId, route.action);
              return;
            }
            const loaded = await loadThreadRewindPreview({
              environmentId,
              threadId,
              messageId,
            });
            heldPreview = loaded.release;
            if (decideMessageRewindStart(loaded).kind === "ask") {
              // Left this thread (or unmounted, which nulls the ref) during
              // the dry run: no menu opens, so `finally` releases it now.
              if (currentRouteThreadKeyRef.current !== routeThreadKey) return;
              heldRewindPreviewRef.current?.();
              heldRewindPreviewRef.current = heldPreview;
              heldPreview = null;
              askInMenu();
              return;
            }
            await performRewind(turnCount, messageId, {
              type: "rewind",
              choice: "conversation",
            });
            return;
          }
          default:
            await performRewind(turnCount, messageId);
        }
      };
      await start()
        .catch((error: unknown) => {
          setThreadError(
            threadId,
            error instanceof Error ? error.message : m(msg("Failed to start the rewind.")),
          );
        })
        .finally(() => {
          heldPreview?.();
        });
    }).finally(() => {
      messageRewindStartingRef.current = false;
    });
  };
  const requestMessageRewindStable = useStableCallback(requestMessageRewind);

  const onRevertTimelineTurn = (targetTurnCount: number, messageId: MessageId) => {
    void requestMessageRewindStable(targetTurnCount, messageId);
  };
  const onRevertTimelineTurnStable = useStableCallback(onRevertTimelineTurn);

  // Esc stops a running turn; Esc twice opens the rewind picker, as in Claude Code.
  const messageRewindTargets = deriveMessageRewindTargets({
    timelineEntries,
    turnDiffSummaries,
    historyGaps: input.historyGaps,
    supportsConversationRollback,
    supportsMessageRewind,
    threadStartCheckpointReady: input.threadStartCheckpointReady,
    availableRevertTurnCounts: input.availableRevertTurnCounts,
    unsettledRunId: input.unsettledRunId,
  });
  const [rewindPickerThreadKey, setRewindPickerThreadKey] = useState<string | null>(null);
  const rewindPickerOpen = rewindPickerThreadKey === routeThreadKey;
  const rewindPickerEntries = rewindPickerOpen
    ? rewindPickerItems(timelineEntries, messageRewindTargets)
    : [];
  const keptRewindPickerThreadKey = keepRewindPickerOpen(rewindPickerThreadKey, {
    routeThreadKey,
    itemCount: rewindPickerEntries.length,
  });
  if (keptRewindPickerThreadKey !== rewindPickerThreadKey) {
    setRewindPickerThreadKey(keptRewindPickerThreadKey);
  }
  useDoubleEscapeToRewind({
    enabled: isServerThread,
    canRewind: messageRewindTargets.size > 0,
    onOpenPicker: () => setRewindPickerThreadKey(routeThreadKey),
  });
  const onChooseRewindPickerMessage = (messageId: MessageId) => {
    setRewindPickerThreadKey(null);
    const turnCount = messageRewindTargets.get(messageId);
    if (turnCount !== undefined) void requestMessageRewindStable(turnCount, messageId);
  };
  const rewindDialogOpen =
    supportsMessageRewind &&
    pendingRewind !== null &&
    pendingRewind.routeThreadKey === routeThreadKey;
  const onCancelRewindDialog = () => setPendingRewind(null);
  const onChooseRewindDialog = (choice: ThreadRewindChoice, instructions?: string) => {
    if (!pendingRewind || pendingRewind.routeThreadKey !== routeThreadKey) return;
    setPendingRewind(null);
    void runRewindChoice(pendingRewind.turnCount, pendingRewind.messageId, choice, instructions);
  };
  const rewindOverlayProps = {
    picker: {
      open: rewindPickerOpen,
      items: rewindPickerEntries,
      onChoose: onChooseRewindPickerMessage,
      onCancel: () => setRewindPickerThreadKey(null),
    },
    dialog: {
      open: rewindDialogOpen,
      rows: messageRewindMenu.rows,
      note: messageRewindMenu.note,
      onCancel: onCancelRewindDialog,
      onChoose: onChooseRewindDialog,
    },
  } satisfies ComponentProps<typeof MessageRewindOverlays>;
  return { rewindOverlayProps, onConfirmRevertStable, onRevertTimelineTurnStable };
}
