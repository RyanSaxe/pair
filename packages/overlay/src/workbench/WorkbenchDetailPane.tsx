import { type ReactElement, type RefObject, useRef } from "react";
import type { FeedbackState } from "@ryansaxe/pair-protocol/overlay-types";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import { Check, RotateCcw } from "lucide-react";
import { Composer } from "../components/Composer.tsx";
import { Fold } from "../components/OverlayControls.tsx";
import {
  isPureAckMessage,
  isWakeDeliveryFailed,
  MessageAckBadge,
  resolveVisibleStatusText,
  ThreadMessageRow,
  ThreadNewReplyPill,
  ThreadQuickPicks,
} from "../components/ThreadMessages.tsx";
import {
  ThreadHistoryLoader,
  WorkbenchThreadFooter,
} from "../components/ThreadStatusViews.tsx";
import { useOverlayPrefsLive } from "../dock/dockMachine.ts";
import { useThreadHistory } from "../hooks/useThreadHistory.ts";
import { useThreadLiveMotion } from "../hooks/threadMotion.ts";
import {
  useDocumentThemeState,
  useDomSearchMatchStepper,
} from "../hooks/useWorkbenchLifecycle.ts";
import { type LiveClockSnapshot, useLiveClock } from "../state/liveClock.ts";
import { resolveStaleRunMinutes } from "../state/runStatus.ts";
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
  isStalledWaitingItem,
  resolveWaitingLastActivityMs,
} from "./workbenchItems.ts";
import {
  resolveActiveThreadOptions,
  type PendingWorkbenchReply,
  type WorkbenchMessage,
  type WorkbenchThreadItem,
} from "./workbenchModel.ts";
import { WorkbenchPaneHeader } from "./WorkbenchPaneHeader.tsx";
import { WorkbenchPaneFindBar } from "./WorkbenchSearchBar.tsx";
import {
  NoteReadingDoc,
  NotificationReadingDoc,
  PageLivePreview,
  UpdatesList,
} from "./WorkbenchReadingDocs.tsx";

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
    runs,
    fallbackSteps: item.activeRunSteps,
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

function resolveThreadStalledSinceMs(opts: {
  readonly item: WorkbenchThreadItem;
  readonly live: ThreadLiveState;
  readonly feedback: FeedbackState;
  readonly staleRunMinutes: number;
  readonly clock: LiveClockSnapshot;
}): number | undefined {
  if (
    !opts.clock.staleAllowed ||
    opts.live.unsent.length > 0 ||
    opts.live.undelivered ||
    opts.live.runError
  ) {
    return undefined;
  }
  return isStalledWaitingItem(opts.item, {
    feedback: opts.feedback,
    staleRunMinutes: resolveStaleRunMinutes(opts.staleRunMinutes, opts.clock),
    nowMs: opts.clock.nowMs,
    staleAllowed: opts.clock.staleAllowed,
  })
    ? resolveWaitingLastActivityMs(opts.item, opts.feedback)
    : undefined;
}

function ThreadFooter(props: {
  readonly item: WorkbenchThreadItem;
  readonly live: ThreadLiveState;
}): ReactElement | null {
  const { item, live } = props;
  const { feedback, onRetryWake, onPingRun } = useWorkbenchContext().props;
  const { staleRunMinutes } = useOverlayPrefsLive();
  const clock = useLiveClock();
  const lastMsg = item.messages.at(-1);
  const lastAuthor = live.unsent.length > 0 ? "reviewer" : lastMsg?.author;
  const stalledSinceMs = resolveThreadStalledSinceMs({
    item,
    live,
    feedback,
    staleRunMinutes,
    clock,
  });
  return (
    <WorkbenchThreadFooter
      threadId={item.threadId}
      targetId={item.targetId}
      lastMessageId={lastMsg?.id}
      lastAuthor={lastAuthor}
      undelivered={
        live.undelivered?.delivery
          ? { id: live.undelivered.id, delivery: live.undelivered.delivery }
          : undefined
      }
      runError={live.runError}
      deliveryStage={live.deliveryStage}
      stalledSinceMs={stalledSinceMs}
      onRetryWake={onRetryWake}
      onPingRun={onPingRun}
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

function ThreadReadingDoc(props: {
  readonly item: WorkbenchThreadItem;
  readonly live: ThreadLiveState;
  readonly conversation: readonly WorkbenchMessage[];
  readonly loadingOlder: boolean;
  readonly apiBase: string;
  readonly theme: PageTheme;
}): ReactElement {
  const { item, live, conversation, loadingOlder } = props;
  const { model, handlers } = useWorkbenchContext();
  const { pending } = model.active;
  const isAsk = item.typeLabel === "Ask";
  const opening = findOpening(item);
  const activeOptions = resolveActiveThreadOptions({
    resolved: item.resolved,
    options: item.options,
    messages: item.messages,
    hasOlderMessages: item.hasOlderMessages,
    hasPendingReply: pending.some((entry) => entry.status !== "failed"),
  });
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
        options={activeOptions}
        answeredOptionId={null}
        className="cw-picks"
        onPick={handlers.pickOption}
      />
      <div className="cw-thread ov-col ov-gap-4">
        <ThreadHistoryLoader loading={loadingOlder} />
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

function PaneContent(props: {
  readonly live: ThreadLiveState | null;
  readonly conversation: readonly WorkbenchMessage[];
  readonly loadingOlder: boolean;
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
        conversation={props.conversation}
        loadingOlder={props.loadingOlder}
        apiBase={props.apiBase}
        theme={props.theme}
      />
    );
  } else if (item.kind === "note") {
    body = <NoteReadingDoc item={item} />;
  } else if (item.kind === "notification") {
    body = <NotificationReadingDoc item={item} />;
  }
  return body ? <div key={item.key}>{body}</div> : null;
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

function usePaneThreadHistory(pane: ReturnType<typeof derivePane>) {
  const { thread, apiBase } = pane;
  const opening = thread ? findOpening(thread) : null;
  const history = useThreadHistory({
    apiBase,
    threadId: thread?.threadId ?? "",
    baseMessages: thread?.messages ?? [],
    hasOlderFromServer: Boolean(thread?.hasOlderMessages),
    excludeMessageId: opening?.id,
  });
  const motionMessages = thread
    ? [
        ...history.messages,
        ...pane.motionMessages.slice(thread.messages.length),
      ]
    : pane.motionMessages;
  return { history, motionMessages };
}

export function WorkbenchDetailPaneContent(refs: {
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
}): ReactElement {
  const ctx = useWorkbenchContext();
  const { props, model, handlers } = ctx;
  const { selected: item } = model;
  const { searchText } = model.data.parsedQuery;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const theme = useDocumentThemeState();
  const pane = derivePane(ctx);
  const { itemKey, isPreview, thread, live, apiBase } = pane;
  const { history, motionMessages } = usePaneThreadHistory(pane);
  const isThread = Boolean(thread);

  const threadMotion = useThreadLiveMotion({
    scrollRef,
    threadKey: itemKey ? `${props.openKey}:${itemKey}` : "",
    messages: motionMessages,
    pendingCount: pane.unsentCount,
    statusText: live?.statusText,
    visible: ctx.paneVisible,
    scrollToBottomOnOpen: pane.opensAtLatest && !searchText,
    hasOlder: history.hasOlder,
    loadingOlder: history.loadingOlder,
    loadFailed: history.loadFailed,
    onLoadOlder: history.loadOlder,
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

  return (
    <div className="cw-pane-body ov-col ov-min0">
      {item && <WorkbenchPaneHeader item={item} />}
      <WorkbenchPaneFindBar />
      <div
        ref={scrollRef}
        className={`cw-scroll ov-scroll${isPreview ? " is-live-preview" : ""}${isThread ? " is-thread" : ""}`}
      >
        <div className="cw-scroll-track">
          <PaneContent
            live={live}
            conversation={history.messages}
            loadingOlder={history.loadingOlder}
            apiBase={apiBase}
            theme={theme}
          />
        </div>
      </div>
      <ThreadNewReplyPill
        visible={threadMotion.hasNewBelow}
        onClick={threadMotion.jumpToLatest}
      />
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
