/**
 * Unified conversation message renderer shared across Ask thread popovers
 * (`variant="popover"`) and the Split Command Workbench Inbox
 * (`variant="workbench"`): markdown, sanitized rich HTML/TSX frames,
 * attachments, sources, status-dot steps, quick-picks, wake-delivery banners,
 * reactions, timestamps, and live working status.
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
import { stableItemKey } from "../store/overlayStore.ts";
import { useThreadLiveMotion } from "../hooks/surfaceMotion.ts";
import { useReplyFrame } from "../hooks/useOverlayEffects.ts";
import {
  formatFullTimestamp,
  formatMessageTimestamp,
} from "../workbench/workbenchModel.ts";
import {
  isSafeLinkHref,
  renderBlockMarkdown,
  renderInlineMarkdown,
} from "../lib/markdown.tsx";
import { applyDomSearchHighlights } from "../workbench/domHighlight.ts";
import { hasSubstantiveContent } from "../state/notifications.ts";
import { resolveReplyBase, type WakeRetryRequest } from "../transport.ts";
import { AttachmentStrip } from "./AttachmentStrip.tsx";
import { MessageReactions } from "./MessageReactions.tsx";
import { CopyActionButton } from "./OverlayControls.tsx";

export interface ThreadMessageModel {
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

function resolveWakeBannerLabel(
  state: DeliveryReceipt["state"],
  savedPrefix: boolean,
): string {
  if (state === "wake_unavailable") {
    return savedPrefix ? "Saved · Agent not connected" : "Agent not connected";
  }
  return savedPrefix ? "Saved · Couldn't reach agent" : "Couldn't reach agent";
}

function WakeRetryButton(props: {
  readonly retryTarget: WakeRetryRequest;
  readonly onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement {
  const [retrying, setRetrying] = useState(false);
  return (
    <button
      type="button"
      className="inline-warn-btn"
      disabled={retrying}
      onClick={() => {
        if (retrying) return;
        setRetrying(true);
        void Promise.resolve(props.onRetryWake(props.retryTarget))
          .catch(() => undefined)
          .finally(() => setRetrying(false));
      }}
    >
      {retrying ? "Retrying…" : "Retry"}
    </button>
  );
}

function WakeBannerActions(props: {
  readonly fallbackPrompt?: string;
  readonly retryTarget: WakeRetryRequest;
  readonly actionsClassName: string;
  readonly onRetryWake?: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement | null {
  if (!props.fallbackPrompt && !props.onRetryWake) return null;
  return (
    <span className={props.actionsClassName}>
      {props.fallbackPrompt && (
        <CopyActionButton
          text={props.fallbackPrompt}
          label="Copy prompt"
          className="inline-warn-btn"
          iconSize={11}
        />
      )}
      {props.onRetryWake && (
        <WakeRetryButton
          retryTarget={props.retryTarget}
          onRetryWake={props.onRetryWake}
        />
      )}
    </span>
  );
}

export function WakeDeliveryBanner(props: {
  readonly receipt: DeliveryReceipt;
  readonly retryTarget: WakeRetryRequest;
  readonly onRetryWake?: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
  readonly className?: string;
  readonly textClassName?: string;
  readonly actionsClassName?: string;
  readonly savedPrefix?: boolean;
}): ReactElement | null {
  const { receipt } = props;
  if (receipt.state !== "wake_failed" && receipt.state !== "wake_unavailable") {
    return null;
  }
  return (
    <div className={props.className ?? "msg-delivery-warn"}>
      <span className="status-dot is-warn" aria-hidden="true" />
      <span className={props.textClassName ?? "msg-delivery-text"}>
        {resolveWakeBannerLabel(receipt.state, props.savedPrefix ?? true)}
      </span>
      <WakeBannerActions
        fallbackPrompt={receipt.fallbackPrompt}
        retryTarget={props.retryTarget}
        actionsClassName={props.actionsClassName ?? "msg-delivery-actions"}
        onRetryWake={props.onRetryWake}
      />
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

function ReplyFrame(props: {
  readonly apiBase: string;
  readonly threadId: string;
  readonly messageId: string;
  readonly kind: "html" | "tsx";
  readonly theme: "light" | "dark";
}): ReactElement {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const frameId = `${props.threadId}:${props.messageId}:${props.kind}`;
  const { height, measured, revealed, onLoaded } = useReplyFrame(
    iframeRef,
    frameId,
    props.theme,
  );
  const [initialTheme] = useState(() => props.theme);
  const params = new URLSearchParams({
    kind: props.kind,
    theme: initialTheme,
    frameId,
  });
  const src = `${resolveReplyBase(props.apiBase)}/${encodeURIComponent(props.threadId)}/${encodeURIComponent(props.messageId)}?${params.toString()}`;
  return (
    <iframe
      ref={iframeRef}
      className="reply-frame"
      data-reply-kind={props.kind}
      data-measured={measured ? "true" : "false"}
      data-revealed={revealed ? "true" : "false"}
      src={src}
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
      scrolling="no"
      title={
        props.kind === "tsx" ? "Interactive component reply" : "Rich HTML reply"
      }
      style={{ height: `${height}px`, touchAction: "pan-y" }}
      onLoad={() => {
        onLoaded();
        const win = iframeRef.current?.contentWindow;
        if (!win) return;
        win.postMessage({ type: "pair-reply-theme", theme: props.theme }, "*");
        win.postMessage({ type: "pair-reply-measure" }, "*");
      }}
    />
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

export function ThreadQuickPicks(props: {
  readonly options: readonly ThreadOption[];
  readonly answeredOptionId: string | null;
  readonly className: "pop-picks" | "cw-picks";
  readonly onPick: (option: ThreadOption) => void;
}): ReactElement | null {
  if (props.options.length === 0) return null;
  return (
    <div
      className={props.className}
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
    return <div className="cw-prose">{renderBlockMarkdown(normalized)}</div>;
  }
  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (paragraphs.length <= 1) {
    return <div className="cw-prose">{renderBlockMarkdown(normalized)}</div>;
  }
  return (
    <>
      {keyParagraphs(paragraphs).map(({ text, key }) => (
        <div key={key} className="cw-prose">
          {renderBlockMarkdown(text)}
        </div>
      ))}
    </>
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
        <div className="reply-sources">{sourceChips}</div>
      )}
      {stepRows.length > 0 && <div className="steps-list">{stepRows}</div>}
    </>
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

function PopoverMessageFooter(props: {
  readonly threadId: string;
  readonly msg: ThreadMessageModel;
  readonly acknowledged: boolean;
  readonly showDeliveryWarning: boolean;
  readonly onRetryWake?: (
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
      {delivery && props.msg.id && (
        <WakeDeliveryBanner
          receipt={delivery}
          retryTarget={{
            targetKind: "thread",
            targetId: props.threadId,
            messageId: props.msg.id,
          }}
          onRetryWake={props.onRetryWake}
        />
      )}
    </>
  );
}

function AgentReactionsControl(props: {
  readonly msg: ThreadMessageModel;
  readonly onReaction?: (messageId: string, emoji: string) => void;
}): ReactElement | null {
  if (props.msg.author !== "agent" || !props.msg.id || !props.onReaction) {
    return null;
  }
  return (
    <MessageReactions
      message={{ id: props.msg.id, reactions: props.msg.reactions }}
      onReaction={props.onReaction}
    />
  );
}

function MessageRowHeader(props: {
  readonly variant: "popover" | "workbench";
  readonly msg: ThreadMessageModel;
  readonly onReaction?: (messageId: string, emoji: string) => void;
}): ReactElement {
  const isAgent = props.msg.author === "agent";
  if (props.variant === "workbench") {
    return (
      <div className="cw-msg-who">
        {isAgent && (
          <Sparkles size={13} className="cw-agent-ic" aria-hidden="true" />
        )}
        <b>{isAgent ? "Agent" : "You"}</b>
        <MessageTimestamp createdAt={props.msg.createdAt} />
        <AgentReactionsControl msg={props.msg} onReaction={props.onReaction} />
      </div>
    );
  }
  return (
    <div className="who">
      {isAgent && (
        <>
          <Sparkles size={13} />
          <b>Agent</b>
          <MessageTimestamp createdAt={props.msg.createdAt} />
        </>
      )}
      <AgentReactionsControl msg={props.msg} onReaction={props.onReaction} />
    </div>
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
        className={isWorkbench ? "atts cw-msg-atts" : undefined}
        itemClassName={isWorkbench ? "att att-open" : undefined}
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
    if (opening) return "cw-msg is-agent cw-ask-lead";
    return author === "agent" ? "cw-msg is-agent" : "cw-msg is-you";
  }
  return author === "reviewer" ? "msg you" : "msg agent";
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
  readonly onRetryWake?: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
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

export function isPureAckMessage(
  msg: Pick<
    ThreadMessageModel,
    "author" | "markdown" | "html" | "tsx" | "attachments" | "sources" | "steps"
  >,
): boolean {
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
        if (isPureAckMessage(msg)) return <MessageAckBadge key={msgKey} />;
        const isLastReviewer = isLast && msg.author === "reviewer";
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
      {props.options && props.options.length > 0 && props.onPickOption && (
        <ThreadQuickPicks
          options={props.options}
          answeredOptionId={findAnsweredOptionId(props.messages)}
          className="pop-picks"
          onPick={props.onPickOption}
        />
      )}
      {visibleStatusText && <ThreadWorkingRow statusText={visibleStatusText} />}
      <ThreadNewReplyPill
        visible={threadMotion.hasNewBelow}
        sticky
        onClick={threadMotion.jumpToLatest}
      />
    </div>
  );
}
