import { type ReactElement, type RefObject, useRef } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type { FeedbackState } from "@ryansaxe/pair-protocol/overlay-types";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import { Check, RotateCcw, Sparkles } from "lucide-react";
import { AttachmentStrip } from "../components/AttachmentStrip.tsx";
import { Composer } from "../components/Composer.tsx";
import { Fold } from "../components/OverlayControls.tsx";
import {
  hasFollowUpAfterAnswer,
  isPureAckMessage,
  isWakeDeliveryFailed,
  MessageAckBadge,
  resolveVisibleStatusText,
  ThreadMessageRow,
  ThreadNewReplyPill,
  ThreadQuickPicks,
} from "../components/ThreadMessages.tsx";
import { WorkbenchThreadFooter } from "../components/ThreadStatusViews.tsx";
import { useThreadLiveMotion } from "../hooks/threadMotion.ts";
import {
  useDocumentThemeState,
  useDomSearchMatchStepper,
  useLivePagePreview,
  useReplyFrameReadinessVersion,
} from "../hooks/useWorkbenchLifecycle.ts";
import { renderBlockMarkdown } from "../lib/markdown.tsx";
import {
  activeThreadError,
  activeThreadStatus,
  resolveThreadDeliveryStage,
  type ThreadDeliveryStage,
} from "../store/optimisticFeedback.ts";
import {
  aliasItemKey,
  resolveAliasedId,
  stableItemKey,
} from "../store/overlayStore.ts";
import { resolveTargetApiBase } from "../transport.ts";
import {
  useWorkbenchContext,
  type WorkbenchContextValue,
} from "./useCommandSheet.ts";
import {
  formatShortAge,
  type PendingWorkbenchReply,
  type WorkbenchMessage,
  type WorkbenchNoteItem,
  type WorkbenchNotificationItem,
  type WorkbenchPageItem,
  type WorkbenchThreadItem,
} from "./workbenchModel.ts";
import {
  cleanPagePreviewSnippet,
  UndoToast,
  WorkbenchPaneHeader,
} from "./WorkbenchPaneHeader.tsx";

const DELIVERED_WINDOW_MS = 15_000;
const recentSentReplies = new Map<string, PendingWorkbenchReply>();

function matchesDeliveredReply(
  msg: WorkbenchMessage,
  entry: PendingWorkbenchReply,
): boolean {
  if (msg.author !== "reviewer" || msg.markdown.trim() !== entry.text.trim()) {
    return false;
  }
  const gapMs = Date.parse(msg.createdAt) - Date.parse(entry.createdAt);
  return Number.isNaN(gapMs) || Math.abs(gapMs) <= DELIVERED_WINDOW_MS;
}

function rememberPendingReplies(
  pending: readonly PendingWorkbenchReply[],
): void {
  for (const entry of pending) {
    if (entry.status === "sending") recentSentReplies.set(entry.id, entry);
  }
  while (recentSentReplies.size > 16) {
    const oldest = recentSentReplies.keys().next().value;
    if (oldest) recentSentReplies.delete(oldest);
  }
}

/** Keeps optimistic and echoed reply identities aligned so arrival motion does not replay. */
function reconcileDeliveredAliases(
  item: WorkbenchThreadItem,
  pending: readonly PendingWorkbenchReply[],
): void {
  rememberPendingReplies(pending);
  const tail = item.messages.slice(-4);
  if (tail.length === 0) return;
  const claimed = new Set<string>();
  for (const entry of recentSentReplies.values()) {
    if (entry.targetId !== item.targetId || entry.threadId !== item.threadId) {
      continue;
    }
    const existing = resolveAliasedId(entry.id);
    if (existing !== entry.id) {
      claimed.add(existing);
      continue;
    }
    const match = tail.find(
      (msg) => !claimed.has(msg.id) && matchesDeliveredReply(msg, entry),
    );
    if (match) {
      claimed.add(match.id);
      aliasItemKey(entry.id, match.id);
    }
  }
}

/** The hub can echo a reply back before its own request settles. */
const isAlreadyDelivered = (
  messages: readonly WorkbenchMessage[],
  entry: PendingWorkbenchReply,
): boolean => {
  const aliased = resolveAliasedId(entry.id);
  return (
    entry.status === "sending" &&
    aliased !== entry.id &&
    messages.some((msg) => msg.id === aliased)
  );
};

interface ThreadLiveState {
  readonly statusText?: string;
  readonly deliveryStage: ThreadDeliveryStage | null;
  readonly runError?: string;
  readonly unsent: readonly PendingWorkbenchReply[];
  readonly isAcknowledged: boolean;
  readonly undelivered?: WorkbenchMessage;
}

function deriveThreadLiveState(
  item: WorkbenchThreadItem,
  feedback: FeedbackState,
  pending: readonly PendingWorkbenchReply[],
): ThreadLiveState {
  const { artifactId, status, runs, threads } = feedback;
  const local = threads.find((t) => t.id === item.threadId);
  const env = { artifactId, runs };
  const target = local ? { kind: "thread" as const, thread: local } : null;
  const statusText = target
    ? activeThreadStatus(target, status, env)
    : item.activeStatusText;
  const runError = target ? activeThreadError(target, status, env) : undefined;
  reconcileDeliveredAliases(item, pending);
  const unsent = pending.filter((e) => !isAlreadyDelivered(item.messages, e));
  const lastPending = unsent.findLast((e) => e.status === "sending");
  const last = unsent.length === 0 ? item.messages.at(-1) : undefined;
  const isAcknowledged =
    last?.author === "reviewer" && last.id === item.acknowledgedMessageId;
  const deliveryStage = resolveThreadDeliveryStage({
    threadId: item.threadId,
    messages: item.messages,
    hasPendingReply: Boolean(lastPending),
    pendingCreatedAt: lastPending?.createdAt,
    acknowledgedMessageId: item.acknowledgedMessageId,
    statusText,
    runError,
  });
  return {
    statusText: resolveVisibleStatusText(item.messages, statusText),
    deliveryStage,
    runError,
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
  const lastMsg = item.messages.at(-1);
  const lastAuthor = live.unsent.length > 0 ? "reviewer" : lastMsg?.author;
  return (
    <WorkbenchThreadFooter
      threadId={item.threadId}
      targetId={item.targetId}
      lastAuthor={lastAuthor}
      lastMessageId={lastMsg?.id}
      undelivered={
        live.undelivered?.delivery
          ? { id: live.undelivered.id, delivery: live.undelivered.delivery }
          : undefined
      }
      runError={live.runError}
      deliveryStage={live.deliveryStage}
      onRetryWake={onRetryWake}
    />
  );
}

/** A question is its own heading, so it leads only when it says more than that. */
function findOpening(item: WorkbenchThreadItem): WorkbenchMessage | undefined {
  const first = item.messages[0];
  const text = first?.markdown.trim();
  return item.typeLabel === "Ask" && text && text !== item.title.trim()
    ? first
    : undefined;
}

const StatusChip = ({
  label,
  review,
}: {
  readonly label: string;
  readonly review?: boolean;
}): ReactElement => (
  <span
    className="cw-status ov-fixed"
    data-attention={review ? "review" : undefined}
  >
    {label}
  </span>
);

/** Every explicitly linked update folded into this row, newest first. */
function UpdatesList(props: {
  readonly updates: readonly NotificationItem[];
}): ReactElement {
  const { props: sheet } = useWorkbenchContext();
  return (
    <ul className="cw-updates" aria-label="Updates">
      {props.updates.map((update) => (
        <li key={update.id} className="cw-update">
          <button
            type="button"
            className="cw-update-open ov-block"
            onClick={() => sheet.onJumpNotification(update)}
          >
            <span className="ov-row ov-gap-8">
              <span className="cw-update-t ov-truncate ov-fill ov-fg">
                {update.title}
              </span>
              {update.statusLabel && (
                <StatusChip
                  label={update.statusLabel}
                  review={update.attention === "review"}
                />
              )}
              <span className="cw-row-age ov-num ov-fg-3">
                {formatShortAge(update.createdAt)}
              </span>
            </span>
            <span className="cw-update-s ov-fg-2">{update.summary}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function ThreadReadingDoc(props: {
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
      {!hasFollowUpAfterAnswer(item.messages) && (
        <ThreadQuickPicks
          options={item.resolved ? [] : item.options}
          answeredOptionId={answered?.selectedOptionId ?? null}
          className="cw-picks"
          onPick={handlers.pickOption}
        />
      )}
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
            key={stableItemKey(entry.id)}
            msg={{
              id: entry.id,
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
      {item.updates.length > 0 && <UpdatesList updates={item.updates} />}
    </article>
  );
}

function NoteReadingDoc(props: {
  readonly item: WorkbenchNoteItem;
}): ReactElement {
  const { item } = props;
  const { props: sheet, handlers } = useWorkbenchContext();
  const { note, outcome, anchorQuote } = item;
  let heading: string | null = null;
  if (!note.text.trim()) heading = item.title;
  else if (note.anchor.kind === "page") heading = "General note";
  return (
    <article className="">
      {heading && <h2 className="cw-h ov-fg">{heading}</h2>}
      {anchorQuote && (
        <blockquote className="cw-quote ov-fg-2">{anchorQuote}</blockquote>
      )}
      <div className="cw-prose ov-fg">{renderBlockMarkdown(note.text)}</div>
      <AttachmentStrip
        attachments={note.attachments}
        apiBase={sheet.apiBase}
        className="atts ov-row ov-gap-8 cw-msg-atts"
        itemClassName="att ov-fixed att-open"
        fileIconSize={12}
        onPreviewAttachment={handlers.previewAttachment}
      />
      {outcome && (
        <div className="cw-msg ov-msg is-agent">
          <div className="cw-msg-who ov-who">
            <Sparkles size={12} className="cw-agent-ic" aria-hidden="true" />
            <b>Agent</b>
          </div>
          <div className="cw-msg-body">
            <div className="cw-prose ov-fg">
              {renderBlockMarkdown(outcome.text)}
            </div>
          </div>
        </div>
      )}
    </article>
  );
}

function PageLivePreview(props: {
  readonly item: WorkbenchPageItem;
  readonly theme: PageTheme;
}): ReactElement {
  const { item, theme } = props;
  const { model, handlers } = useWorkbenchContext();
  const preview = useLivePagePreview({
    href: model.active.pageVersion?.href ?? item.href,
    title: item.title,
    theme,
    searchText: model.data.parsedQuery.searchText,
    snippet: cleanPagePreviewSnippet(item.snippet, item.title),
    matchStep: model.state.matchStep,
    onMatchStateChange: handlers.reportMatches,
    onMoveList: handlers.moveList,
    onReturnToSearch: handlers.focusSearch,
  });
  return (
    <div
      className="cw-live-preview"
      data-loading={preview.loading ? "true" : undefined}
    >
      <div className="cw-preview-progress" aria-hidden={!preview.loading} />
      {preview.frames.map((frame) => {
        const isShown =
          frame.key === preview.shownKey && preview.loadedKeys.has(frame.key);
        return (
          <iframe
            key={frame.key}
            ref={(el) => preview.bindFrameRef(frame.key, el)}
            src={frame.src}
            title={`${frame.title} preview`}
            className="cw-live-preview-frame"
            data-active={isShown ? "true" : undefined}
            sandbox="allow-scripts"
            onLoad={() => preview.handleFrameLoad(frame.key)}
          />
        );
      })}
    </div>
  );
}

function NotificationReadingDoc(props: {
  readonly item: WorkbenchNotificationItem;
}): ReactElement {
  const { item } = props;
  const showSingleStatus =
    item.updates.length === 1 && item.notification.statusLabel;
  return (
    <article className="">
      <div className="cw-notif-hd ov-row ov-gap-8">
        <h2 className="cw-h ov-fg">{item.title}</h2>
        {showSingleStatus && (
          <StatusChip
            label={showSingleStatus}
            review={item.notification.attention === "review"}
          />
        )}
      </div>
      {item.updates.length > 1 ? (
        <UpdatesList updates={item.updates} />
      ) : (
        <p className="cw-prose ov-fg">{item.notification.summary}</p>
      )}
    </article>
  );
}

function PaneContent(props: {
  readonly live: ThreadLiveState | null;
  readonly apiBase: string;
  readonly theme: PageTheme;
}): ReactElement | null {
  const { selected: item, visibleItems } = useWorkbenchContext().model;
  if (!item) {
    return visibleItems.length === 0 ? null : (
      <div className="cw-pane-empty ov-fg-3">
        Select an item to read or reply.
      </div>
    );
  }
  if (item.kind === "page") {
    return <PageLivePreview item={item} theme={props.theme} />;
  }
  let body: ReactElement | null = null;
  if (item.kind === "thread" && props.live) {
    body = (
      <ThreadReadingDoc
        item={item}
        live={props.live}
        apiBase={props.apiBase}
        theme={props.theme}
      />
    );
  } else if (item.kind === "note") {
    body = <NoteReadingDoc item={item} />;
  } else if (item.kind === "notification") {
    body = <NotificationReadingDoc item={item} />;
  }
  return body ? (
    <div key={item.key} className="cw-view-fade">
      {body}
    </div>
  ) : null;
}

function PaneReplyBox(props: {
  readonly itemKey: string;
  readonly apiBase: string;
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
}): ReactElement {
  const { itemKey: key } = props;
  const { props: sheet, model, handlers } = useWorkbenchContext();
  const { uploadingCount, uploadError } = model.state;
  const { draft, attachments } = model.active;
  const { dispatch } = sheet.workbenchStore;
  return (
    <div className="cw-reply ov-col ov-fixed ov-gap-6">
      {(uploadingCount > 0 || uploadError) && (
        <div
          className={
            uploadError
              ? "cw-reply-status ov-fg-3 is-err"
              : "cw-reply-status ov-fg-3"
          }
        >
          {uploadError ?? "Uploading…"}
        </div>
      )}
      <Composer
        key={key}
        mode="ask"
        value={draft}
        placeholder="Reply…"
        submitLabel="Send reply"
        attachments={attachments}
        apiBase={props.apiBase}
        textareaRef={props.composerRef}
        disabled={uploadingCount > 0}
        focusOnOpen={false}
        onChange={(text) => dispatch({ type: "set_draft", key, text })}
        onSubmit={handlers.sendDraft}
        onUploadFiles={handlers.uploadFiles}
        onRemoveAttachment={(attachmentId) =>
          dispatch({ type: "remove_attachment", key, attachmentId })
        }
        onPreviewAttachment={(att) => handlers.previewAttachment(att, true)}
        onEditDrawing={handlers.editDrawing}
        onOpenDraw={handlers.openDraw}
      />
    </div>
  );
}

/** Smoothly cross-folds between the reply composer and resolved banner. */
function ThreadFooterRegion(props: {
  readonly thread: WorkbenchThreadItem;
  readonly apiBase: string;
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
}): ReactElement {
  const { handlers } = useWorkbenchContext();
  const { thread } = props;
  return (
    <div className="cw-footer-stack ov-fixed">
      <Fold
        className="cw-footer-fold"
        innerClassName="cw-footer-fold-inner"
        open={!thread.resolved}
      >
        <PaneReplyBox
          itemKey={thread.key}
          apiBase={props.apiBase}
          composerRef={props.composerRef}
        />
      </Fold>
      <Fold
        className="cw-footer-fold"
        innerClassName="cw-footer-fold-inner"
        open={thread.resolved}
      >
        <div className="cw-reply cw-resolved-footer ov-split ov-fixed ov-gap-8">
          <span className="cw-resolved">
            <Check size={14} aria-hidden="true" />
            Resolved
          </span>
          <button
            type="button"
            className="btn"
            onClick={() => handlers.resolveThread(thread)}
          >
            <RotateCcw size={13} aria-hidden="true" />
            <span>Reopen</span>
          </button>
        </div>
      </Fold>
    </div>
  );
}

interface MotionEntry {
  readonly id: string;
  readonly author: "reviewer" | "agent";
}

const EMPTY_MOTION: readonly MotionEntry[] = [];

/** What the pane shows, scrolls to, and searches for the selected item. */
function derivePane({ props, model }: WorkbenchContextValue) {
  const { selected: item, active } = model;
  const base = {
    itemKey: item?.key ?? "",
    isPreview: item?.kind === "page",
    thread: null,
    live: null,
    motionMessages: EMPTY_MOTION,
    unsentCount: 0,
    opensAtLatest: false,
    apiBase: props.apiBase,
  };
  if (item?.kind !== "thread") return base;
  const { messages } = item;
  const live = deriveThreadLiveState(item, props.feedback, active.pending);
  const pendingEntries: MotionEntry[] = live.unsent.map((e) => ({
    id: e.id,
    author: "reviewer",
  }));
  return {
    ...base,
    thread: item,
    live,
    motionMessages: pendingEntries.length
      ? [...messages, ...pendingEntries]
      : messages,
    unsentCount: live.unsent.length,
    opensAtLatest: active.pending.length > 0 || messages.length > 1,
    apiBase: resolveTargetApiBase(props.apiBase, item.targetId),
  };
}

export function WorkbenchDetailPaneContent(refs: {
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
}): ReactElement {
  const ctx = useWorkbenchContext();
  const { props, model, handlers } = ctx;
  const { selected: item } = model;
  const { undoDelete } = props;
  const { searchText } = model.data.parsedQuery;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const readyVersion = useReplyFrameReadinessVersion();
  const theme = useDocumentThemeState();
  const pane = derivePane(ctx);
  const { itemKey, isPreview, thread, live, motionMessages, apiBase } = pane;

  const threadMotion = useThreadLiveMotion({
    scrollRef,
    trackRef,
    threadKey: itemKey ? `${props.openKey}:${itemKey}` : "",
    messages: motionMessages,
    pendingCount: pane.unsentCount,
    statusText: live?.statusText,
    readyVersion,
    visible: ctx.paneVisible,
    scrollToBottomOnOpen: pane.opensAtLatest && !searchText,
  });
  useDomSearchMatchStepper({
    scrollRef,
    enabled: !isPreview && item !== null,
    itemKey,
    query: searchText,
    contentVersion: motionMessages.length,
    matchStep: model.state.matchStep,
    onMatchStateChange: handlers.reportMatches,
  });

  const undoToast = undoDelete
    ? {
        label: `Note ${undoDelete.noteNumber} deleted`,
        onUndo: () => {
          undoDelete.undo();
          handlers.focusSearchHome();
        },
      }
    : null;

  return (
    <div
      key={`detail-pane:${model.state.view}`}
      className="cw-pane-body ov-col ov-min0 cw-view-fade"
    >
      {item && <WorkbenchPaneHeader item={item} />}
      <div
        ref={scrollRef}
        className={`cw-scroll ov-scroll${isPreview ? " is-live-preview" : ""}`}
      >
        <div ref={trackRef}>
          <PaneContent live={live} apiBase={apiBase} theme={theme} />
        </div>
      </div>
      <ThreadNewReplyPill
        visible={threadMotion.hasNewBelow}
        onClick={threadMotion.jumpToLatest}
      />
      <UndoToast toast={undoToast} />
      {thread && (
        <ThreadFooterRegion
          key={thread.key}
          thread={thread}
          apiBase={apiBase}
          composerRef={refs.composerRef}
        />
      )}
    </div>
  );
}
