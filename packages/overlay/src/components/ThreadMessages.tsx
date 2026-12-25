/**
 * Zero-effect unified conversation message renderer shared across Ask thread
 * popovers (`variant="popover"`) and the Command Workbench Inbox
 * (`variant="workbench"`).
 */
import { type ReactElement, useRef } from "react";
import { ArrowDown, Check, Sparkles } from "lucide-react";
import type {
  Attachment,
  ThreadMessage,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import { useThreadLiveMotion } from "../hooks/surfaceMotion.ts";
import { useThreadSearchHighlight } from "../hooks/useAnnotationLifecycle.ts";
import { hasSubstantiveContent } from "../state/notifications.ts";
import { stableItemKey } from "../store/overlayStore.ts";
import {
  isWakeDeliveryFailed,
  resolveVisibleStatusText,
} from "../store/reviewHelpers.ts";
import {
  MessageAckBadge,
  type ThreadMessageModel,
  ThreadMessageRow,
} from "./ThreadMessageRow.tsx";
import type { RetryWake } from "./WakeDeliveryBanner.tsx";

export { MessageAckBadge, ThreadMessageRow } from "./ThreadMessageRow.tsx";
export { WakeDeliveryBanner } from "./WakeDeliveryBanner.tsx";
export { isWakeDeliveryFailed, resolveVisibleStatusText };

interface ThreadMessagesProps {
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
  onRetryWake?: RetryWake;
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
        className="thread-jump-pill ov-inline ov-fg ov-gap-5"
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

export function isPureAckMessage(
  msg: Pick<
    ThreadMessageModel,
    "author" | "markdown" | "html" | "tsx" | "attachments" | "sources" | "steps"
  >,
): boolean {
  return msg.author === "agent" && !hasSubstantiveContent(msg);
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
      {props.options && props.options.length > 0 && props.onPickOption && (
        <ThreadQuickPicks
          options={props.options}
          answeredOptionId={
            props.messages.findLast((msg) => msg.selectedOptionId)
              ?.selectedOptionId ?? null
          }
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
