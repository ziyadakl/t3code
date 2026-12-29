// Fork (rewind on the phone): rewinds a thread to before a sent message. The rules are the web's,
// from `client-runtime/state/messageRewind.ts`; this file binds them to the phone's state and puts
// the message back in the composer draft.
import { translatableError } from "@t3tools/client-runtime/errors";
import {
  checkpointRewindPreview,
  checkpointTurnCountBefore,
  createMessageRewindSteps,
  decideMessageRewindStart,
  planMessageRewind,
  type RevertAction,
  routeMessageRewindChoice,
} from "@t3tools/client-runtime/state/message-rewind";
import {
  type AtomCommandResult,
  executeAtomQuery,
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  deriveThreadCheckpointSummaries,
  findRevertCheckpoint,
} from "@t3tools/client-runtime/state/thread-checkpoints";
import {
  rewindFileRestoreNeedsTaskFolder,
  threadRewindFileRestore,
} from "@t3tools/client-runtime/state/thread-repositories";
import { waitForAtomValue } from "@t3tools/client-runtime/state/wait-for-atom-value";
import type { ThreadFeedMessage } from "@t3tools/client-runtime/work-log/thread-feed";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import {
  type ChatAttachment,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
} from "@t3tools/contracts/chatAttachment";
import { type ComposerContextRecord, ComposerContextId } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  type OrchestrationV2ThreadRewindPreview,
  type ThreadRewindChoice,
  threadRewindRestoresPrompt,
} from "@t3tools/contracts/threadRewind";
import { sanitizeComposerContextLabel } from "@t3tools/shared/composerContextReferences";
import * as Option from "effect/Option";
import { getMessages, msg } from "gt-react-native";

import { importAttachment } from "../../lib/composerContextClipboard";
import {
  type DraftComposerAttachment,
  removePersistedComposerAttachmentFile,
} from "../../lib/composerImages";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { hasComposerAttachmentImports } from "../../state/composerDraftOperations";
import { filesystemEnvironment } from "../../state/filesystem";
import { acknowledgedThreadMessagesAtom } from "../../state/acknowledged-thread-messages";
import { orchestrationEnvironment } from "../../state/orchestration";
import { formatEnvironmentQueryError } from "../../state/query";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import {
  getComposerDraftSnapshot,
  mergeComposerDraftContent,
  undoComposerDraftMerge,
} from "../../state/use-composer-drafts";
import { threadHasQueuedMessages } from "../../state/use-thread-outbox";
import { selectPendingAcknowledgedMessages } from "./pending-thread-feed";
import { restoredMessageDraft } from "./restoredMessageDraft";

/** How long a rewind sent on a connection that dropped may take to show up in the thread. */
const DROPPED_REQUEST_WAIT_MS = 20_000;

const { waitForThreadToStop, loadThreadRewindPreview, waitForRewindOutcome } =
  createMessageRewindSteps({
    registry: appAtomRegistry,
    threadStateAtom: (ref) => environmentThreadDetails.stateAtom(ref),
    threadRewindPreviewAtom: (target) => orchestrationEnvironment.threadRewindPreview(target),
    formatQueryError: async (cause) => formatEnvironmentQueryError(cause, await getMessages()),
  });

/** One thread, as the rewind steps need it. */
export interface MessageRewindThread {
  readonly ref: ScopedThreadRef;
  readonly draftKey: string;
  readonly worktreePath: string | null;
  /** False: the provider cannot restore code (OpenCode); T3 Code's checkpoints restore it. */
  readonly providerRestoresCode: boolean;
}

/** What the rewind sheet asks about. `release` drops the dry run once the sheet is gone. */
export interface MessageRewindQuestion {
  readonly message: ThreadFeedMessage;
  readonly preview: OrchestrationV2ThreadRewindPreview | null;
  readonly error: string | null;
  readonly release: () => void;
}

export interface MessageRewindResult {
  /** The provider's note for the user, such as files it left alone. */
  readonly notice: string | null;
  readonly restoredPrompt: boolean;
}

const readThreadState = (ref: ScopedThreadRef) =>
  appAtomRegistry.get(environmentThreadDetails.stateAtom(ref));
const readProjection = (ref: ScopedThreadRef) => Option.getOrNull(readThreadState(ref).data);

/** The server cannot see a message that is still leaving the phone, so it would follow the rewind. */
function assertNothingOnItsWay({ ref, draftKey }: MessageRewindThread): void {
  const onItsWay =
    threadHasQueuedMessages(draftKey) ||
    selectPendingAcknowledgedMessages(appAtomRegistry.get(acknowledgedThreadMessagesAtom), {
      threadKey: draftKey,
      queuedMessages: [],
      sequence: appAtomRegistry.get(environmentThreadDetails.sequenceAtom(ref)),
      projectedMessages: readProjection(ref)?.messages,
    }).length > 0;
  if (onItsWay) {
    throw translatableError(msg("Send or remove your queued messages before rewinding."));
  }
}

function throwFailure(result: AtomCommandResult<unknown, unknown>): void {
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
}

/**
 * The first tap on Rewind. Stops a running turn, then rewinds the conversation at once when no
 * file could change, or returns what to ask. Throws with the reason when it cannot start.
 */
export async function beginMessageRewind(
  thread: MessageRewindThread,
  message: ThreadFeedMessage,
  isWorking: boolean,
): Promise<{ readonly ask: MessageRewindQuestion } | { readonly rewound: MessageRewindResult }> {
  const m = await getMessages();
  assertNothingOnItsWay(thread);
  const { environmentId, threadId } = thread.ref;
  const runs = readProjection(thread.ref)?.runs ?? [];
  let step = planMessageRewind(
    {
      canInterrupt: runs.some(
        ({ status }) =>
          status === "preparing" ||
          status === "starting" ||
          status === "running" ||
          status === "waiting",
      ),
      isWorking,
      supportsMessageRewind: true,
      afterStop: false,
      runs,
    },
    m,
  );
  if (step.kind === "stop-first") {
    const result = await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.interruptTurn,
      { environmentId, input: { threadId } },
      { reportFailure: false },
    );
    if (!isAtomCommandInterrupted(result)) throwFailure(result);
    step = planMessageRewind(
      {
        canInterrupt: false,
        isWorking: false,
        supportsMessageRewind: true,
        afterStop: true,
        runs: await waitForThreadToStop(thread.ref),
      },
      m,
    );
  }
  if (step.kind === "refuse") throw new Error(step.reason);

  if (thread.providerRestoresCode) {
    const loaded = await loadThreadRewindPreview({
      environmentId,
      threadId,
      messageId: message.id,
    });
    if (decideMessageRewindStart(loaded).kind === "ask") return { ask: { message, ...loaded } };
    loaded.release();
  } else {
    const preview = await loadCheckpointPreview(thread, message);
    if (decideMessageRewindStart({ preview, asksWhenUnavailable: true }).kind === "ask") {
      return { ask: { message, preview, error: null, release: () => {} } };
    }
  }
  return { rewound: await rewindToMessage(thread, message, "conversation") };
}

/** The checkpoint a code restore goes back to, for a provider that cannot restore code itself. */
function revertCheckpointFor(thread: MessageRewindThread, message: ThreadFeedMessage) {
  const projection = readProjection(thread.ref);
  if (projection === null || thread.providerRestoresCode) return undefined;
  const turnCount = checkpointTurnCountBefore(
    projection,
    message.id,
    readThreadState(thread.ref).history.hasMoreHistory,
  );
  const checkpoint = findRevertCheckpoint(projection, turnCount);
  return turnCount === undefined || checkpoint === undefined
    ? undefined
    : { turnCount, checkpoint, projection };
}

async function loadCheckpointPreview(
  thread: MessageRewindThread,
  message: ThreadFeedMessage,
): Promise<OrchestrationV2ThreadRewindPreview> {
  const { worktreePath } = thread;
  const revert = revertCheckpointFor(thread, message);
  // Only a missing snapshot needs the task folder: its repositories may still restore.
  const taskFolder =
    worktreePath !== null && rewindFileRestoreNeedsTaskFolder(revert?.checkpoint)
      ? await executeAtomQuery(
          appAtomRegistry,
          filesystemEnvironment.taskFolder({
            environmentId: thread.ref.environmentId,
            input: { worktreePath },
          }),
          { reportFailure: false },
        )
      : null;
  return checkpointRewindPreview(
    {
      checkpoints: revert === undefined ? [] : deriveThreadCheckpointSummaries(revert.projection),
      revertTurnCount: revert?.turnCount,
      worktreePath,
      fileRestore:
        revert === undefined
          ? null
          : threadRewindFileRestore({
              projection: revert.projection,
              checkpoint: revert.checkpoint,
              taskFolder: taskFolder?._tag === "Success" ? taskFolder.value.taskFolder : undefined,
              worktreePath,
            }),
    },
    await getMessages(),
  );
}

/**
 * Rewinds to before `message` with `choice`. When that restores the conversation, the message and
 * its attachments join the composer draft, below any text already there. They join it before the
 * rewind is sent, so a phone that locks, quits or drops its connection cannot lose them. Throws
 * with the reason on failure, and takes them out again when the rewind is known not to have run.
 */
export async function rewindToMessage(
  thread: MessageRewindThread,
  message: ThreadFeedMessage,
  choice: ThreadRewindChoice,
): Promise<MessageRewindResult> {
  const m = await getMessages();
  const revert = revertCheckpointFor(thread, message);
  const route = routeMessageRewindChoice(
    {
      choice,
      // `thread.rewind` names the message; only a checkpoint revert goes by turn count.
      turnCount: 0,
      codeFromCheckpoints: !thread.providerRestoresCode,
      checkpointTurnCount: revert?.turnCount,
    },
    m,
  );
  if (route.kind === "refuse") throw new Error(route.reason);

  const restoredPrompt = threadRewindRestoresPrompt(choice);
  const attachments = restoredPrompt ? await copyMessageAttachments(thread, message) : [];
  const commandId = CommandId.make(uuidv4());
  const draftBefore = getComposerDraftSnapshot(thread.draftKey);
  let draftMerged = draftBefore;
  let mayHaveRun = false;
  try {
    if (restoredPrompt) {
      try {
        await mergeComposerDraftContent(thread.draftKey, {
          ...restoredMessageDraft(message, attachments),
          attachments,
          chipsMissingFiles: true,
        });
      } finally {
        draftMerged = getComposerDraftSnapshot(thread.draftKey);
      }
    }
    const notice = await waitForRewindOutcome(
      thread.ref,
      message.id,
      commandId,
      async () => {
        mayHaveRun = true;
        const result = await sendRewind(thread, message, commandId, {
          action: route.action,
          turnCount: route.turnCount,
          checkpoint: revert?.checkpoint,
        });
        if (!isAtomCommandOutcomeUnknown(result)) {
          mayHaveRun = result._tag === "Success";
          return throwFailure(result);
        }
        // The phone drops its connection whenever it sleeps; the server may still have the rewind.
        if (!(await rewindReachedThread(thread.ref, commandId))) throwFailure(result);
      },
      { awaitsRecordedOutcome: route.action.type === "rewind", forPhone: true },
    );
    return { notice, restoredPrompt };
  } catch (error) {
    if (mayHaveRun && readProjection(thread.ref)?.thread.rollbackFailure?.requestId !== commandId) {
      throw translatableError(
        msg("The rewind was not confirmed. Check the chat before you try again."),
      );
    }
    if (draftMerged !== draftBefore) {
      await undoComposerDraftMerge(thread.draftKey, draftBefore, draftMerged);
    }
    await discardAttachments(attachments);
    throw error;
  }
}

function sendRewind(
  { ref: { environmentId, threadId } }: MessageRewindThread,
  message: ThreadFeedMessage,
  commandId: CommandId,
  {
    action,
    turnCount,
    checkpoint,
  }: {
    readonly action: RevertAction;
    readonly turnCount: number;
    readonly checkpoint: ReturnType<typeof findRevertCheckpoint>;
  },
): Promise<AtomCommandResult<unknown, unknown>> {
  const options = { reportFailure: false };
  return action.type === "rewind"
    ? runAtomCommand(
        appAtomRegistry,
        threadEnvironment.rewind,
        {
          environmentId,
          input: { commandId, threadId, messageId: message.id, choice: action.choice },
        },
        options,
      )
    : runAtomCommand(
        appAtomRegistry,
        threadEnvironment.revertCheckpoint,
        {
          environmentId,
          input: {
            commandId,
            threadId,
            turnCount,
            restoreFiles: action.restoreFiles,
            ...(checkpoint === undefined
              ? {}
              : { checkpointId: checkpoint.id, scopeId: checkpoint.scopeId }),
          },
        },
        options,
      );
}

async function rewindReachedThread(ref: ScopedThreadRef, commandId: CommandId): Promise<boolean> {
  for (;;) {
    const startedAt = Date.now();
    const reached = await waitForAtomValue({
      registry: appAtomRegistry,
      atom: environmentThreadDetails.stateAtom(ref),
      predicate: (state) => Option.getOrNull(state.data)?.thread.rollbackRequestId === commandId,
      timeoutMs: DROPPED_REQUEST_WAIT_MS,
    });
    // A wait that took far longer slept with the phone, so the thread has yet to catch up.
    if (reached || Date.now() - startedAt < 2 * DROPPED_REQUEST_WAIT_MS) return reached;
  }
}

/** Copies the message's files to the phone before the rewind, so a failed copy loses nothing. */
async function copyMessageAttachments(
  thread: MessageRewindThread,
  message: ThreadFeedMessage,
): Promise<ReadonlyArray<DraftComposerAttachment>> {
  if (hasComposerAttachmentImports(thread.draftKey)) {
    throw translatableError(msg("Wait for attachments to finish preparing before rewinding."));
  }
  const sent = message.attachments ?? [];
  if (
    getComposerDraftSnapshot(thread.draftKey).attachments.length + sent.length >
    PROVIDER_SEND_TURN_MAX_ATTACHMENTS
  ) {
    throw translatableError(
      msg("Make room for this message's attachments in the composer before rewinding."),
    );
  }
  const signal = new AbortController().signal;
  const copies = await Promise.allSettled(
    sent.map((attachment) =>
      importAttachment(attachmentRecord(attachment), thread.ref.environmentId, signal),
    ),
  );
  const copied = copies.flatMap((copy) => (copy.status === "fulfilled" ? [copy.value] : []));
  const failed = copies.find((copy) => copy.status === "rejected");
  if (failed === undefined) return copied;
  await discardAttachments(copied);
  throw failed.reason;
}

type AttachmentRecord = Extract<ComposerContextRecord, { attachmentId: string }>;

function attachmentRecord(attachment: ChatAttachment): AttachmentRecord {
  if (attachment.type !== "image" && attachment.type !== "file") {
    throw translatableError(msg("This message has an attachment that cannot be restored."));
  }
  return {
    version: 1,
    kind: attachment.type,
    contextId: ComposerContextId.make(attachment.id),
    label: sanitizeComposerContextLabel(attachment.name, attachment.type),
    attachmentId: attachment.id,
    name: attachment.name,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.sizeBytes,
  };
}

async function discardAttachments(
  attachments: ReadonlyArray<DraftComposerAttachment>,
): Promise<void> {
  await Promise.all(
    attachments.map(({ fileUri }) => fileUri && removePersistedComposerAttachmentFile(fileUri)),
  );
}
