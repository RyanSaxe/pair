import { Acknowledgment, MessageReactions } from "./MessageReactions.tsx";
/**
 * Scrollable conversation log for Ask thread popovers and Command Sheet
 * accordions, rendering markdown, strictly sanitized rich HTML (tables,
 * details, code blocks), attachments, sources, status-dot steps, delivery
 * warnings, and live working status.
 */
import type { ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import { ArrowDown, Check, Sparkles } from "lucide-react";
import type {
  Attachment,
  DeliveryReceipt,
  SourceRef,
  StepRef,
  ThreadMessage,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import { stableItemKey } from "../actions.ts";
import { copyTextSafely } from "../clipboard.ts";
import { useThreadLiveMotion } from "../hooks/useThreadMotion.ts";
import {
  formatFullTimestamp,
  formatMessageTimestamp,
} from "../hooks/workbenchTypes.ts";
import {
  isSafeLinkHref,
  renderBlockMarkdown,
  renderInlineMarkdown,
} from "../markdown.tsx";
import { applyDomSearchHighlights } from "../searchDomHighlight.ts";
import { hasSubstantiveContent } from "../state/notifications.ts";
import { type WakeRetryRequest } from "../transport.ts";
import { AttachmentStrip } from "./AttachmentStrip.tsx";
import { ReplyFrame } from "./ReplyFrame.tsx";

export interface ThreadMessagesProps {
  threadId: string;
  messages: ThreadMessage[];
  options?: readonly ThreadOption[];
  acknowledgedMessageId?: string;
  statusText?: string;
  highlightQuery?: string;
  apiBase: string;
  theme?: "light" | "dark";
  onPickOption?: (option: ThreadOption) => void;
  onReaction?: (messageId: string, emoji: string) => void;
  onPreviewAttachment: (att: Attachment) => void;
  onRetryWake?: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}

const STEP_META: Readonly<
  Record<StepRef["status"], { dotClass: string; label: string }>
> = {
  done: { dotClass: "status-dot is-ok", label: "Done" },
  running: { dotClass: "status-dot is-accent is-pulse", label: "Running" },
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
        className="source-chip"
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
    <span key={`${idx}:${label}`} className="source-chip" title={tooltip}>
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
    <div key={`${idx}:${text}`} className="step-item">
      <span className={meta.dotClass} aria-hidden="true" />
      <span className="step-label">{meta.label}</span>
      <span className="step-text">{renderInlineMarkdown(fullText)}</span>
    </div>
  );
}

function InlineCopyPromptButton(props: { prompt: string }): ReactElement {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );
  return (
    <button
      type="button"
      className="inline-warn-btn"
      data-copied={copied ? "true" : undefined}
      onClick={() => {
        void copyTextSafely(props.prompt).then((ok) => {
          if (!ok) return;
          setCopied(true);
          if (copyTimerRef.current !== null) {
            window.clearTimeout(copyTimerRef.current);
          }
          copyTimerRef.current = window.setTimeout(() => {
            copyTimerRef.current = null;
            setCopied(false);
          }, 1500);
        });
      }}
    >
      {copied && <Check size={11} aria-hidden="true" />}
      <span>{copied ? "Copied" : "Copy prompt"}</span>
    </button>
  );
}

export function MessageDeliveryFooter(props: {
  threadId: string;
  messageId: string;
  receipt: DeliveryReceipt;
  onRetryWake?: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement | null {
  const { receipt } = props;
  const [retrying, setRetrying] = useState(false);

  if (receipt.state !== "wake_failed" && receipt.state !== "wake_unavailable") {
    return null;
  }
  const label =
    receipt.state === "wake_unavailable"
      ? "Saved · Agent not connected"
      : "Saved · Couldn't reach agent";

  return (
    <div className="msg-delivery-warn">
      <span className="status-dot is-warn" aria-hidden="true" />
      <span className="msg-delivery-text">{label}</span>
      {(receipt.fallbackPrompt || props.onRetryWake) && (
        <span className="msg-delivery-actions">
          {receipt.fallbackPrompt && (
            <InlineCopyPromptButton prompt={receipt.fallbackPrompt} />
          )}
          {props.onRetryWake && (
            <button
              type="button"
              className="inline-warn-btn"
              disabled={retrying}
              onClick={() => {
                const retry = props.onRetryWake;
                if (!retry || retrying) return;
                setRetrying(true);
                void Promise.resolve(
                  retry({
                    targetKind: "thread",
                    targetId: props.threadId,
                    messageId: props.messageId,
                  }),
                )
                  .catch(() => undefined)
                  .finally(() => setRetrying(false));
              }}
            >
              {retrying ? "Retrying…" : "Retry"}
            </button>
          )}
        </span>
      )}
    </div>
  );
}

export function isWakeDeliveryFailed(
  msg:
    | {
        readonly author: "reviewer" | "agent";
        readonly delivery?: DeliveryReceipt;
      }
    | undefined,
): boolean {
  if (msg?.author !== "reviewer") return false;
  const state = msg.delivery?.state;
  return state === "wake_failed" || state === "wake_unavailable";
}

const AGENT_REPLIED_SUPPRESSED_STATUSES = new Set([
  "Sent to agent",
  "Woke agent",
  "Waiting for agent…",
]);

export function resolveVisibleStatusText(
  messages: readonly {
    readonly author: "reviewer" | "agent";
    readonly delivery?: DeliveryReceipt;
  }[],
  statusText?: string,
): string | undefined {
  if (!statusText) return undefined;
  const lastMsg = messages.at(-1);
  if (
    lastMsg?.author === "agent" &&
    AGENT_REPLIED_SUPPRESSED_STATUSES.has(statusText)
  ) {
    return undefined;
  }
  if (
    isWakeDeliveryFailed(lastMsg) &&
    AGENT_REPLIED_SUPPRESSED_STATUSES.has(statusText)
  ) {
    return undefined;
  }
  return statusText;
}

export function MessageTimestamp(props: {
  readonly createdAt: string;
}): ReactElement | null {
  const label = formatMessageTimestamp(props.createdAt);
  if (!label) return null;
  const full = formatFullTimestamp(props.createdAt);
  return (
    <time
      className="msg-time"
      dateTime={props.createdAt}
      title={full || undefined}
    >
      {label}
    </time>
  );
}

export function MessageAckBadge(props: {
  readonly label?: string;
}): ReactElement {
  return (
    <output className="msg-ack">
      <Check size={12} aria-hidden="true" />
      <span>{props.label ?? "Acknowledged"}</span>
    </output>
  );
}

export function MessageRichFrames(props: {
  readonly apiBase: string;
  readonly threadId?: string;
  readonly messageId?: string;
  readonly html?: string;
  readonly tsx?: string;
  readonly theme: "light" | "dark";
}): ReactElement | null {
  const { threadId, messageId, html, tsx } = props;
  if (!threadId || !messageId) return null;
  const hasTsx = Boolean(tsx?.trim());
  const hasHtml = Boolean(html?.trim());
  if (!hasTsx && !hasHtml) return null;
  return (
    <>
      {hasTsx && (
        <ReplyFrame
          apiBase={props.apiBase}
          threadId={threadId}
          messageId={messageId}
          kind="tsx"
          theme={props.theme}
        />
      )}
      {hasHtml && (
        <ReplyFrame
          apiBase={props.apiBase}
          threadId={threadId}
          messageId={messageId}
          kind="html"
          theme={props.theme}
        />
      )}
    </>
  );
}

export function ThreadWorkingRow(props: {
  readonly statusText: string;
  readonly rowClassName?: string;
  readonly whoClassName?: string;
  readonly iconClassName?: string;
}): ReactElement {
  return (
    <div className={props.rowClassName ?? "msg agent"} data-working-row="true">
      <div className={props.whoClassName ?? "who"}>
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
}): ReactElement | null {
  if (!props.visible) return null;
  return (
    <div
      className={
        props.sticky ? "thread-jump-wrap is-sticky" : "thread-jump-wrap"
      }
    >
      <button
        type="button"
        className="thread-jump-pill"
        onClick={props.onClick}
      >
        <ArrowDown size={12} aria-hidden="true" />
        <span>New reply</span>
      </button>
    </div>
  );
}

function MessageFooterMeta(props: {
  readonly showTime: boolean;
  readonly createdAt: string;
  readonly acknowledged: boolean;
}): ReactElement | null {
  if (!props.showTime && !props.acknowledged) return null;
  return (
    <div className="msg-foot">
      {props.showTime && <MessageTimestamp createdAt={props.createdAt} />}
      {props.acknowledged && <MessageAckBadge />}
    </div>
  );
}

function MessageFooter(props: {
  threadId: string;
  msg: ThreadMessage;
  acknowledged: boolean;
  showDeliveryWarning: boolean;
  onRetryWake?: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement | null {
  const showTime =
    props.msg.author === "reviewer" &&
    formatMessageTimestamp(props.msg.createdAt).length > 0;
  const delivery = props.showDeliveryWarning ? props.msg.delivery : undefined;
  if (!showTime && !props.acknowledged && !delivery) return null;
  return (
    <>
      <MessageFooterMeta
        showTime={showTime}
        createdAt={props.msg.createdAt}
        acknowledged={props.acknowledged}
      />
      {delivery && (
        <MessageDeliveryFooter
          threadId={props.threadId}
          messageId={props.msg.id}
          receipt={delivery}
          onRetryWake={props.onRetryWake}
        />
      )}
    </>
  );
}

function MessageBodyContent(props: {
  msg: ThreadMessage;
  threadId: string;
  apiBase: string;
  theme: "light" | "dark";
}): ReactElement {
  const { markdown, html, tsx } = props.msg;
  return (
    <>
      {markdown.trim().length > 0 && (
        <div className="body">{renderBlockMarkdown(markdown)}</div>
      )}
      <MessageRichFrames
        apiBase={props.apiBase}
        threadId={props.threadId}
        messageId={props.msg.id}
        html={html}
        tsx={tsx}
        theme={props.theme}
      />
    </>
  );
}

function ThreadMessageItem(props: {
  threadId: string;
  msg: ThreadMessage;
  acknowledged: boolean;
  showDeliveryWarning: boolean;
  apiBase: string;
  theme: "light" | "dark";
  onReaction?: (messageId: string, emoji: string) => void;
  onPreviewAttachment: (att: Attachment) => void;
  onRetryWake?: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement {
  const { msg } = props;
  const sourceChips = (msg.sources ?? [])
    .map((src, idx) => renderSourceChip(src, idx))
    .filter((el): el is ReactElement => el !== null);
  const stepRows = (msg.steps ?? [])
    .map((step, idx) => renderStepRow(step, idx))
    .filter((el): el is ReactElement => el !== null);
  return (
    <div
      className={msg.author === "reviewer" ? "msg you" : "msg agent"}
      data-msg-id={stableItemKey(msg.id)}
    >
      <div className="who">
        {msg.author === "agent" && (
          <>
            <Sparkles size={13} />
            <b>Agent</b>
            <MessageTimestamp createdAt={msg.createdAt} />
          </>
        )}
        {msg.author === "agent" && props.onReaction && (
          <MessageReactions message={msg} onReaction={props.onReaction} />
        )}
      </div>
      <MessageBodyContent
        msg={msg}
        threadId={props.threadId}
        apiBase={props.apiBase}
        theme={props.theme}
      />
      <AttachmentStrip
        attachments={msg.attachments}
        apiBase={props.apiBase}
        onPreviewAttachment={props.onPreviewAttachment}
      />
      {sourceChips.length > 0 && (
        <div className="reply-sources">{sourceChips}</div>
      )}
      {stepRows.length > 0 && <div className="steps-list">{stepRows}</div>}
      <MessageFooter
        threadId={props.threadId}
        msg={msg}
        acknowledged={props.acknowledged}
        showDeliveryWarning={props.showDeliveryWarning}
        onRetryWake={props.onRetryWake}
      />
    </div>
  );
}

function isPureAckMessage(msg: ThreadMessage): boolean {
  return msg.author === "agent" && !hasSubstantiveContent(msg);
}

function findAnsweredOptionId(
  messages: readonly ThreadMessage[],
): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const picked = messages[i]?.selectedOptionId;
    if (picked) return picked;
  }
  return null;
}

function PopoverQuickPicks(props: {
  readonly options: readonly ThreadOption[];
  readonly answeredOptionId: string | null;
  readonly onPick: (option: ThreadOption) => void;
}): ReactElement {
  return (
    <div
      className="pop-picks"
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
            className="cw-pick"
            onClick={() => props.onPick(opt)}
          >
            <span className="cw-pick-n">{idx + 1}</span>
            <span className="cw-pick-body">
              <span className="cw-pick-label">{opt.label}</span>
              {desc && <span className="cw-pick-desc">{desc}</span>}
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

export function ThreadMessages(props: ThreadMessagesProps): ReactElement {
  const lastIndex = props.messages.length - 1;
  const visibleStatusText = resolveVisibleStatusText(
    props.messages,
    props.statusText,
  );
  const quickPicks =
    props.options && props.options.length > 0 && props.onPickOption ? (
      <PopoverQuickPicks
        options={props.options}
        answeredOptionId={findAnsweredOptionId(props.messages)}
        onPick={props.onPickOption}
      />
    ) : null;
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
  const messageCount = props.messages.length;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !highlightQuery || messageCount === 0) return undefined;
    const handle = applyDomSearchHighlights(el, highlightQuery, 0);
    const active = handle.activeEl;
    let rafId = 0;
    let timerId = 0;
    const centerActive = (): void => {
      if (!active || !el.isConnected) return;
      const box = el.getBoundingClientRect();
      const hit = active.getBoundingClientRect();
      if (box.height <= 0) return;
      const delta = hit.top - box.top - box.height / 2 + hit.height / 2;
      el.scrollTop = Math.max(0, el.scrollTop + delta);
    };
    if (active) {
      rafId = window.requestAnimationFrame(centerActive);
      timerId = window.setTimeout(centerActive, 90);
    }
    return (): void => {
      if (rafId) window.cancelAnimationFrame(rafId);
      if (timerId) window.clearTimeout(timerId);
      handle.cleanup();
    };
  }, [highlightQuery, messageCount]);
  return (
    <div ref={scrollRef} className="thread">
      {props.messages.map((msg, idx) => {
        const isLast = idx === lastIndex;
        const msgKey = stableItemKey(msg.id);
        if (isPureAckMessage(msg)) {
          return <Acknowledgment key={msgKey} />;
        }
        const isLastReviewer = isLast && msg.author === "reviewer";
        const acknowledged =
          isLastReviewer &&
          props.acknowledgedMessageId === msg.id &&
          !visibleStatusText;
        return (
          <ThreadMessageItem
            key={msgKey}
            threadId={props.threadId}
            msg={msg}
            acknowledged={acknowledged}
            showDeliveryWarning={
              isLastReviewer && !acknowledged && !visibleStatusText
            }
            apiBase={props.apiBase}
            theme={props.theme ?? "light"}
            onReaction={props.onReaction}
            onPreviewAttachment={props.onPreviewAttachment}
            onRetryWake={props.onRetryWake}
          />
        );
      })}
      {quickPicks}
      {visibleStatusText && <ThreadWorkingRow statusText={visibleStatusText} />}
      <ThreadNewReplyPill
        visible={threadMotion.hasNewBelow}
        sticky
        onClick={threadMotion.jumpToLatest}
      />
    </div>
  );
}
