/**
 * Unified `<ThreadConversation>` component used by BOTH anchored Thread
 * Popovers AND the Inbox/Workbench Detail Pane. Owns message rendering,
 * paginated history loading, quick-pick options, live scroll/arrival motion,
 * quiet reactions, pending/failed retries, and unified delivery status footers.
 */
import { memo, type ReactElement, type ReactNode, useRef } from "react";
import { Check, Sparkles } from "lucide-react";
import type {
  Attachment,
  DeliveryReceipt,
  FeedbackState,
  LiveRun,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import { useThreadLiveMotion } from "../hooks/threadScroll.ts";
import { useThreadSearchHighlight } from "../hooks/usePinLifecycle.ts";
import { renderBlockMarkdown } from "../lib/markdown.tsx";
import { hasSubstantiveContent } from "../state/notifications.ts";
import {
  isWakeDeliveryFailed,
  resolveThreadDeliveryStage,
  resolveVisibleStatusText,
  type ThreadDeliveryStage,
} from "../state/runStatus.ts";
import {
  type PendingThreadReply,
  stableItemKey,
  type ThreadHistoryView,
  type ThreadStoreMessage,
  useThreadHistoryState,
} from "../state/threadStore.ts";
import {
  formatFullTimestamp,
  formatMessageTimestamp,
} from "../workbench/workbenchModel.ts";
import { resolveActiveThreadOptions } from "../workbench/workbenchSnippets.ts";
import {
  AttachmentStrip,
  MessageRichFrames,
  MessageSourcesAndSteps,
} from "./AttachmentStrip.tsx";
import { MessageReactions } from "./MessageReactions.tsx";
import { type RetryWake, WakeDeliveryBanner } from "./OverlayControls.tsx";
import {
  MessageAckBadge,
  ThreadHistoryLoader,
  ThreadNewReplyPill,
  ThreadStatusFooter,
} from "./ThreadStatusViews.tsx";

function MessageTimestamp(props: {
  readonly createdAt: string;
}): ReactElement | null {
  const label = formatMessageTimestamp(props.createdAt);
  if (!label) return null;
  return (
    <time
      className="msg-time ov-fg-3 ov-num ov-fixed ov-nowrap"
      dateTime={props.createdAt}
      title={formatFullTimestamp(props.createdAt) || undefined}
    >
      {label}
    </time>
  );
}

function keyParagraphs(
  paragraphs: readonly string[],
): Array<{ readonly text: string; readonly key: string }> {
  let offset = 0;
  return paragraphs.map((text) => {
    const key = `p:${offset}:${text.slice(0, 16)}`;
    offset += text.length + 2;
    return { text, key };
  });
}

const EditorialProse = memo(function EditorialProse(props: {
  readonly text: string;
}): ReactElement | null {
  const normalized = props.text.replaceAll("\r\n", "\n").trim();
  if (!normalized) return null;
  const paragraphs = normalized.includes("```")
    ? [normalized]
    : normalized
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean);
  return (
    <>
      {keyParagraphs(paragraphs).map(({ text, key }) => (
        <div key={key} className="cw-prose ov-fg">
          {renderBlockMarkdown(text)}
        </div>
      ))}
    </>
  );
});

function MessageRowHeader(props: {
  readonly variant: "popover" | "workbench";
  readonly msg: ThreadStoreMessage;
}): ReactElement {
  const { msg } = props;
  const isAgent = msg.author === "agent";
  if (props.variant === "workbench") {
    return (
      <div className="cw-msg-who ov-who">
        {isAgent && (
          <Sparkles size={13} className="cw-agent-ic" aria-hidden="true" />
        )}
        <b>{isAgent ? "Agent" : "You"}</b>
        <MessageTimestamp createdAt={msg.createdAt} />
      </div>
    );
  }
  return (
    <div className="who ov-who">
      {isAgent && (
        <>
          <Sparkles size={13} />
          <b>Agent</b>
          <MessageTimestamp createdAt={msg.createdAt} />
        </>
      )}
    </div>
  );
}

function PopoverMessageFooter(props: {
  readonly threadId: string;
  readonly msg: ThreadStoreMessage;
  readonly acknowledged: boolean;
  readonly showDeliveryWarning: boolean;
  readonly onRetryWake?: RetryWake;
}): ReactElement {
  const { id, author, createdAt, delivery } = props.msg;
  const showTime =
    author === "reviewer" && formatMessageTimestamp(createdAt).length > 0;
  return (
    <>
      {(showTime || props.acknowledged) && (
        <div className="msg-foot ov-row ov-fg-3 ov-gap-8">
          {showTime && <MessageTimestamp createdAt={createdAt} />}
          {props.acknowledged && <MessageAckBadge />}
        </div>
      )}
      {props.showDeliveryWarning && delivery && id && (
        <WakeDeliveryBanner
          receipt={delivery}
          retryTarget={{
            targetKind: "thread",
            targetId: props.threadId,
            messageId: id,
          }}
          onRetryWake={props.onRetryWake}
        />
      )}
    </>
  );
}

function MessageRowBody(props: {
  readonly variant: "popover" | "workbench";
  readonly threadId?: string;
  readonly msg: ThreadStoreMessage;
  readonly apiBase: string;
  readonly theme: "light" | "dark";
  readonly onPreviewAttachment: (att: Attachment) => void;
}): ReactElement {
  const { msg } = props;
  const isWorkbench = props.variant === "workbench";
  const inner = (
    <>
      {isWorkbench ? (
        <EditorialProse text={msg.markdown} />
      ) : (
        msg.markdown.trim().length > 0 && (
          <div className="body">{renderBlockMarkdown(msg.markdown)}</div>
        )
      )}
      <MessageRichFrames
        apiBase={props.apiBase}
        threadId={props.threadId}
        messageId={msg.id}
        html={msg.html}
        tsx={msg.tsx}
        theme={props.theme}
      />
      <AttachmentStrip
        attachments={msg.attachments}
        apiBase={props.apiBase}
        className={isWorkbench ? "atts ov-row ov-gap-8 cw-msg-atts" : undefined}
        itemClassName={isWorkbench ? "att ov-fixed att-open" : undefined}
        fileIconSize={isWorkbench ? 12 : undefined}
        onPreviewAttachment={props.onPreviewAttachment}
      />
      <MessageSourcesAndSteps sources={msg.sources} steps={msg.steps} />
    </>
  );
  return isWorkbench ? <div className="cw-msg-body">{inner}</div> : inner;
}

function resolveMessageRowClass(
  variant: "popover" | "workbench",
  author: "reviewer" | "agent",
  opening?: boolean,
): string {
  if (variant === "workbench") {
    if (opening) return "cw-msg ov-msg is-agent cw-ask-lead";
    return author === "agent"
      ? "cw-msg ov-msg is-agent"
      : "cw-msg ov-msg is-you";
  }
  return author === "reviewer" ? "msg ov-msg you" : "msg ov-msg agent";
}

function MessageRowFooter(props: {
  readonly variant: "popover" | "workbench";
  readonly threadId?: string;
  readonly msg: ThreadStoreMessage;
  readonly acknowledged?: boolean;
  readonly showDeliveryWarning?: boolean;
  readonly onRetryWake?: RetryWake;
  readonly onRetrySend?: () => void;
}): ReactElement {
  return (
    <>
      {props.variant === "popover" && props.threadId && (
        <PopoverMessageFooter
          threadId={props.threadId}
          msg={props.msg}
          acknowledged={Boolean(props.acknowledged)}
          showDeliveryWarning={Boolean(props.showDeliveryWarning)}
          onRetryWake={props.onRetryWake}
        />
      )}
      {props.variant === "workbench" && props.acknowledged && (
        <MessageAckBadge />
      )}
      {props.onRetrySend && (
        <span className="cw-msg-err">
          Not delivered ·{" "}
          <button
            type="button"
            className="cw-retry-btn"
            onClick={props.onRetrySend}
          >
            Retry
          </button>
        </span>
      )}
    </>
  );
}

const ThreadMessageRow = memo(function ThreadMessageRow(props: {
  readonly variant: "popover" | "workbench";
  readonly threadId?: string;
  readonly msg: ThreadStoreMessage;
  readonly apiBase: string;
  readonly theme: "light" | "dark";
  readonly opening?: boolean;
  readonly pending?: boolean;
  readonly acknowledged?: boolean;
  readonly showDeliveryWarning?: boolean;
  readonly onReaction?: (messageId: string, emoji: string) => void;
  readonly onPreviewAttachment: (att: Attachment) => void;
  readonly onRetryWake?: RetryWake;
  readonly onRetrySend?: () => void;
}): ReactElement {
  const { msg, variant } = props;
  return (
    <div
      className={resolveMessageRowClass(variant, msg.author, props.opening)}
      data-msg-id={msg.id ? stableItemKey(msg.id) : undefined}
      data-pending={props.pending ? "" : undefined}
    >
      <MessageRowHeader variant={variant} msg={msg} />
      <MessageRowBody
        variant={variant}
        threadId={props.threadId}
        msg={msg}
        apiBase={props.apiBase}
        theme={props.theme}
        onPreviewAttachment={props.onPreviewAttachment}
      />
      {msg.author === "agent" && msg.id && props.onReaction && (
        <MessageReactions
          message={{ id: msg.id, reactions: msg.reactions }}
          onReaction={props.onReaction}
        />
      )}
      <MessageRowFooter
        variant={variant}
        threadId={props.threadId}
        msg={msg}
        acknowledged={props.acknowledged}
        showDeliveryWarning={props.showDeliveryWarning}
        onRetryWake={props.onRetryWake}
        onRetrySend={props.onRetrySend}
      />
    </div>
  );
});

function ThreadQuickPicks(props: {
  readonly options: readonly ThreadOption[];
  readonly className: "pop-picks" | "cw-picks";
  readonly onPick: (option: ThreadOption) => void;
}): ReactElement | null {
  if (props.options.length === 0) return null;
  return (
    <div
      className={`${props.className} ov-col ov-gap-6`}
      role="radiogroup"
      aria-label="Options"
    >
      {props.options.map((opt, idx) => {
        const desc = opt.description?.trim();
        return (
          <button
            key={opt.id}
            type="button"
            aria-pressed={false}
            className="cw-pick ov-block ov-fg"
            onClick={() => props.onPick(opt)}
          >
            <span className="cw-pick-n ov-num ov-fg-3">{idx + 1}</span>
            <span className="ov-col ov-min0 ov-gap-2">
              <span className="cw-pick-label">{opt.label}</span>
              {desc && <span className="cw-pick-desc ov-fg-3">{desc}</span>}
            </span>
            <span className="ic" aria-hidden="true">
              <Check size={14} />
            </span>
          </button>
        );
      })}
    </div>
  );
}

const isPureAckMessage = (msg: ThreadStoreMessage): boolean =>
  msg.author === "agent" && !hasSubstantiveContent(msg);

function resolveReviewerDeliveryFlags(opts: {
  readonly msg: ThreadStoreMessage;
  readonly isLast: boolean;
  readonly acknowledgedMessageId: string | undefined;
  readonly visibleStatusText: string | undefined;
}): { readonly acknowledged: boolean; readonly showDeliveryWarning: boolean } {
  if (!opts.isLast || opts.msg.author !== "reviewer") {
    return { acknowledged: false, showDeliveryWarning: false };
  }
  const acknowledged =
    opts.acknowledgedMessageId === opts.msg.id && !opts.visibleStatusText;
  const showDeliveryWarning =
    !acknowledged &&
    (isWakeDeliveryFailed(opts.msg) || !opts.visibleStatusText);
  return { acknowledged, showDeliveryWarning };
}

interface ThreadConversationProps {
  readonly variant: "popover" | "workbench";
  readonly targetId: string;
  readonly threadId: string;
  readonly messages: readonly ThreadStoreMessage[];
  readonly hasOlderMessages?: boolean;
  readonly resolved?: boolean;
  readonly options?: readonly ThreadOption[];
  readonly acknowledgedMessageId?: string;
  readonly statusText?: string;
  readonly runs?: FeedbackState["runs"];
  readonly fallbackSteps?: LiveRun["steps"];
  readonly runError?: string;
  readonly stalledSinceMs?: number;
  readonly unsentReplies?: readonly PendingThreadReply[];
  readonly highlightQuery?: string;
  readonly apiBase: string;
  readonly theme: "light" | "dark";
  readonly workbenchLead?: {
    readonly title: string;
    readonly isAsk: boolean;
    readonly anchorQuote: string | null;
    readonly opening?: ThreadStoreMessage;
    readonly afterConversation?: ReactNode;
  };
  readonly externalHistory?: ThreadHistoryView;
  readonly onPickOption?: (option: ThreadOption) => void;
  readonly onReaction?: (messageId: string, emoji: string) => void;
  readonly onPreviewAttachment: (att: Attachment) => void;
  readonly onRetryWake?: RetryWake;
  readonly onRetrySend?: (replyId: string) => void;
  readonly onPingRun?: (
    runId: string,
    targetId?: string,
  ) => Promise<void> | void;
}

function resolveUndeliveredMessage(
  conv: ThreadConversationProps,
  displayed: readonly ThreadStoreMessage[],
  unsent: readonly PendingThreadReply[],
): { readonly id: string; readonly delivery: DeliveryReceipt } | undefined {
  if (conv.variant !== "workbench" || unsent.length > 0) return undefined;
  const last = displayed.at(-1);
  if (!last?.delivery || !isWakeDeliveryFailed(last)) return undefined;
  if (last.author === "reviewer" && last.id === conv.acknowledgedMessageId) {
    return undefined;
  }
  return { id: last.id, delivery: last.delivery };
}

function toPendingMessage(entry: PendingThreadReply): ThreadStoreMessage {
  return {
    id: entry.id,
    author: "reviewer",
    markdown: entry.text,
    attachments: [...(entry.attachments ?? [])],
    createdAt: entry.createdAt,
  };
}

function ConversationRows(props: {
  readonly conv: ThreadConversationProps;
  readonly displayed: readonly ThreadStoreMessage[];
  readonly loadingOlder: boolean;
  readonly visibleStatusText: string | undefined;
  readonly deliveryStage: ThreadDeliveryStage | null;
  readonly activeOptions: readonly ThreadOption[];
}): ReactElement {
  const { conv, displayed, loadingOlder, visibleStatusText, deliveryStage } =
    props;
  const unsent = conv.unsentReplies ?? [];
  const lastPending = unsent.findLast((e) => e.status === "sending");
  const isPopover = conv.variant === "popover";
  return (
    <>
      <ThreadHistoryLoader loading={loadingOlder} />
      {displayed.map((msg, idx) => {
        const key = stableItemKey(msg.id);
        if (isPureAckMessage(msg)) return <MessageAckBadge key={key} />;
        const flags = resolveReviewerDeliveryFlags({
          msg,
          isLast: idx === displayed.length - 1 && unsent.length === 0,
          acknowledgedMessageId: conv.acknowledgedMessageId,
          visibleStatusText,
        });
        return (
          <ThreadMessageRow
            key={key}
            variant={conv.variant}
            threadId={conv.threadId}
            msg={msg}
            acknowledged={flags.acknowledged}
            showDeliveryWarning={isPopover && flags.showDeliveryWarning}
            apiBase={conv.apiBase}
            theme={conv.theme}
            onReaction={conv.onReaction}
            onPreviewAttachment={conv.onPreviewAttachment}
            onRetryWake={conv.onRetryWake}
          />
        );
      })}
      {unsent.map((entry) => (
        <ThreadMessageRow
          key={stableItemKey(entry.id)}
          variant={conv.variant}
          msg={toPendingMessage(entry)}
          apiBase={conv.apiBase}
          theme={conv.theme}
          pending={entry.status !== "failed"}
          onPreviewAttachment={conv.onPreviewAttachment}
          onRetrySend={
            entry.status === "failed" && conv.onRetrySend
              ? () => conv.onRetrySend?.(entry.id)
              : undefined
          }
        />
      ))}
      {isPopover && conv.onPickOption && (
        <ThreadQuickPicks
          options={props.activeOptions}
          className="pop-picks"
          onPick={conv.onPickOption}
        />
      )}
      <ThreadStatusFooter
        variant={conv.variant}
        threadId={conv.threadId}
        targetId={conv.targetId}
        lastMessageId={lastPending?.id ?? displayed.at(-1)?.id}
        lastAuthor={unsent.length > 0 ? "reviewer" : displayed.at(-1)?.author}
        undelivered={resolveUndeliveredMessage(conv, displayed, unsent)}
        runError={conv.runError}
        deliveryStage={deliveryStage}
        stalledSinceMs={conv.stalledSinceMs}
        onRetryWake={conv.onRetryWake}
        onPingRun={conv.onPingRun}
      />
    </>
  );
}

function PopoverThreadScrollContainer(props: {
  readonly conv: ThreadConversationProps;
  readonly displayed: readonly ThreadStoreMessage[];
  readonly history: ThreadHistoryView;
  readonly visibleStatusText: string | undefined;
  readonly body: ReactElement;
}): ReactElement {
  const { conv, displayed, history, visibleStatusText, body } = props;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const highlightQuery = conv.highlightQuery?.trim() ?? "";
  const unsent = conv.unsentReplies ?? [];
  const motionMessages =
    unsent.length > 0
      ? [
          ...displayed,
          ...unsent.map((entry) => ({
            id: entry.id,
            author: "reviewer" as const,
          })),
        ]
      : displayed;
  const threadMotion = useThreadLiveMotion({
    scrollRef,
    threadKey: conv.threadId,
    messages: motionMessages,
    pendingCount: unsent.length,
    statusText: visibleStatusText,
    scrollToBottomOnOpen: highlightQuery.length === 0,
    hasOlder: history.hasOlder,
    loadingOlder: history.loadingOlder,
    loadFailed: history.loadFailed,
    onLoadOlder: history.loadOlder,
  });
  useThreadSearchHighlight(scrollRef, highlightQuery, displayed.length);
  return (
    <>
      <div ref={scrollRef} className="thread ov-scroll">
        <div className="thread-track">{body}</div>
      </div>
      <ThreadNewReplyPill
        visible={threadMotion.hasNewBelow}
        onClick={threadMotion.jumpToLatest}
      />
    </>
  );
}

function WorkbenchArticleShell(props: {
  readonly conv: ThreadConversationProps;
  readonly activeOptions: readonly ThreadOption[];
  readonly rows: ReactElement;
}): ReactElement {
  const { conv } = props;
  const lead = conv.workbenchLead;
  return (
    <article className="">
      {lead?.isAsk && <h2 className="cw-h ov-fg">{lead.title}</h2>}
      {lead?.anchorQuote && (
        <blockquote className="cw-quote ov-fg-2">{lead.anchorQuote}</blockquote>
      )}
      {lead?.opening && (
        <ThreadMessageRow
          key={stableItemKey(lead.opening.id)}
          variant="workbench"
          threadId={conv.threadId}
          msg={lead.opening}
          opening
          apiBase={conv.apiBase}
          theme={conv.theme}
          onReaction={conv.onReaction}
          onPreviewAttachment={conv.onPreviewAttachment}
        />
      )}
      {conv.onPickOption && (
        <ThreadQuickPicks
          options={props.activeOptions}
          className="cw-picks"
          onPick={conv.onPickOption}
        />
      )}
      <div className="cw-thread ov-col ov-gap-4">{props.rows}</div>
      {lead?.afterConversation}
    </article>
  );
}

/** Single-owner conversation renderer for both anchored Popovers and Workbench Detail Pane. */
export function ThreadConversation(
  props: ThreadConversationProps,
): ReactElement {
  const historyInput = props.externalHistory
    ? {
        apiBase: props.apiBase,
        targetId: props.targetId,
        threadId: "",
        baseMessages: [],
        hasOlderFromServer: false,
      }
    : {
        apiBase: props.apiBase,
        targetId: props.targetId,
        threadId: props.threadId,
        baseMessages: props.messages,
        hasOlderFromServer: Boolean(props.hasOlderMessages),
      };
  const ownedHistory = useThreadHistoryState(historyInput);
  const history = props.externalHistory ?? ownedHistory;
  const displayed = history.messages;
  const unsent = props.unsentReplies ?? [];
  const lastPending = unsent.findLast((e) => e.status === "sending");
  const visibleStatusText = resolveVisibleStatusText(
    displayed,
    props.statusText,
  );
  const deliveryStage = resolveThreadDeliveryStage({
    threadId: props.threadId,
    messages: displayed,
    hasPendingReply: Boolean(lastPending),
    pendingCreatedAt: lastPending?.createdAt,
    acknowledgedMessageId: props.acknowledgedMessageId,
    statusText: props.statusText,
    runError: props.runError,
    runs: props.runs,
    fallbackSteps: props.fallbackSteps,
  });
  const activeOptions = resolveActiveThreadOptions({
    resolved: props.resolved,
    options: props.options,
    messages: props.messages,
    hasOlderMessages: props.hasOlderMessages,
    hasPendingReply: unsent.some((entry) => entry.status !== "failed"),
  });
  const rows = (
    <ConversationRows
      conv={props}
      displayed={displayed}
      loadingOlder={history.loadingOlder}
      visibleStatusText={visibleStatusText}
      deliveryStage={deliveryStage}
      activeOptions={activeOptions}
    />
  );

  if (props.variant === "popover") {
    return (
      <PopoverThreadScrollContainer
        conv={props}
        displayed={displayed}
        history={history}
        visibleStatusText={visibleStatusText}
        body={rows}
      />
    );
  }
  return (
    <WorkbenchArticleShell
      conv={props}
      activeOptions={activeOptions}
      rows={rows}
    />
  );
}
