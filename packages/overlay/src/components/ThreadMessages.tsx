import { type ReactElement, useRef } from "react";
import { Check, Sparkles, ArrowDown } from "lucide-react";
import type {
  Attachment,
  DeliveryReceipt,
  SourceRef,
  StepRef,
  ThreadMessage,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  isSafeLinkHref,
  renderBlockMarkdown,
  renderInlineMarkdown,
} from "../lib/markdown.tsx";
import { stableItemKey } from "../store/overlayStore.ts";
import {
  formatFullTimestamp,
  formatMessageTimestamp,
} from "../workbench/workbenchModel.ts";
import { AttachmentStrip, MessageRichFrames } from "./AttachmentStrip.tsx";
import { MessageReactions } from "./MessageReactions.tsx";
import { type RetryWake, WakeDeliveryBanner } from "./OverlayControls.tsx";
import { useThreadLiveMotion } from "../hooks/threadMotion.ts";
import { useThreadSearchHighlight } from "../hooks/usePinLifecycle.ts";
import { hasSubstantiveContent } from "../state/notifications.ts";
import {
  isWakeDeliveryFailed,
  resolveVisibleStatusText,
} from "../store/optimisticFeedback.ts";

export { WakeDeliveryBanner } from "./OverlayControls.tsx";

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

const STEP_META: Readonly<
  Record<StepRef["status"], { dotClass: string; label: string }>
> = {
  done: { dotClass: "status-dot is-ok", label: "Done" },
  running: {
    dotClass: "status-dot is-accent is-pulse",
    label: "Running",
  },
  error: { dotClass: "status-dot is-red", label: "Error" },
  pending: { dotClass: "status-dot", label: "Pending" },
};

function firstStringField(obj: object, keys: readonly string[]): string {
  for (const key of keys) {
    const val: unknown = Reflect.get(obj, key);
    if (typeof val === "string" && val.trim().length > 0) return val.trim();
  }
  return "";
}

function resolveStepMeta(status: string): { dotClass: string; label: string } {
  if (status === "active") return STEP_META.running;
  if (status === "done" || status === "running" || status === "error") {
    return STEP_META[status];
  }
  return STEP_META.pending;
}

function renderSourceChip(src: SourceRef, idx: number): ReactElement | null {
  const label = firstStringField(src, ["label", "title", "path", "url"]);
  if (!label) return null;
  const hint = firstStringField(src, ["path", "excerpt"]);
  const tooltip = hint && hint !== label ? hint : undefined;
  const href = firstStringField(src, ["url"]);
  if (href && isSafeLinkHref(href)) {
    return (
      <a
        key={`${idx}:${label}`}
        className="source-chip ov-fg-2"
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        title={tooltip}
      >
        {label}
      </a>
    );
  }
  return (
    <span
      key={`${idx}:${label}`}
      className="source-chip ov-fg-2"
      title={tooltip}
    >
      {label}
    </span>
  );
}

function renderStepRow(step: StepRef, idx: number): ReactElement | null {
  const text = firstStringField(step, ["title", "label", "detail"]);
  if (!text) return null;
  const meta = resolveStepMeta(firstStringField(step, ["status"]));
  const detail = firstStringField(step, ["detail"]);
  const fullText = detail && detail !== text ? `${text} — ${detail}` : text;
  return (
    <div key={`${idx}:${text}`} className="step-item ov-gap-6">
      <span className={meta.dotClass} aria-hidden="true" />
      <span className="step-label ov-fixed ov-fg">{meta.label}</span>
      <span className="ov-fg-2">{renderInlineMarkdown(fullText)}</span>
    </div>
  );
}

function MessageTimestamp(props: {
  readonly createdAt: string;
}): ReactElement | null {
  const label = formatMessageTimestamp(props.createdAt);
  if (!label) return null;
  return (
    <time
      className="msg-time ov-fg-3 ov-num"
      dateTime={props.createdAt}
      title={formatFullTimestamp(props.createdAt) || undefined}
    >
      {label}
    </time>
  );
}

export function MessageAckBadge(props: {
  readonly label?: string;
}): ReactElement {
  return (
    <output className="msg-ack ov-inline ov-fg-3 ov-gap-4">
      <Check size={12} aria-hidden="true" />
      <span>{props.label ?? "Acknowledged"}</span>
    </output>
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

function MessageSourcesAndSteps(props: {
  readonly sources?: readonly SourceRef[];
  readonly steps?: readonly StepRef[];
}): ReactElement | null {
  const sourceChips = (props.sources ?? [])
    .map((src, idx) => renderSourceChip(src, idx))
    .filter((el): el is ReactElement => el !== null);
  const stepRows = (props.steps ?? [])
    .map((step, idx) => renderStepRow(step, idx))
    .filter((el): el is ReactElement => el !== null);
  if (sourceChips.length === 0 && stepRows.length === 0) return null;
  return (
    <>
      {sourceChips.length > 0 && (
        <div className="reply-sources ov-gap-6">{sourceChips}</div>
      )}
      {stepRows.length > 0 && (
        <div className="steps-list ov-fg-2 ov-gap-4">{stepRows}</div>
      )}
    </>
  );
}

function MessageMeta(props: {
  readonly msg: ThreadMessageModel;
  readonly acknowledged: boolean;
}): ReactElement | null {
  const { author, createdAt } = props.msg;
  const showTime =
    author === "reviewer" && formatMessageTimestamp(createdAt).length > 0;
  if (!showTime && !props.acknowledged) return null;
  return (
    <div className="msg-foot ov-row ov-fg-3 ov-gap-8">
      {showTime && <MessageTimestamp createdAt={createdAt} />}
      {props.acknowledged && <MessageAckBadge />}
    </div>
  );
}

function PopoverMessageFooter(props: {
  readonly threadId: string;
  readonly msg: ThreadMessageModel;
  readonly acknowledged: boolean;
  readonly showDeliveryWarning: boolean;
  readonly onRetryWake?: RetryWake;
}): ReactElement {
  const { id, delivery } = props.msg;
  return (
    <>
      <MessageMeta msg={props.msg} acknowledged={props.acknowledged} />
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
  readonly msg: ThreadMessageModel;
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

export function ThreadMessageRow(props: {
  readonly variant: "popover" | "workbench";
  readonly threadId?: string;
  readonly msg: ThreadMessageModel;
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
      <MessageRowHeader
        variant={variant}
        msg={msg}
        onReaction={props.onReaction}
      />
      <MessageRowBody
        variant={variant}
        threadId={props.threadId}
        msg={msg}
        apiBase={props.apiBase}
        theme={props.theme}
        onPreviewAttachment={props.onPreviewAttachment}
      />
      {variant === "popover" && props.threadId && (
        <PopoverMessageFooter
          threadId={props.threadId}
          msg={msg}
          acknowledged={Boolean(props.acknowledged)}
          showDeliveryWarning={Boolean(props.showDeliveryWarning)}
          onRetryWake={props.onRetryWake}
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
  options?: readonly ThreadOption[];
  acknowledgedMessageId?: string;
  statusText?: string;
  runError?: string;
  highlightQuery?: string;
  apiBase: string;
  theme?: "light" | "dark";
  onPickOption?: (option: ThreadOption) => void;
  onReaction?: (messageId: string, emoji: string) => void;
  onPreviewAttachment: (att: Attachment) => void;
  onRetryWake?: RetryWake;
}

export function ThreadRunErrorRow(props: {
  readonly message: string;
}): ReactElement {
  return (
    <div className="inline-error ov-split ov-fg ov-gap-8" role="alert">
      <span>{props.message}</span>
    </div>
  );
}

export function ThreadWorkingRow(props: {
  readonly statusText: string;
  readonly rowClassName?: string;
  readonly whoClassName?: string;
  readonly iconClassName?: string;
}): ReactElement {
  return (
    <div
      className={props.rowClassName ?? "msg ov-msg agent"}
      data-working-row="true"
    >
      <div className={props.whoClassName ?? "who ov-who"}>
        <Sparkles
          size={13}
          className={props.iconClassName}
          aria-hidden="true"
        />
        <b>Agent</b>
      </div>
      <div className="working">{props.statusText}</div>
    </div>
  );
}

export function ThreadNewReplyPill(props: {
  readonly visible: boolean;
  readonly sticky?: boolean;
  readonly onClick: () => void;
}): ReactElement {
  return (
    <div
      className={
        props.sticky ? "thread-jump-wrap is-sticky" : "thread-jump-wrap"
      }
      data-visible={props.visible ? "true" : undefined}
      aria-hidden={!props.visible}
    >
      <button
        type="button"
        className="thread-jump-pill ov-inline ov-fg ov-gap-5"
        tabIndex={props.visible ? 0 : -1}
        onClick={props.onClick}
      >
        <ArrowDown size={12} aria-hidden="true" />
        <span>New reply</span>
      </button>
    </div>
  );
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

export function ThreadMessages(props: ThreadMessagesProps): ReactElement {
  const lastIndex = props.messages.length - 1;
  const visibleStatusText = resolveVisibleStatusText(
    props.messages,
    props.statusText,
  );
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const highlightQuery = props.highlightQuery?.trim() ?? "";
  const threadMotion = useThreadLiveMotion({
    scrollRef,
    threadKey: props.threadId,
    messages: props.messages,
    pendingCount: 0,
    statusText: visibleStatusText,
    scrollToBottomOnOpen: highlightQuery.length === 0,
  });
  useThreadSearchHighlight(scrollRef, highlightQuery, props.messages.length);

  return (
    <div ref={scrollRef} className="thread ov-col ov-scroll">
      {props.messages.map((msg, idx) => {
        const msgKey = stableItemKey(msg.id);
        if (isPureAckMessage(msg)) return <MessageAckBadge key={msgKey} />;
        const isLastReviewer = idx === lastIndex && msg.author === "reviewer";
        const acknowledged =
          isLastReviewer &&
          props.acknowledgedMessageId === msg.id &&
          !visibleStatusText;
        return (
          <ThreadMessageRow
            key={msgKey}
            variant="popover"
            threadId={props.threadId}
            msg={msg}
            acknowledged={acknowledged}
            showDeliveryWarning={
              isLastReviewer &&
              !acknowledged &&
              (isWakeDeliveryFailed(msg) || !visibleStatusText)
            }
            apiBase={props.apiBase}
            theme={props.theme ?? "light"}
            onReaction={props.onReaction}
            onPreviewAttachment={props.onPreviewAttachment}
            onRetryWake={props.onRetryWake}
          />
        );
      })}
      <ThreadOptionsBlock
        messages={props.messages}
        options={props.options}
        onPickOption={props.onPickOption}
      />
      {props.runError && <ThreadRunErrorRow message={props.runError} />}
      {visibleStatusText && <ThreadWorkingRow statusText={visibleStatusText} />}
      <ThreadNewReplyPill
        visible={threadMotion.hasNewBelow}
        sticky
        onClick={threadMotion.jumpToLatest}
      />
    </div>
  );
}
