/**
 * Scrollable conversation log for Ask thread popovers and Command Sheet
 * accordions, rendering markdown, strictly sanitized rich HTML (tables,
 * details, code blocks), attachments, sources, status-dot steps, delivery
 * warnings, and live working status.
 */
import type { ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import { Check, FileText, Sparkles, ThumbsUp } from "lucide-react";
import type {
  Attachment,
  DeliveryReceipt,
  SourceRef,
  StepRef,
  ThreadMessage,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import { copyTextSafely } from "../clipboard.ts";
import { useAutoScrollToBottom } from "../hooks/useAutoScroll.ts";
import {
  formatFullTimestamp,
  formatMessageTimestamp,
} from "../hooks/workbenchTypes.ts";
import {
  isSafeHttpUrl,
  renderBlockMarkdown,
  renderInlineMarkdown,
} from "../markdown.tsx";
import { hasSubstantiveContent } from "../state/notifications.ts";
import { attachmentUrl, type WakeRetryRequest } from "../transport.ts";
import { ReplyFrame } from "./ReplyFrame.tsx";

export interface ThreadMessagesProps {
  threadId: string;
  messages: ThreadMessage[];
  options?: readonly ThreadOption[];
  acknowledgedMessageId?: string;
  agreedMessageId?: string;
  statusText?: string;
  apiBase: string;
  theme?: "light" | "dark";
  onPickOption?: (option: ThreadOption) => void;
  onToggleAgree?: (messageId: string) => void;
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
  if (href && isSafeHttpUrl(href)) {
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

function MessageDeliveryFooter(props: {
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
      ? "Saved locally · Wake unavailable"
      : "Saved locally · Wake failed";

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

function resolveVisibleStatusText(
  messages: readonly ThreadMessage[],
  statusText?: string,
): string | undefined {
  if (!statusText) return undefined;
  const lastMsg = messages.at(-1);
  const lastWakeFailed =
    lastMsg?.author === "reviewer" &&
    (lastMsg.delivery?.state === "wake_failed" ||
      lastMsg.delivery?.state === "wake_unavailable");
  if (lastWakeFailed && statusText === "Waiting for agent…") return undefined;
  return statusText;
}

function MessageTimestamp(props: {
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

function MessageFooterMeta(props: {
  readonly showTime: boolean;
  readonly createdAt: string;
  readonly acknowledged: boolean;
}): ReactElement | null {
  if (!props.showTime && !props.acknowledged) return null;
  return (
    <div className="msg-foot">
      {props.showTime && <MessageTimestamp createdAt={props.createdAt} />}
      {props.acknowledged && (
        <output className="msg-ack">
          <Check size={12} aria-hidden="true" />
          <span>Acknowledged</span>
        </output>
      )}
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
      {tsx && tsx.trim().length > 0 && (
        <ReplyFrame
          apiBase={props.apiBase}
          threadId={props.threadId}
          messageId={props.msg.id}
          kind="tsx"
          theme={props.theme}
        />
      )}
      {html && html.trim().length > 0 && (
        <ReplyFrame
          apiBase={props.apiBase}
          threadId={props.threadId}
          messageId={props.msg.id}
          kind="html"
          theme={props.theme}
        />
      )}
    </>
  );
}

function AgreeButton(props: {
  agreed: boolean;
  onClick: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      className={props.agreed ? "msg-agree active" : "msg-agree"}
      aria-pressed={props.agreed}
      aria-label={props.agreed ? "Remove agreement" : "Agree with reply"}
      title={props.agreed ? "Agreed (click to undo)" : "Agree (quiet)"}
      onClick={props.onClick}
    >
      <ThumbsUp size={12} />
      {props.agreed && <span>Agreed</span>}
    </button>
  );
}

function AgentMessageHeader(props: {
  readonly createdAt: string;
  readonly agreed: boolean;
  readonly canAgree: boolean;
  readonly onToggleAgree?: () => void;
}): ReactElement {
  return (
    <div className="who">
      <Sparkles size={13} />
      <b>Agent</b>
      <MessageTimestamp createdAt={props.createdAt} />
      {props.canAgree && props.onToggleAgree && (
        <AgreeButton agreed={props.agreed} onClick={props.onToggleAgree} />
      )}
    </div>
  );
}

function ThreadMessageItem(props: {
  threadId: string;
  msg: ThreadMessage;
  acknowledged: boolean;
  agreed: boolean;
  canAgree: boolean;
  showDeliveryWarning: boolean;
  apiBase: string;
  theme: "light" | "dark";
  onToggleAgree?: (messageId: string) => void;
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
    <div className={msg.author === "reviewer" ? "msg you" : "msg agent"}>
      {msg.author === "agent" && (
        <AgentMessageHeader
          createdAt={msg.createdAt}
          agreed={props.agreed}
          canAgree={props.canAgree}
          onToggleAgree={
            props.onToggleAgree
              ? () => props.onToggleAgree?.(msg.id)
              : undefined
          }
        />
      )}
      <MessageBodyContent
        msg={msg}
        threadId={props.threadId}
        apiBase={props.apiBase}
        theme={props.theme}
      />
      {msg.attachments.length > 0 && (
        <div className="atts">
          {msg.attachments.map((att) =>
            att.kind === "file" ? (
              <a
                key={att.id}
                href={attachmentUrl(att, props.apiBase)}
                target="_blank"
                rel="noopener noreferrer"
                className="att-file-chip"
              >
                <FileText size={13} aria-hidden="true" />
                <span>{att.fileName}</span>
              </a>
            ) : (
              <button
                key={att.id}
                type="button"
                className="att"
                aria-label="Preview attachment"
                onClick={() => props.onPreviewAttachment(att)}
              >
                <img
                  src={attachmentUrl(att, props.apiBase)}
                  alt={att.fileName || "Attachment"}
                />
              </button>
            ),
          )}
        </div>
      )}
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

function renderPureAckNode(
  msg: ThreadMessage,
  isLast: boolean,
  hasVisibleStatus: boolean,
): ReactElement | null {
  if (!isLast || hasVisibleStatus) return null;
  return (
    <output key={msg.id} className="msg-ack">
      <Check size={12} aria-hidden="true" />
      <span>Acknowledged</span>
    </output>
  );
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
  const scrollRef = useAutoScrollToBottom(
    `${props.messages.length}:${props.acknowledgedMessageId ?? ""}:${visibleStatusText ?? ""}`,
  );
  return (
    <div ref={scrollRef} className="thread">
      {props.messages.map((msg, idx) => {
        const isLast = idx === lastIndex;
        if (isPureAckMessage(msg)) {
          return renderPureAckNode(msg, isLast, Boolean(visibleStatusText));
        }
        const isLastReviewer = isLast && msg.author === "reviewer";
        const isLastAgent = isLast && msg.author === "agent";
        const acknowledged =
          isLastReviewer &&
          props.acknowledgedMessageId === msg.id &&
          !visibleStatusText;
        const agreed = props.agreedMessageId === msg.id;
        return (
          <ThreadMessageItem
            key={msg.id}
            threadId={props.threadId}
            msg={msg}
            acknowledged={acknowledged}
            agreed={agreed}
            canAgree={isLastAgent || agreed}
            showDeliveryWarning={
              isLastReviewer && !acknowledged && !visibleStatusText
            }
            apiBase={props.apiBase}
            theme={props.theme ?? "light"}
            onToggleAgree={props.onToggleAgree}
            onPreviewAttachment={props.onPreviewAttachment}
            onRetryWake={props.onRetryWake}
          />
        );
      })}
      {quickPicks}
      {visibleStatusText && (
        <div className="msg agent">
          <div className="who">
            <Sparkles size={13} />
            <b>Agent</b>
          </div>
          <div className="working">{visibleStatusText}</div>
        </div>
      )}
    </div>
  );
}
