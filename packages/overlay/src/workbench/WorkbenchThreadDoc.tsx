/**
 * A thread in the reading pane: the question with its quick picks, then the
 * conversation, replies still being sent, and what the agent is doing.
 */
import type { ReactElement } from "react";
import type { FeedbackState } from "@ryansaxe/pair-protocol/overlay-types";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import {
  isPureAckMessage,
  isWakeDeliveryFailed,
  MessageAckBadge,
  resolveVisibleStatusText,
  ThreadMessageRow,
  ThreadQuickPicks,
  ThreadWorkingRow,
  WakeDeliveryBanner,
} from "../components/ThreadMessages.tsx";
import { stableItemKey } from "../store/overlayStore.ts";
import { activeThreadStatus } from "../store/reviewHelpers.ts";
import { useWorkbenchContext } from "./useCommandSheet.ts";
import type {
  PendingWorkbenchReply,
  WorkbenchMessage,
  WorkbenchThreadItem,
} from "./workbenchModel.ts";

const DELIVERED_WINDOW_MS = 15_000;

/** The hub can echo a reply back before its own request settles. */
function isAlreadyDelivered(
  messages: readonly WorkbenchMessage[],
  entry: PendingWorkbenchReply,
): boolean {
  if (entry.status !== "sending") return false;
  return messages.slice(-4).some((msg) => {
    if (msg.author !== "reviewer") return false;
    if (msg.markdown.trim() !== entry.text.trim()) return false;
    const gapMs = Date.parse(msg.createdAt) - Date.parse(entry.createdAt);
    return Number.isNaN(gapMs) || Math.abs(gapMs) <= DELIVERED_WINDOW_MS;
  });
}

export interface ThreadLiveState {
  readonly statusText?: string;
  readonly unsent: readonly PendingWorkbenchReply[];
  /** Set once the agent has the reviewer's last message. */
  readonly isAcknowledged: boolean;
  /** The reviewer's last message, when it never reached the agent. */
  readonly undelivered?: WorkbenchMessage;
}

export function deriveThreadLiveState(
  item: WorkbenchThreadItem,
  feedback: FeedbackState,
  pending: readonly PendingWorkbenchReply[],
): ThreadLiveState {
  const { artifactId, status, runs, threads } = feedback;
  const local = threads.find((t) => t.id === item.threadId);
  const statusText = local
    ? activeThreadStatus({ kind: "thread", thread: local }, status, {
        artifactId,
        runs,
      })
    : item.activeStatusText;
  const unsent = pending.filter(
    (entry) => !isAlreadyDelivered(item.messages, entry),
  );
  const last = unsent.length === 0 ? item.messages.at(-1) : undefined;
  const isAcknowledged =
    last?.author === "reviewer" && last.id === item.acknowledgedMessageId;
  return {
    statusText: resolveVisibleStatusText(item.messages, statusText),
    unsent,
    isAcknowledged,
    undelivered:
      !isAcknowledged && isWakeDeliveryFailed(last) ? last : undefined,
  };
}

function ThreadFooter(props: {
  readonly item: WorkbenchThreadItem;
  readonly live: ThreadLiveState;
}): ReactElement | null {
  const { item, live } = props;
  const { onRetryWake } = useWorkbenchContext().props;
  const { undelivered } = live;
  if (undelivered?.delivery) {
    return (
      <WakeDeliveryBanner
        receipt={undelivered.delivery}
        retryTarget={{
          targetKind: "thread",
          targetId: item.threadId,
          messageId: undelivered.id,
          artifactId: item.targetId,
        }}
        onRetryWake={onRetryWake}
      />
    );
  }
  if (live.statusText) {
    return (
      <ThreadWorkingRow
        statusText={live.statusText}
        rowClassName="cw-msg ov-msg is-agent"
        whoClassName="cw-msg-who ov-who"
        iconClassName="cw-agent-ic"
      />
    );
  }
  return live.isAcknowledged ? (
    <div className="msg-foot ov-row ov-fg-3 ov-gap-8">
      <MessageAckBadge label="Sent to agent" />
    </div>
  ) : null;
}

/** A question is its own heading, so it leads only when it says more than that. */
function findOpening(item: WorkbenchThreadItem): WorkbenchMessage | undefined {
  const first = item.messages[0];
  const text = first?.markdown.trim();
  return item.typeLabel === "Ask" && text && text !== item.title.trim()
    ? first
    : undefined;
}

export function ThreadReadingDoc(props: {
  readonly item: WorkbenchThreadItem;
  readonly live: ThreadLiveState;
  readonly apiBase: string;
  readonly theme: PageTheme;
}): ReactElement {
  const { item, live } = props;
  const { model, handlers } = useWorkbenchContext();
  const { pending } = model.active;
  const isAsk = item.typeLabel === "Ask";
  const opening = findOpening(item);
  const conversation = item.messages.filter((msg) => msg !== opening);
  const answered =
    pending.findLast((entry) => entry.selectedOptionId) ??
    item.messages.findLast((msg) => msg.selectedOptionId);
  const shared = {
    variant: "workbench",
    apiBase: props.apiBase,
    theme: props.theme,
    onPreviewAttachment: handlers.previewAttachment,
  } as const;

  const renderMessage = (msg: WorkbenchMessage): ReactElement => (
    <ThreadMessageRow
      {...shared}
      key={stableItemKey(msg.id)}
      threadId={item.threadId}
      msg={msg}
      opening={msg === opening}
      onReaction={handlers.toggleReaction}
    />
  );

  return (
    <article className="">
      {isAsk && <h2 className="cw-h ov-fg">{item.title}</h2>}
      {item.anchorQuote && (
        <blockquote className="cw-quote ov-fg-2">{item.anchorQuote}</blockquote>
      )}
      {opening && renderMessage(opening)}
      <ThreadQuickPicks
        options={item.resolved ? [] : item.options}
        answeredOptionId={answered?.selectedOptionId ?? null}
        className="cw-picks"
        onPick={handlers.pickOption}
      />
      <div className="cw-thread ov-col ov-gap-4">
        {conversation.map((msg) =>
          isPureAckMessage(msg) ? (
            <MessageAckBadge key={stableItemKey(msg.id)} />
          ) : (
            renderMessage(msg)
          ),
        )}
        {live.unsent.map((entry) => (
          <ThreadMessageRow
            {...shared}
            key={entry.id}
            msg={{
              author: "reviewer",
              markdown: entry.text,
              attachments: entry.attachments ?? [],
              createdAt: entry.createdAt,
            }}
            pending={entry.status !== "failed"}
            onRetrySend={
              entry.status === "failed"
                ? () => handlers.retryReply(entry.id)
                : undefined
            }
          />
        ))}
        <ThreadFooter item={item} live={live} />
      </div>
    </article>
  );
}
