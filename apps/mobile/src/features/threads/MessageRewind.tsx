// Fork (rewind on the phone): the ways in (a button under each sent message, and Rewind in the
// menu of held message text) and what the screen shows while a rewind runs.
import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { isRewindTargetMessage } from "@t3tools/client-runtime/state/message-rewind";
import type {
  ThreadFeedEntry,
  ThreadFeedMessage,
} from "@t3tools/client-runtime/work-log/thread-feed";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ThreadRewindChoice } from "@t3tools/contracts/threadRewind";
import * as Atom from "effect/reactivity/Atom";
import * as Haptics from "expo-haptics";
import { T, useGT, useMessages } from "gt-react-native";
import { createContext, type ReactNode, use, useState } from "react";
import { type ColorValue, Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { useStableCallback } from "../../lib/useStableCallback";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  beginMessageRewind,
  type MessageRewindQuestion,
  type MessageRewindResult,
  type MessageRewindThread,
  rewindToMessage,
} from "./messageRewind";
import { MessageRewindSheet } from "./MessageRewindSheet";
import { watchShownPage } from "./threadForkNavigation";

/** The message each thread is rewinding to, kept while the user looks at another thread. */
const rewindingMessagesAtom = Atom.make<Readonly<Record<string, ThreadFeedMessage>>>({}).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:rewinding-messages"),
);

function setRewindingMessage(threadKey: string, message: ThreadFeedMessage | null): void {
  const { [threadKey]: _previous, ...others } = appAtomRegistry.get(rewindingMessagesAtom);
  appAtomRegistry.set(
    rewindingMessagesAtom,
    message === null ? others : { ...others, [threadKey]: message },
  );
}

export function useRewindingMessageId(threadKey: string): MessageId | null {
  return useAtomValue(rewindingMessagesAtom)[threadKey]?.id ?? null;
}

/**
 * The feed as a rewind leaves it. The server removes the later turns a few at a time, so they go
 * together with the message instead of flicking past below it.
 */
export function useFeedWhileRewinding(
  threadKey: string,
  feed: ReadonlyArray<ThreadFeedEntry>,
): ReadonlyArray<ThreadFeedEntry> {
  const message = useAtomValue(rewindingMessagesAtom)[threadKey];
  if (
    message === undefined ||
    feed.some((entry) => entry.type === "message" && entry.message.id === message.id)
  ) {
    return feed;
  }
  return feed.filter((entry) => entry.createdAt < message.createdAt);
}

interface MessageRewindActions {
  readonly rewindingMessageId: MessageId | null;
  readonly canRewind: (message: ThreadFeedMessage) => boolean;
  readonly request: (message: ThreadFeedMessage) => void;
}

const MessageRewindContext = createContext<MessageRewindActions | null>(null);

/** Offers rewind to the messages inside, for the providers that support it. */
export function MessageRewindProvider(props: {
  readonly thread: MessageRewindThread | null;
  readonly threadKey: string;
  readonly provider: ServerProvider | undefined;
  readonly canOperateThread: boolean;
  readonly connected: boolean;
  readonly isWorking: boolean;
  /** Hands over text the composer still holds natively, before the draft is read. */
  readonly flushComposer: () => Promise<unknown>;
  readonly focusComposer: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const { thread, threadKey } = props;
  const rewindingMessageId = useRewindingMessageId(threadKey);
  const [question, setQuestion] = useState<MessageRewindQuestion | null>(null);
  const supported = props.provider?.supportsMessageRewind === true && props.canOperateThread;

  const finish = (result: MessageRewindResult, onScreen: boolean) => {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    if (result.notice !== null) Dialog.alert(gt`Rewind finished`, result.notice);
    else if (result.restoredPrompt && onScreen) requestAnimationFrame(props.focusComposer);
  };
  /** Shows `message` as rewinding while `task` runs, and says so plainly when it fails. */
  const track = (message: ThreadFeedMessage, task: () => Promise<void>) => {
    setRewindingMessage(threadKey, message);
    void task()
      .catch((error: unknown) => {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        Dialog.alert(gt`Could not rewind`, errorDisplayMessage(error, m) ?? gt`Try again.`);
      })
      .finally(() => setRewindingMessage(threadKey, null));
  };
  const request = useStableCallback((message: ThreadFeedMessage) => {
    if (thread === null || rewindingMessageId !== null || question !== null) return;
    if (!props.connected) {
      Dialog.alert(gt`Could not rewind`, gt`Reconnect to this machine, then rewind again.`);
      return;
    }
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const onScreen = watchShownPage();
    track(message, async () => {
      await props.flushComposer();
      const started = await beginMessageRewind(thread, message, props.isWorking);
      if ("rewound" in started) finish(started.rewound, onScreen());
      else if (onScreen()) setQuestion(started.ask);
      else started.ask.release();
    });
  });
  const answer = (choice: ThreadRewindChoice | null) => {
    if (question === null || thread === null) return;
    question.release();
    setQuestion(null);
    if (choice === null) return;
    const onScreen = watchShownPage();
    track(question.message, async () =>
      finish(await rewindToMessage(thread, question.message, choice), onScreen()),
    );
  };
  const canRewind = (message: ThreadFeedMessage) => supported && isRewindTargetMessage(message);

  return (
    <MessageRewindContext value={{ rewindingMessageId, canRewind, request }}>
      {props.children}
      {question !== null && thread !== null ? (
        <MessageRewindSheet
          question={question}
          environmentId={thread.ref.environmentId}
          threadId={thread.ref.threadId}
          providerRestoresCode={thread.providerRestoresCode}
          onClose={answer}
        />
      ) : null}
    </MessageRewindContext>
  );
}

const RewindableMessageContext = createContext<ThreadFeedMessage | null>(null);

/** Marks the message whose text is inside, for `useRewindFromText`. */
export function RewindableMessage(props: {
  readonly message: ThreadFeedMessage;
  readonly children: ReactNode;
}) {
  return (
    <RewindableMessageContext value={props.message}>{props.children}</RewindableMessageContext>
  );
}

/** Rewinds to before the message around this text; undefined where it cannot be rewound. */
export function useRewindFromText(): (() => void) | undefined {
  const message = use(RewindableMessageContext);
  const rewind = use(MessageRewindContext);
  return message !== null && rewind?.canRewind(message) ? () => rewind.request(message) : undefined;
}

/** The rewind button under a sent message; a spinner takes its place while the thread rewinds. */
export function MessageRewindButton(props: {
  readonly message: ThreadFeedMessage;
  readonly tintColor: ColorValue;
}) {
  const gt = useGT();
  const rewind = use(MessageRewindContext);
  if (!rewind?.canRewind(props.message)) return null;
  if (rewind.rewindingMessageId === props.message.id) {
    return (
      <View
        accessible
        accessibilityLiveRegion="polite"
        accessibilityState={{ busy: true }}
        className="h-7 flex-row items-center gap-1.5 px-1"
      >
        <AppActivityIndicator colorClassName="accent-icon" />
        <Text className="font-t3-medium text-xs text-foreground-secondary">
          <T>Rewinding…</T>
        </Text>
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Rewind to before this message`}
      disabled={rewind.rewindingMessageId !== null}
      hitSlop={8}
      className="size-7 items-center justify-center active:opacity-50 disabled:opacity-40"
      onPress={() => rewind.request(props.message)}
    >
      <SymbolView
        name="arrow.uturn.backward"
        size={13}
        tintColor={props.tintColor}
        type="monochrome"
      />
    </Pressable>
  );
}
