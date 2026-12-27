import { type ReactElement, useRef, useState } from "react";
import { Check, Sparkles } from "lucide-react";
import type {
  Attachment,
  DeliveryReceipt,
  FeedbackState,
  SourceRef,
  StepRef,
  ThreadMessage,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import { renderBlockMarkdown } from "../lib/markdown.tsx";
import { stableItemKey } from "../store/overlayStore.ts";
import {
  formatFullTimestamp,
  formatMessageTimestamp,
} from "../workbench/workbenchModel.ts";
import {
  AttachmentStrip,
  MessageRichFrames,
  MessageSourcesAndSteps,
} from "./AttachmentStrip.tsx";
import { MessageReactions } from "./MessageReactions.tsx";
import { type RetryWake, WakeDeliveryBanner } from "./OverlayControls.tsx";
import { useThreadHistory } from "../hooks/useThreadHistory.ts";
import { useThreadLiveMotion } from "../hooks/threadMotion.ts";
import {
  isReplyMessageReady,
  useReplyFrameReadinessVersion,
} from "../hooks/useLivePagePreview.ts";
import { useThreadSearchHighlight } from "../hooks/usePinLifecycle.ts";
import { hasSubstantiveContent } from "../state/notifications.ts";
import {
  isWakeDeliveryFailed,
  resolveThreadDeliveryStage,
  resolveVisibleStatusText,
  type ThreadDeliveryStage,
} from "../store/optimisticFeedback.ts";
import {
  MessageAckBadge,
  MessageDeliveryStage,
  StageStepsDrawer,
  ThreadHistoryLoader,
  ThreadNewReplyPill,
  ThreadRunErrorRow,
  ThreadWorkingRow,
} from "./ThreadStatusViews.tsx";

export { WakeDeliveryBanner } from "./OverlayControls.tsx";
export {
  MessageAckBadge,
  MessageDeliveryStage,
  ThreadNewReplyPill,
  ThreadRunErrorRow,
  ThreadWorkingRow,
} from "./ThreadStatusViews.tsx";

interface ThreadMessageModel {
  readonly id?: string;
  readonly author: "reviewer" | "agent";
  readonly markdown: string;
  readonly html?: string;
  readonly tsx?: string;
  readonly reactions?: readonly string[];
  readonly attachments: readonly Attachment[];
  readonly sources?: readonly SourceRef[];
  readonly steps?: readonly StepRef[];
  readonly delivery?: DeliveryReceipt;
  readonly createdAt: string;
}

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
  const out: Array<{ readonly text: string; readonly key: string }> = [];
  let offset = 0;
  for (const text of paragraphs) {
    out.push({ text, key: `p:${offset}:${text.slice(0, 16)}` });
    offset += text.length + 2;
  }
  return out;
}

function EditorialProse(props: { readonly text: string }): ReactElement | null {
  const normalized = props.text.replaceAll("\r\n", "\n").trim();
  if (!normalized) return null;
  if (normalized.includes("```")) {
    return (
      <div className="cw-prose ov-fg">{renderBlockMarkdown(normalized)}</div>
    );
  }
  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paragraphs.length <= 1) {
    return (
      <div className="cw-prose ov-fg">{renderBlockMarkdown(normalized)}</div>
    );
  }
  return (
    <>
      {keyParagraphs(paragraphs).map(({ text, key }) => (
        <div key={key} className="cw-prose ov-fg">
          {renderBlockMarkdown(text)}
        </div>
      ))}
    </>
  );
}

function MessageRowHeader(props: {
  readonly variant: "popover" | "workbench";
  readonly msg: ThreadMessageModel;
  readonly onReaction?: (messageId: string, emoji: string) => void;
}): ReactElement {
  const { msg } = props;
  const isAgent = msg.author === "agent";
  const reactions =
    isAgent && msg.id && props.onReaction ? (
      <MessageReactions
        message={{ id: msg.id, reactions: msg.reactions }}
        onReaction={props.onReaction}
      />
    ) : null;
  if (props.variant === "workbench") {
    return (
      <div className="cw-msg-who ov-who">
        {isAgent && (
          <Sparkles size={13} className="cw-agent-ic" aria-hidden="true" />
        )}
        <b>{isAgent ? "Agent" : "You"}</b>
        <MessageTimestamp createdAt={msg.createdAt} />
        {reactions}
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
      {reactions}
    </div>
  );
}

function MessageFootTrailing(props: {
  readonly acknowledged: boolean;
  readonly deliveryStage?: ThreadDeliveryStage;
  readonly stepsOpen: boolean;
  readonly onToggleSteps?: () => void;
  readonly onPingAgain?: () => Promise<unknown>;
}): ReactElement | null {
  if (props.deliveryStage) {
    return (
      <MessageDeliveryStage
        stage={props.deliveryStage}
        onPingAgain={props.onPingAgain}
        expanded={props.stepsOpen}
        onToggleExpanded={props.onToggleSteps}
      />
    );
  }
  return props.acknowledged ? <MessageAckBadge /> : null;
}

function MessageMeta(props: {
  readonly msg: ThreadMessageModel;
  readonly acknowledged: boolean;
  readonly deliveryStage?: ThreadDeliveryStage;
  readonly onPingAgain?: () => Promise<unknown>;
}): ReactElement | null {
  const [openForId, setOpenForId] = useState<string | null>(null);
  const { id, author, createdAt } = props.msg;
  const { deliveryStage } = props;
  const showTime =
    author === "reviewer" && formatMessageTimestamp(createdAt).length > 0;
  if (!showTime && !props.acknowledged && !deliveryStage) return null;
  const steps = deliveryStage?.steps;
  const msgKey = id ?? createdAt;
  const stepsOpen = openForId === msgKey;
  const onToggleSteps = steps?.length
    ? () => setOpenForId((prev) => (prev === msgKey ? null : msgKey))
    : undefined;
  return (
    <>
      <div className="msg-foot ov-row ov-fg-3 ov-gap-8">
        {showTime && <MessageTimestamp createdAt={createdAt} />}
        <MessageFootTrailing
          acknowledged={props.acknowledged}
          deliveryStage={deliveryStage}
          stepsOpen={stepsOpen}
          onToggleSteps={onToggleSteps}
          onPingAgain={props.onPingAgain}
        />
      </div>
      <StageStepsDrawer open={stepsOpen} steps={steps} />
    </>
  );
}

function PopoverMessageFooter(props: {
  readonly threadId: string;
  readonly msg: ThreadMessageModel;
  readonly acknowledged: boolean;
  readonly deliveryStage?: ThreadDeliveryStage;
  readonly showDeliveryWarning: boolean;
  readonly onRetryWake?: RetryWake;
  readonly onPingRun?: (runId: string) => Promise<void> | void;
}): ReactElement {
  const { id, delivery } = props.msg;
  const { onRetryWake, onPingRun } = props;
  const onPingAgain = onPingRun
    ? () => Promise.resolve(onPingRun(`thread:${props.threadId}`))
    : undefined;
  return (
    <>
      <MessageMeta
        msg={props.msg}
        acknowledged={props.acknowledged}
        deliveryStage={props.deliveryStage}
        onPingAgain={onPingAgain}
      />
      {props.showDeliveryWarning && delivery && id && (
        <WakeDeliveryBanner
          receipt={delivery}
          retryTarget={{
            targetKind: "thread",
            targetId: props.threadId,
            messageId: id,
          }}
          onRetryWake={onRetryWake}
        />
      )}
    </>
  );
}

function MessageRowBody(props: {
  readonly variant: "popover" | "workbench";
  readonly threadId?: string;
  readonly msg: ThreadMessageModel;
  readonly apiBase: string;
  readonly theme: "light" | "dark";
  readonly pendingFrame?: boolean;
  readonly onPreviewAttachment: (att: Attachment) => void;
}): ReactElement {
  const { msg, pendingFrame } = props;
  const isWorkbench = props.variant === "workbench";
  const inner = (
    <>
      {!pendingFrame &&
        (isWorkbench ? (
          <EditorialProse text={msg.markdown} />
        ) : (
          msg.markdown.trim().length > 0 && (
            <div className="body">{renderBlockMarkdown(msg.markdown)}</div>
          )
        ))}
      <MessageRichFrames
        apiBase={props.apiBase}
        threadId={props.threadId}
        messageId={msg.id}
        html={msg.html}
        tsx={msg.tsx}
        theme={props.theme}
        hidden={pendingFrame}
      />
      {!pendingFrame && (
        <AttachmentStrip
          attachments={msg.attachments}
          apiBase={props.apiBase}
          className={
            isWorkbench ? "atts ov-row ov-gap-8 cw-msg-atts" : undefined
          }
          itemClassName={isWorkbench ? "att ov-fixed att-open" : undefined}
          fileIconSize={isWorkbench ? 12 : undefined}
          onPreviewAttachment={props.onPreviewAttachment}
        />
      )}
      {!pendingFrame && (
        <MessageSourcesAndSteps sources={msg.sources} steps={msg.steps} />
      )}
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

function PendingTurnHeader(props: {
  readonly statusText: string;
}): ReactElement {
  return (
    <>
      <div className="who ov-who">
        <Sparkles size={13} aria-hidden="true" />
        <b>Agent</b>
      </div>
      <div className="working">{props.statusText}</div>
    </>
  );
}

function resolveTurnState(
  turnKey: string | undefined,
  pendingFrame: boolean | undefined,
): string | undefined {
  if (!turnKey) return undefined;
  return pendingFrame ? "loading" : "reply";
}

export function ThreadMessageRow(props: {
  readonly variant: "popover" | "workbench";
  readonly threadId?: string;
  readonly msg: ThreadMessageModel;
  readonly apiBase: string;
  readonly theme: "light" | "dark";
  readonly turnKey?: string;
  readonly pendingFrame?: boolean;
  readonly pendingStatusText?: string;
  readonly opening?: boolean;
  readonly pending?: boolean;
  readonly acknowledged?: boolean;
  readonly deliveryStage?: ThreadDeliveryStage;
  readonly showDeliveryWarning?: boolean;
  readonly onReaction?: (messageId: string, emoji: string) => void;
  readonly onPreviewAttachment: (att: Attachment) => void;
  readonly onRetryWake?: RetryWake;
  readonly onPingRun?: (runId: string) => Promise<void> | void;
  readonly onRetrySend?: () => void;
}): ReactElement {
  const { msg, variant, pendingFrame } = props;
  return (
    <div
      className={resolveMessageRowClass(variant, msg.author, props.opening)}
      data-msg-id={msg.id ? stableItemKey(msg.id) : undefined}
      data-turn-key={props.turnKey}
      data-turn-state={resolveTurnState(props.turnKey, pendingFrame)}
      data-working-row={pendingFrame ? "true" : undefined}
      data-pending={props.pending ? "" : undefined}
    >
      {pendingFrame ? (
        <PendingTurnHeader statusText={props.pendingStatusText ?? "Working…"} />
      ) : (
        <MessageRowHeader
          variant={variant}
          msg={msg}
          onReaction={props.onReaction}
        />
      )}
      <MessageRowBody
        variant={variant}
        threadId={props.threadId}
        msg={msg}
        apiBase={props.apiBase}
        theme={props.theme}
        pendingFrame={pendingFrame}
        onPreviewAttachment={props.onPreviewAttachment}
      />
      {!pendingFrame && variant === "popover" && props.threadId && (
        <PopoverMessageFooter
          threadId={props.threadId}
          msg={msg}
          acknowledged={Boolean(props.acknowledged)}
          deliveryStage={props.deliveryStage}
          showDeliveryWarning={Boolean(props.showDeliveryWarning)}
          onRetryWake={props.onRetryWake}
          onPingRun={props.onPingRun}
        />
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
    </div>
  );
}

export { isWakeDeliveryFailed, resolveVisibleStatusText };

interface ThreadMessagesProps {
  threadId: string;
  messages: ThreadMessage[];
  hasOlderMessages?: boolean;
  options?: readonly ThreadOption[];
  acknowledgedMessageId?: string;
  statusText?: string;
  runs?: FeedbackState["runs"];
  runError?: string;
  highlightQuery?: string;
  apiBase: string;
  theme?: "light" | "dark";
  onPickOption?: (option: ThreadOption) => void;
  onReaction?: (messageId: string, emoji: string) => void;
  onPreviewAttachment: (att: Attachment) => void;
  onRetryWake?: RetryWake;
  onPingRun?: (runId: string) => Promise<void> | void;
}

export function ThreadQuickPicks(props: {
  readonly options: readonly ThreadOption[];
  readonly answeredOptionId: string | null;
  readonly className: "pop-picks" | "cw-picks";
  readonly onPick: (option: ThreadOption) => void;
}): ReactElement | null {
  if (props.options.length === 0) return null;
  return (
    <div
      className={`${props.className} ov-col ov-gap-6`}
      role="radiogroup"
      aria-label="Options"
      data-answered={props.answeredOptionId ? "" : undefined}
    >
      {props.options.map((opt, idx) => {
        const checked = props.answeredOptionId === opt.id;
        const desc = opt.description?.trim();
        return (
          <button
            key={opt.id}
            type="button"
            aria-pressed={checked}
            data-checked={checked ? "" : undefined}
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

export function hasFollowUpAfterAnswer(
  messages: readonly { readonly selectedOptionId?: string }[],
): boolean {
  const idx = messages.findLastIndex((msg) => Boolean(msg.selectedOptionId));
  return idx >= 0 && idx < messages.length - 1;
}

export function isPureAckMessage(
  msg: Pick<
    ThreadMessageModel,
    "author" | "markdown" | "html" | "tsx" | "attachments" | "sources" | "steps"
  >,
): boolean {
  return msg.author === "agent" && !hasSubstantiveContent(msg);
}

function ThreadOptionsBlock(props: {
  readonly messages: readonly ThreadMessage[];
  readonly options?: readonly ThreadOption[];
  readonly onPickOption?: (option: ThreadOption) => void;
}): ReactElement | null {
  const { messages, options, onPickOption } = props;
  if (!options?.length || !onPickOption || hasFollowUpAfterAnswer(messages)) {
    return null;
  }
  const answeredOptionId =
    messages.findLast((msg) => msg.selectedOptionId)?.selectedOptionId ?? null;
  return (
    <ThreadQuickPicks
      options={options}
      answeredOptionId={answeredOptionId}
      className="pop-picks"
      onPick={onPickOption}
    />
  );
}

function agentTurnKeyAfter(
  prevMsg: { readonly id: string } | undefined,
): string {
  return `turn:${prevMsg ? stableItemKey(prevMsg.id) : "start"}`;
}

function resolveReviewerDeliveryFlags(opts: {
  readonly msg: ThreadMessage;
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

function renderPopoverMessageItem(opts: {
  readonly props: ThreadMessagesProps;
  readonly msg: ThreadMessage;
  readonly idx: number;
  readonly visibleStatusText: string | undefined;
  readonly deliveryStage: ThreadDeliveryStage | null;
}): ReactElement {
  const { props, msg, idx, visibleStatusText, deliveryStage } = opts;
  const msgKey = stableItemKey(msg.id);
  if (isPureAckMessage(msg)) return <MessageAckBadge key={msgKey} />;
  const isAgent = msg.author === "agent";
  const isLast = idx === props.messages.length - 1;
  const turnKey = isAgent
    ? agentTurnKeyAfter(props.messages[idx - 1])
    : undefined;
  const pendingFrame = isAgent && !isReplyMessageReady(props.threadId, msg);
  const delivery = resolveReviewerDeliveryFlags({
    msg,
    isLast,
    acknowledgedMessageId: props.acknowledgedMessageId,
    visibleStatusText,
  });
  const inlineStage =
    isLast && msg.author === "reviewer" && deliveryStage
      ? deliveryStage
      : undefined;
  return (
    <ThreadMessageRow
      key={turnKey ?? msgKey}
      turnKey={turnKey}
      pendingFrame={pendingFrame}
      pendingStatusText={visibleStatusText || "Working…"}
      variant="popover"
      threadId={props.threadId}
      msg={msg}
      acknowledged={delivery.acknowledged}
      deliveryStage={inlineStage}
      showDeliveryWarning={delivery.showDeliveryWarning}
      apiBase={props.apiBase}
      theme={props.theme ?? "light"}
      onReaction={props.onReaction}
      onPreviewAttachment={props.onPreviewAttachment}
      onRetryWake={props.onRetryWake}
      onPingRun={props.onPingRun}
    />
  );
}

function shouldShowSeparateWorkingRow(
  threadId: string,
  lastMsg: ThreadMessage | undefined,
  stage: ThreadDeliveryStage | null,
): stage is ThreadDeliveryStage {
  if (stage?.phase !== "working" || lastMsg?.author === "reviewer") {
    return false;
  }
  return !(
    lastMsg?.author === "agent" && !isReplyMessageReady(threadId, lastMsg)
  );
}

export function ThreadMessages(props: ThreadMessagesProps): ReactElement {
  const readyVersion = useReplyFrameReadinessVersion();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const history = useThreadHistory({
    scrollRef,
    apiBase: props.apiBase,
    threadId: props.threadId,
    baseMessages: props.messages,
    hasOlderFromServer: Boolean(props.hasOlderMessages),
  });
  const displayed = history.messages;
  const visibleStatusText = resolveVisibleStatusText(
    displayed,
    props.statusText,
  );
  const deliveryStage = resolveThreadDeliveryStage({
    threadId: props.threadId,
    messages: displayed,
    acknowledgedMessageId: props.acknowledgedMessageId,
    statusText: props.statusText,
    runError: props.runError,
    runs: props.runs,
  });
  const highlightQuery = props.highlightQuery?.trim() ?? "";
  const threadMotion = useThreadLiveMotion({
    scrollRef,
    trackRef,
    threadKey: props.threadId,
    messages: displayed,
    pendingCount: 0,
    statusText: visibleStatusText,
    readyVersion,
    scrollToBottomOnOpen: highlightQuery.length === 0,
  });
  useThreadSearchHighlight(scrollRef, highlightQuery, displayed.length);

  const lastMsg = displayed.at(-1);
  const workingTurnKey = agentTurnKeyAfter(lastMsg);
  const separateWorking = shouldShowSeparateWorkingRow(
    props.threadId,
    lastMsg,
    deliveryStage,
  );
  const itemProps = { ...props, messages: [...displayed] };

  return (
    <div ref={scrollRef} className="thread ov-scroll">
      <div ref={trackRef} className="thread-track">
        <ThreadHistoryLoader loading={history.loadingOlder} />
        {displayed.map((msg, idx) =>
          renderPopoverMessageItem({
            props: itemProps,
            msg,
            idx,
            visibleStatusText,
            deliveryStage,
          }),
        )}
        <ThreadOptionsBlock
          messages={props.messages}
          options={props.options}
          onPickOption={props.onPickOption}
        />
        {props.runError && <ThreadRunErrorRow message={props.runError} />}
        {separateWorking && (
          <ThreadWorkingRow
            key={workingTurnKey}
            turnKey={workingTurnKey}
            statusText={deliveryStage.label}
            sinceMs={deliveryStage.sinceMs}
          />
        )}
      </div>
      <ThreadNewReplyPill
        visible={threadMotion.hasNewBelow}
        sticky
        onClick={threadMotion.jumpToLatest}
      />
    </div>
  );
}
