// Fork (rewind on the phone): asks what to put back, when the turns after a message changed files.
import {
  deriveMessageRewindMenu,
  REWIND_CHOICE_LABELS,
} from "@t3tools/client-runtime/state/message-rewind";
import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadRewindChoice } from "@t3tools/contracts/threadRewind";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { msg, useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";

import type { AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import type { MessageRewindQuestion } from "./messageRewind";

/** Rows for the choices T3 Code can carry out; the shared menu never lists the summarize ones. */
const CHOICE_ROWS: Partial<
  Record<ThreadRewindChoice, { readonly icon: AppSymbolName; readonly description: string }>
> = {
  "code-and-conversation": {
    icon: "arrow.uturn.backward",
    description: msg("Your files and the chat go back."),
  },
  conversation: {
    icon: "bubble.left",
    description: msg("The chat goes back. Your files stay as they are."),
  },
  code: {
    icon: "doc.text",
    description: msg("Your files go back. The chat stays as it is."),
  },
};

export function MessageRewindSheet(props: {
  readonly question: MessageRewindQuestion;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerRestoresCode: boolean;
  /** Runs once the sheet has left; null for Never mind, the close button or a swipe. */
  readonly onClose: (choice: ThreadRewindChoice | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { question } = props;
  const [open, setOpen] = useState(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops the dry run's subscription however the sheet goes away
  useEffect(() => question.release, [question]);
  const chosen = useRef<ThreadRewindChoice | null>(null);
  // Shows a dry run that was still out when the sheet opened.
  const liveMessageId: MessageId | null =
    props.providerRestoresCode && question.preview === null ? question.message.id : null;
  const live = useEnvironmentQuery(
    liveMessageId === null
      ? null
      : orchestrationEnvironment.threadRewindPreview({
          environmentId: props.environmentId,
          input: { threadId: props.threadId, messageId: liveMessageId },
        }),
  );
  const menu = deriveMessageRewindMenu(
    {
      preview: question.preview ?? live.data,
      error: question.error ?? live.error,
      restoresCodeAlone: props.providerRestoresCode,
    },
    m,
  );
  const choose = (choice: ThreadRewindChoice | null) => {
    chosen.current = choice;
    setOpen(false);
  };
  const quote = replaceComposerContextReferences(question.message.text, (ref) => ref.label).trim();
  return (
    <Sheet
      title={gt`Rewind`}
      initialDetent={0.7}
      open={open}
      onClose={() => props.onClose(chosen.current)}
    >
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, gap: 20 }}>
        <ListSection title={gt`Go back to before this message.`}>
          <Text textRole="body" numberOfLines={2} className="px-4 py-3 text-foreground">
            {quote.length > 0 ? quote : gt`Attachments`}
          </Text>
        </ListSection>
        <ListSection separated {...(menu.note === null ? {} : { footer: menu.note })}>
          {menu.rows.map(({ choice, available }) => {
            const row = CHOICE_ROWS[choice];
            return row === undefined ? null : (
              <ListActionRow
                key={choice}
                icon={row.icon}
                label={m(REWIND_CHOICE_LABELS[choice])}
                description={m(row.description)}
                disabled={!available}
                onPress={() => choose(choice)}
              />
            );
          })}
        </ListSection>
        <ListSection>
          <ListActionRow icon="xmark" label={gt`Never mind`} onPress={() => choose(null)} />
        </ListSection>
      </SheetScrollView>
    </Sheet>
  );
}
