import { Acknowledgment, MessageReactions } from "./MessageReactions.tsx";
import { WorkbenchPagePreview } from "./WorkbenchPagePreview.tsx";
/**
 * Right live reading & reply pane of the Split Command Workbench (`.cw-pane`,
 * the ONLY `--raise` surface): editorial Ask/Thread view with bare numbered
 * quick-picks, conversation history with clickable attachments, real 3.5s
 * delayed-send Undo toast, per-thread draft composer with file upload & draw,
 * and Page/Note/Notification previews.
 */
import type { ReactElement, RefObject } from "react";
import { useEffect, useRef, useState } from "react";
import { Check, Sparkles } from "lucide-react";
import {
  detectDocumentTheme,
  subscribeDocumentTheme,
  type PageTheme,
} from "@ryansaxe/pair-protocol/page-theme";
import type {
  Attachment,
  FeedbackState,
  Thread,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import { activeThreadStatus } from "../actions.ts";
import {
  cleanPagePreviewSnippet,
  formatFullTimestamp,
  formatMessageTimestamp,
  formatShortAge,
  type WorkbenchItem,
  type WorkbenchMessage,
  type WorkbenchNoteItem,
  type WorkbenchNotificationItem,
  type WorkbenchPageItem,
  type WorkbenchThreadItem,
  type WorkbenchView,
} from "../hooks/workbenchTypes.ts";
import { renderBlockMarkdown } from "../markdown.tsx";
import { isOriginRelativeHref } from "../state/notifications.ts";
import type { DelayedSendEntry } from "../state/delayedSend.ts";
import { resolveTargetApiBase } from "../transport.ts";
import { isPaneReturnSearchKey } from "./commandSheetHelpers.ts";
import { ReplyFrame } from "./ReplyFrame.tsx";
import { resolveVisibleStatusText } from "./ThreadMessages.tsx";
import {
  HighlightedProse,
  PageVersions,
  WorkbenchPaneActions,
} from "./WorkbenchPaneActions.tsx";
import {
  WorkbenchMessageAttachments,
  WorkbenchReplyForm,
} from "./WorkbenchReplyForm.tsx";

export interface WorkbenchPaneProps {
  readonly paneRef: RefObject<HTMLElement | null>;
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
  readonly apiBase: string;
  readonly artifactId?: string;
  readonly feedbackStatus?: FeedbackState["status"];
  readonly feedbackRuns?: FeedbackState["runs"];
  readonly localThreads?: readonly Thread[];
  readonly item: WorkbenchItem | null;
  readonly openNavigates?: boolean;
  readonly hasVisibleItems?: boolean;
  readonly isSearching?: boolean;
  readonly effectiveView?: WorkbenchView;
  readonly scopedNamespace: string | null;
  readonly searchText: string;
  readonly draft: string;
  readonly attachments: readonly Attachment[];
  readonly uploading: boolean;
  readonly uploadError: string | null;
  readonly pendingForItem: readonly DelayedSendEntry[];
  readonly activeToast: DelayedSendEntry | null;
  readonly revision: number;
  readonly hasPrevious: boolean;
  readonly revisionHrefTemplate?: string;
  readonly hideRevisionFooter?: boolean;
  readonly visible?: boolean;
  readonly onDraftChange: (text: string) => void;
  readonly onUploadFiles: (files: readonly File[]) => void;
  readonly onRemoveAttachment: (id: string) => void;
  readonly onPreviewAttachment: (att: Attachment, editable: boolean) => void;
  readonly onEditDrawing: (att: Attachment) => void;
  readonly onOpenDraw: () => void;
  readonly onSubmitReply: () => void;
  readonly onPickOption: (option: ThreadOption) => void;
  readonly onUndoSend: (entryId?: string) => void;
  readonly onRetrySend: (entryId: string) => void;
  readonly onOpenItem: (item: WorkbenchItem) => void;
  readonly onResolveThread: (item: WorkbenchThreadItem) => void;
  readonly onReaction: (
    item: WorkbenchThreadItem,
    messageId: string,
    emoji: string,
  ) => void;
  readonly undoDelete?: { noteNumber: number; undo: () => void };
  readonly onDeleteNote?: (noteId: string) => void;
  readonly onTogglePin: (docId: string, currentlyPinned: boolean) => void;
  readonly onReturnToSearch?: () => void;
}

function shouldIncludeTargetTitle(
  item: WorkbenchThreadItem,
  scopedNamespace: string | null,
): boolean {
  if (!item.targetTitle) return false;
  if (
    item.isAsk &&
    item.sourceHref === null &&
    item.targetTitle === "Question"
  ) {
    return false;
  }
  if (item.sourceHref !== null && item.sourceLabel === item.targetTitle) {
    return false;
  }
  const hideNs =
    scopedNamespace !== null &&
    item.namespace.toLowerCase() === scopedNamespace.toLowerCase();
  return !hideNs || item.targetTitle !== item.namespace;
}

function buildThreadMetaParts(
  item: WorkbenchThreadItem,
  scopedNamespace: string | null,
): string[] {
  const parts: string[] = [];
  if (shouldIncludeTargetTitle(item, scopedNamespace)) {
    parts.push(item.targetTitle);
  }
  if (item.sourceLabel && !parts.includes(item.sourceLabel)) {
    parts.push(item.sourceLabel);
  }
  return parts;
}

function keyParagraphs(
  paragraphs: readonly string[],
): Array<{ readonly text: string; readonly key: string }> {
  const out: Array<{ readonly text: string; readonly key: string }> = [];
  let offset = 0;
  for (const p of paragraphs) {
    out.push({ text: p, key: `p:${offset}:${p.slice(0, 16)}` });
    offset += p.length + 2;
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
  const keyed = keyParagraphs(paragraphs);
  return (
    <>
      {keyed.map(({ text, key }) => (
        <div key={key} className="cw-prose">
          {renderBlockMarkdown(text)}
        </div>
      ))}
    </>
  );
}

function findAnsweredOptionId(
  item: WorkbenchThreadItem,
  pending: readonly DelayedSendEntry[],
): string | null {
  for (const entry of pending.toReversed()) {
    if (entry.selectedOptionId) return entry.selectedOptionId;
  }
  for (const msg of item.messages.toReversed()) {
    if (msg.selectedOptionId) return msg.selectedOptionId;
  }
  return null;
}

function QuickPickList(props: {
  readonly options: readonly ThreadOption[];
  readonly answeredOptionId: string | null;
  readonly onPick: (option: ThreadOption) => void;
}): ReactElement | null {
  if (props.options.length === 0) return null;
  return (
    <div
      className="cw-picks"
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

function MessageRichFrames(props: {
  readonly targetApiBase: string;
  readonly threadId?: string;
  readonly messageId?: string;
  readonly html?: string;
  readonly tsx?: string;
  readonly theme: PageTheme;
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
          apiBase={props.targetApiBase}
          threadId={threadId}
          messageId={messageId}
          kind="tsx"
          theme={props.theme}
        />
      )}
      {hasHtml && (
        <ReplyFrame
          apiBase={props.targetApiBase}
          threadId={threadId}
          messageId={messageId}
          kind="html"
          theme={props.theme}
        />
      )}
    </>
  );
}

function AgentMessageReactions(props: {
  readonly isAgent: boolean;
  readonly messageId?: string;
  readonly reactions?: string[];
  readonly onReaction?: (messageId: string, emoji: string) => void;
}): ReactElement | null {
  if (!props.isAgent || !props.messageId || !props.onReaction) return null;
  return (
    <MessageReactions
      message={{ id: props.messageId, reactions: props.reactions }}
      onReaction={props.onReaction}
    />
  );
}

function MessageEntry(props: {
  readonly author: "reviewer" | "agent";
  readonly text: string;
  readonly html?: string;
  readonly tsx?: string;
  readonly threadId?: string;
  readonly messageId?: string;
  readonly theme: PageTheme;
  readonly attachments: readonly Attachment[];
  readonly targetApiBase: string;
  readonly createdAt: string;
  readonly pending?: boolean;
  readonly reactions?: string[];
  readonly onReaction?: (messageId: string, emoji: string) => void;
  readonly opening?: boolean;
  readonly onRetry?: () => void;
  readonly onPreviewAttachment: (att: Attachment) => void;
}): ReactElement {
  const isAgent = props.author === "agent";
  const timeLabel = formatMessageTimestamp(props.createdAt);
  const rowClass = isAgent ? "cw-msg is-agent" : "cw-msg is-you";
  return (
    <div
      className={props.opening ? "cw-msg is-agent cw-ask-lead" : rowClass}
      data-pending={props.pending ? "" : undefined}
    >
      <div className="cw-msg-who">
        {isAgent && (
          <Sparkles size={13} className="cw-agent-ic" aria-hidden="true" />
        )}
        <b>{isAgent ? "Agent" : "You"}</b>
        {timeLabel && (
          <time
            className="msg-time"
            dateTime={props.createdAt}
            title={formatFullTimestamp(props.createdAt)}
          >
            {timeLabel}
          </time>
        )}
        <AgentMessageReactions
          isAgent={isAgent}
          messageId={props.messageId}
          reactions={props.reactions}
          onReaction={props.onReaction}
        />
      </div>
      <div className="cw-msg-body">
        <EditorialProse text={props.text} />
        <MessageRichFrames
          targetApiBase={props.targetApiBase}
          threadId={props.threadId}
          messageId={props.messageId}
          html={props.html}
          tsx={props.tsx}
          theme={props.theme}
        />
        <WorkbenchMessageAttachments
          attachments={props.attachments}
          targetApiBase={props.targetApiBase}
          onPreviewAttachment={props.onPreviewAttachment}
        />
      </div>
      {props.onRetry && (
        <span className="cw-msg-err">
          Not delivered ·{" "}
          <button
            type="button"
            className="cw-retry-btn"
            onClick={props.onRetry}
          >
            Retry
          </button>
        </span>
      )}
    </div>
  );
}

function ThreadMetaLine(props: {
  readonly item: WorkbenchThreadItem;
  readonly scopedNamespace: string | null;
}): ReactElement | null {
  const metaParts = buildThreadMetaParts(props.item, props.scopedNamespace);
  if (metaParts.length === 0) return null;
  return (
    <p className="cw-meta">
      <span>{metaParts.join(" · ")}</span>
    </p>
  );
}

function PaneMetaBar(props: {
  readonly item: WorkbenchItem;
  readonly scopedNamespace: string | null;
}): ReactElement | null {
  const { item, scopedNamespace } = props;
  if (item.kind === "thread") {
    return <ThreadMetaLine item={item} scopedNamespace={scopedNamespace} />;
  }
  if (item.kind === "note") {
    const age = formatShortAge(item.updatedAt);
    return <p className="cw-meta">{age ? `Note · ${age}` : "Note"}</p>;
  }
  const hideNs =
    scopedNamespace !== null &&
    item.namespace.toLowerCase() === scopedNamespace.toLowerCase();
  const metaBits: string[] = [];
  if (!hideNs && item.namespace) metaBits.push(item.namespace);
  const age = formatShortAge(item.updatedAt);
  if (age) metaBits.push(age);
  return metaBits.length > 0 ? (
    <p className="cw-meta">{metaBits.join(" · ")}</p>
  ) : null;
}

function isPureAckWorkbenchMessage(msg: WorkbenchMessage): boolean {
  if (msg.author !== "agent") return false;
  return (
    msg.text.trim().length === 0 &&
    !msg.html?.trim() &&
    !msg.tsx?.trim() &&
    msg.attachments.length === 0
  );
}

function isOpeningAskProse(
  item: WorkbenchThreadItem,
  firstMsg: WorkbenchMessage | undefined,
): firstMsg is WorkbenchMessage {
  return (
    item.isAsk &&
    firstMsg !== undefined &&
    firstMsg.text.trim().length > 0 &&
    firstMsg.text.trim() !== item.title.trim()
  );
}

function resolveWorkbenchThreadLiveMeta(props: {
  readonly item: WorkbenchThreadItem;
  readonly artifactId?: string;
  readonly feedbackStatus?: FeedbackState["status"];
  readonly feedbackRuns?: FeedbackState["runs"];
  readonly localThreads?: readonly Thread[];
}): { readonly statusText?: string; readonly acknowledgedMessageId?: string } {
  const local = props.localThreads?.find((t) => t.id === props.item.threadId);
  const rawStatus =
    local && props.artifactId
      ? activeThreadStatus(
          { kind: "thread", thread: local },
          props.feedbackStatus,
          { artifactId: props.artifactId, runs: props.feedbackRuns },
        )
      : undefined;
  return {
    statusText: resolveVisibleStatusText(props.item.messages, rawStatus),
    acknowledgedMessageId: local?.acknowledgedMessageId,
  };
}

function ThreadLiveFooter(props: {
  readonly item: WorkbenchThreadItem;
  readonly pendingCount: number;
  readonly statusText?: string;
  readonly acknowledgedMessageId?: string;
}): ReactElement | null {
  const lastMsg = props.item.messages.at(-1);
  const showAck =
    props.pendingCount === 0 &&
    !props.statusText &&
    lastMsg?.author === "reviewer" &&
    props.acknowledgedMessageId === lastMsg.id;
  if (!showAck && !props.statusText) return null;
  return (
    <>
      {showAck && (
        <div className="msg-foot">
          <output className="msg-ack">
            <Check size={12} aria-hidden="true" />
            <span>Sent to agent</span>
          </output>
        </div>
      )}
      {props.statusText && (
        <div className="cw-msg is-agent">
          <div className="cw-msg-who">
            <Sparkles size={13} className="cw-agent-ic" aria-hidden="true" />
            <b>Agent</b>
          </div>
          <div className="working">{props.statusText}</div>
        </div>
      )}
    </>
  );
}

function isPendingAlreadyDelivered(
  messages: readonly WorkbenchMessage[],
  entry: DelayedSendEntry,
): boolean {
  if (entry.status !== "sending") return false;
  const entryTs = Date.parse(entry.createdAt);
  const needle = entry.text.trim();
  for (
    let i = messages.length - 1;
    i >= Math.max(0, messages.length - 4);
    i -= 1
  ) {
    const msg = messages[i];
    if (!msg || msg.author !== "reviewer") continue;
    if (msg.text.trim() !== needle) continue;
    const msgTs = Date.parse(msg.createdAt);
    if (
      !Number.isFinite(entryTs) ||
      !Number.isFinite(msgTs) ||
      Math.abs(msgTs - entryTs) <= 15_000
    ) {
      return true;
    }
  }
  return false;
}

function filterUndeliveredPending(
  messages: readonly WorkbenchMessage[],
  pending: readonly DelayedSendEntry[],
): readonly DelayedSendEntry[] {
  if (pending.length === 0) return pending;
  const filtered = pending.filter(
    (entry) => !isPendingAlreadyDelivered(messages, entry),
  );
  return filtered.length === pending.length ? pending : filtered;
}

function ThreadReadingDoc(props: {
  readonly item: WorkbenchThreadItem;
  readonly targetApiBase: string;
  readonly theme: PageTheme;
  readonly pending: readonly DelayedSendEntry[];
  readonly statusText?: string;
  readonly acknowledgedMessageId?: string;
  readonly onPickOption: (option: ThreadOption) => void;
  readonly onReaction: (messageId: string, emoji: string) => void;
  readonly onRetrySend: (entryId: string) => void;
  readonly onPreviewAttachment: (att: Attachment) => void;
}): ReactElement {
  const { item } = props;
  const firstMsg = item.messages[0];
  const openingMsg = isOpeningAskProse(item, firstMsg) ? firstMsg : null;
  const restMessages: readonly WorkbenchMessage[] = openingMsg
    ? item.messages.slice(1)
    : item.messages;
  const answeredOptionId = findAnsweredOptionId(item, props.pending);
  const visiblePending = filterUndeliveredPending(item.messages, props.pending);
  const renderMessage = (msg: WorkbenchMessage): ReactElement => (
    <MessageEntry
      key={msg.id}
      {...msg}
      opening={msg === openingMsg}
      threadId={item.threadId}
      messageId={msg.id}
      theme={props.theme}
      targetApiBase={props.targetApiBase}
      onReaction={props.onReaction}
      onPreviewAttachment={props.onPreviewAttachment}
    />
  );

  return (
    <article className="cw-doc">
      {item.isAsk && <h2 className="cw-h">{item.title}</h2>}
      {item.anchorQuote && (
        <blockquote className="cw-quote">{item.anchorQuote}</blockquote>
      )}
      {openingMsg && renderMessage(openingMsg)}
      <QuickPickList
        options={item.resolved ? [] : item.options}
        answeredOptionId={answeredOptionId}
        onPick={props.onPickOption}
      />
      <div className="cw-thread">
        {restMessages.map((msg) =>
          isPureAckWorkbenchMessage(msg) ? (
            <Acknowledgment key={msg.id} />
          ) : (
            renderMessage(msg)
          ),
        )}
        {visiblePending.map((entry) => (
          <MessageEntry
            key={entry.id}
            author="reviewer"
            text={entry.text}
            theme={props.theme}
            attachments={entry.attachments ?? []}
            targetApiBase={props.targetApiBase}
            createdAt={entry.createdAt}
            pending={entry.status !== "failed"}
            onRetry={
              entry.status === "failed"
                ? () => props.onRetrySend(entry.id)
                : undefined
            }
            onPreviewAttachment={props.onPreviewAttachment}
          />
        ))}
        <ThreadLiveFooter
          item={item}
          pendingCount={props.pending.length}
          statusText={props.statusText}
          acknowledgedMessageId={props.acknowledgedMessageId}
        />
      </div>
    </article>
  );
}

function resolveNoteHeading(item: WorkbenchNoteItem): string | null {
  if (item.note.text.trim().length === 0) return item.title;
  return item.note.anchor.kind === "page" ? "General note" : null;
}

function NoteReadingDoc(props: {
  readonly item: WorkbenchNoteItem;
  readonly targetApiBase: string;
  readonly searchText: string;
  readonly onPreviewAttachment: (att: Attachment) => void;
}): ReactElement {
  const { item } = props;
  const heading = resolveNoteHeading(item);
  return (
    <article className="cw-doc">
      {heading && <h2 className="cw-h">{heading}</h2>}
      {item.anchorQuote && (
        <blockquote className="cw-quote">{item.anchorQuote}</blockquote>
      )}
      {props.searchText ? (
        <HighlightedProse text={item.note.text} query={props.searchText} />
      ) : (
        <div className="cw-prose">{renderBlockMarkdown(item.note.text)}</div>
      )}
      <WorkbenchMessageAttachments
        attachments={item.note.attachments}
        targetApiBase={props.targetApiBase}
        onPreviewAttachment={props.onPreviewAttachment}
      />
      {item.outcome && (
        <div className="cw-msg is-agent">
          <div className="cw-msg-who">
            <Sparkles size={12} className="cw-agent-ic" aria-hidden="true" />
            <b>Agent</b>
          </div>
          <div className="cw-msg-body">
            <div className="cw-prose">
              {renderBlockMarkdown(item.outcome.text)}
            </div>
          </div>
        </div>
      )}
    </article>
  );
}

function PageReadingDoc(props: {
  readonly item: WorkbenchPageItem;
  readonly searchText: string;
}): ReactElement {
  const { item } = props;
  const cleanedSnippet = cleanPagePreviewSnippet(item.snippet, item.title);
  const subtitle = item.subtitle?.trim() ?? "";
  const showSubtitle =
    subtitle.length > 0 &&
    subtitle.toLowerCase() !== item.title.trim().toLowerCase() &&
    subtitle.toLowerCase() !== cleanedSnippet.toLowerCase();
  const body = cleanedSnippet || (showSubtitle ? "" : subtitle);
  return (
    <article className="cw-doc">
      <h2 className="cw-h">{item.title}</h2>
      {showSubtitle && <p className="cw-meta">{subtitle}</p>}
      {body && <HighlightedProse text={body} query={props.searchText} />}
    </article>
  );
}

function NotificationReadingDoc(props: {
  readonly item: WorkbenchNotificationItem;
}): ReactElement {
  const { item } = props;
  return (
    <article className="cw-doc">
      <h2 className="cw-h">{item.title}</h2>
      <p className="cw-prose">{item.notification.summary}</p>
    </article>
  );
}

function PaneReadingContent(
  props: WorkbenchPaneProps & {
    readonly targetApiBase: string;
    readonly theme: PageTheme;
  },
): ReactElement | null {
  const { item } = props;
  if (!item) {
    if (props.hasVisibleItems === false) return null;
    return (
      <div className="cw-pane-empty">Select an item to read or reply.</div>
    );
  }
  if (item.kind === "thread") {
    const live = resolveWorkbenchThreadLiveMeta({
      item,
      artifactId: props.artifactId,
      feedbackStatus: props.feedbackStatus,
      feedbackRuns: props.feedbackRuns,
      localThreads: props.localThreads,
    });
    return (
      <ThreadReadingDoc
        item={item}
        targetApiBase={props.targetApiBase}
        theme={props.theme}
        pending={props.pendingForItem}
        statusText={live.statusText}
        acknowledgedMessageId={live.acknowledgedMessageId}
        onPickOption={props.onPickOption}
        onReaction={(id, emoji) => props.onReaction(item, id, emoji)}
        onRetrySend={props.onRetrySend}
        onPreviewAttachment={(att) => props.onPreviewAttachment(att, false)}
      />
    );
  }
  if (item.kind === "note") {
    return (
      <NoteReadingDoc
        item={item}
        targetApiBase={props.targetApiBase}
        searchText={props.searchText}
        onPreviewAttachment={(att) => props.onPreviewAttachment(att, false)}
      />
    );
  }
  if (item.kind === "page") {
    const showVersions = !item.isCurrent || !props.hideRevisionFooter;
    if (isOriginRelativeHref(item.href)) {
      return (
        <>
          <WorkbenchPagePreview
            href={item.href}
            title={item.title}
            theme={props.theme}
            searchText={props.searchText}
            snippet={cleanPagePreviewSnippet(item.snippet, item.title)}
            onReturnToSearch={props.onReturnToSearch}
          />
          {showVersions && (
            <div className="cw-preview-versions-ft">
              <PageVersions key={item.key} {...props} item={item} />
            </div>
          )}
        </>
      );
    }
    return (
      <>
        <PageReadingDoc item={item} searchText={props.searchText} />
        {showVersions && <PageVersions key={item.key} {...props} item={item} />}
      </>
    );
  }
  return <NotificationReadingDoc item={item} />;
}

function useWorkbenchAutoScroll(options: {
  scrollRef: RefObject<HTMLDivElement | null>;
  itemKey: string;
  scrollToBottom: boolean;
  visible: boolean;
}): void {
  const { scrollRef, itemKey, scrollToBottom, visible } = options;
  const pinnedBottomRef = useRef(scrollToBottom);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !itemKey || !visible) return undefined;
    pinnedBottomRef.current = scrollToBottom;
    const apply = (): void => {
      el.scrollTop = scrollToBottom ? el.scrollHeight : 0;
    };
    apply();
    const rafId = window.requestAnimationFrame(apply);
    return (): void => {
      window.cancelAnimationFrame(rafId);
    };
  }, [scrollRef, itemKey, scrollToBottom, visible]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    let prevHeight = el.clientHeight;
    const onScroll = (): void => {
      const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
      pinnedBottomRef.current = gap <= 32;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        const nextHeight = el.clientHeight;
        if (nextHeight < prevHeight && pinnedBottomRef.current) {
          el.scrollTop = el.scrollHeight;
        }
        prevHeight = nextHeight;
      });
      observer.observe(el);
    }
    return (): void => {
      el.removeEventListener("scroll", onScroll);
      observer?.disconnect();
    };
  }, [scrollRef]);
}

function buildThreadScrollKey(
  threadItem: WorkbenchThreadItem,
  visiblePendingCount: number,
  live: {
    readonly statusText?: string;
    readonly acknowledgedMessageId?: string;
  },
): string {
  const totalCount = threadItem.messages.length + visiblePendingCount;
  return `${threadItem.key}:${totalCount}:${live.statusText ?? ""}:${live.acknowledgedMessageId ?? ""}`;
}

function derivePaneState(props: WorkbenchPaneProps): {
  itemKey: string;
  scrollToBottom: boolean;
  showComposer: boolean;
  targetApiBase: string;
} {
  const item = props.item;
  if (item?.kind !== "thread") {
    return {
      itemKey: item?.key ?? "",
      scrollToBottom: props.pendingForItem.length > 0,
      showComposer: false,
      targetApiBase: props.apiBase,
    };
  }
  const visiblePendingCount = filterUndeliveredPending(
    item.messages,
    props.pendingForItem,
  ).length;
  const live = resolveWorkbenchThreadLiveMeta({
    item,
    artifactId: props.artifactId,
    feedbackStatus: props.feedbackStatus,
    localThreads: props.localThreads,
  });
  return {
    itemKey: buildThreadScrollKey(item, visiblePendingCount, live),
    scrollToBottom:
      props.pendingForItem.length > 0 ||
      Boolean(live.statusText) ||
      item.messages.length > 1,
    showComposer: !item.resolved,
    targetApiBase: resolveTargetApiBase(props.apiBase, item.targetId),
  };
}

export function WorkbenchPane(props: WorkbenchPaneProps): ReactElement {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [theme, setTheme] = useState<PageTheme>(detectDocumentTheme);
  useEffect(() => subscribeDocumentTheme(setTheme), []);
  const { itemKey, scrollToBottom, showComposer, targetApiBase } =
    derivePaneState(props);
  useWorkbenchAutoScroll({
    scrollRef,
    itemKey,
    scrollToBottom,
    visible: props.visible ?? true,
  });
  const { paneRef, onReturnToSearch } = props;

  useEffect(() => {
    const pane = paneRef.current;
    if (!pane || !onReturnToSearch) return undefined;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.isComposing || !isPaneReturnSearchKey(ev)) return;
      ev.preventDefault();
      ev.stopPropagation();
      ev.stopImmediatePropagation();
      onReturnToSearch();
    };
    pane.addEventListener("keydown", onKeyDown);
    return (): void => {
      pane.removeEventListener("keydown", onKeyDown);
    };
  }, [paneRef, onReturnToSearch]);

  return (
    <section
      ref={props.paneRef}
      className="cw-pane"
      aria-label="Reading pane"
      tabIndex={-1}
    >
      {props.item && (
        <div className="cw-pane-bar">
          {props.item.kind === "thread" && props.item.resolved && (
            <span className="cw-resolved">
              <Check size={13} />
              Resolved
            </span>
          )}
          <PaneMetaBar
            item={props.item}
            scopedNamespace={props.scopedNamespace}
          />
          <WorkbenchPaneActions
            item={props.item}
            navigates={props.openNavigates}
            onOpenItem={props.onOpenItem}
            onResolveThread={props.onResolveThread}
            onDeleteNote={props.onDeleteNote}
            onTogglePin={props.onTogglePin}
          />
        </div>
      )}
      <div
        ref={scrollRef}
        className={
          props.item?.kind === "page" && isOriginRelativeHref(props.item.href)
            ? "cw-scroll is-live-preview"
            : "cw-scroll"
        }
      >
        <PaneReadingContent
          {...props}
          targetApiBase={targetApiBase}
          theme={theme}
        />
      </div>
      {props.undoDelete && (
        <output className="cw-toast">
          <span>Note {props.undoDelete.noteNumber} deleted</span>
          <button type="button" onClick={props.undoDelete.undo}>
            Undo
          </button>
        </output>
      )}
      {showComposer && (
        <WorkbenchReplyForm
          composerRef={props.composerRef}
          draft={props.draft}
          attachments={props.attachments}
          targetApiBase={targetApiBase}
          uploading={props.uploading}
          uploadError={props.uploadError}
          onDraftChange={props.onDraftChange}
          onUploadFiles={props.onUploadFiles}
          onRemoveAttachment={props.onRemoveAttachment}
          onPreviewAttachment={props.onPreviewAttachment}
          onEditDrawing={props.onEditDrawing}
          onOpenDraw={props.onOpenDraw}
          onSubmit={props.onSubmitReply}
        />
      )}
    </section>
  );
}
