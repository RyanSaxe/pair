import { type ReactElement, type RefObject, useRef } from "react";
import type { FeedbackState } from "@ryansaxe/pair-protocol/overlay-types";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import { Check, RotateCcw } from "lucide-react";
import { Composer } from "../components/Composer.tsx";
import { Fold } from "../components/OverlayControls.tsx";
import { ThreadConversation } from "../components/ThreadConversation.tsx";
import { ThreadNewReplyPill } from "../components/ThreadStatusViews.tsx";
import { useOverlayPrefsLive } from "../dock/dockMachine.ts";
import { useThreadLiveMotion } from "../hooks/threadMotion.ts";
import {
  useDocumentThemeState,
  useDomSearchMatchStepper,
} from "../hooks/useWorkbenchLifecycle.ts";
import { type LiveClockSnapshot, useLiveClock } from "../state/liveClock.ts";
import {
  activeThreadError,
  activeThreadStatus,
  isWakeDeliveryFailed,
  resolveStaleRunMinutes,
  resolveVisibleStatusText,
} from "../state/runStatus.ts";
import {
  reconcileDeliveredReplyAliases,
  type ThreadHistoryView,
  useThreadHistoryState,
} from "../state/threadStore.ts";
import { resolveTargetApiBase } from "../transport.ts";
import {
  useWorkbenchContext,
  type WorkbenchContextValue,
} from "./useCommandSheet.ts";
import {
  isStalledWaitingItem,
  resolveWaitingLastActivityMs,
} from "./workbenchItems.ts";
import type {
  PendingWorkbenchReply,
  WorkbenchMessage,
  WorkbenchThreadItem,
} from "./workbenchModel.ts";
import { WorkbenchPaneHeader } from "./WorkbenchPaneHeader.tsx";
import { WorkbenchPaneFindBar } from "./WorkbenchSearchBar.tsx";
import {
  NoteReadingDoc,
  NotificationReadingDoc,
  PageLivePreview,
  UpdatesList,
} from "./WorkbenchReadingDocs.tsx";

interface ThreadLiveState {
  readonly rawStatusText?: string;
  readonly statusText?: string;
  readonly runError?: string;
  readonly unsent: readonly PendingWorkbenchReply[];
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
  const rawStatusText = target
    ? activeThreadStatus(target, status, env)
    : item.activeStatusText;
  const runError = target ? activeThreadError(target, status, env) : undefined;
  const unsent = reconcileDeliveredReplyAliases({
    targetId: item.targetId,
    threadId: item.threadId,
    messages: item.messages,
    pending,
  });
  const last = unsent.length === 0 ? item.messages.at(-1) : undefined;
  const isAcknowledged =
    last?.author === "reviewer" && last.id === item.acknowledgedMessageId;
  return {
    rawStatusText,
    statusText: resolveVisibleStatusText(item.messages, rawStatusText),
    runError,
    unsent,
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

/** A question is its own heading, so it leads only when it says more than that. */
function findOpening(item: WorkbenchThreadItem): WorkbenchMessage | undefined {
  const first = item.messages[0];
  const text = first?.markdown.trim();
  return item.typeLabel === "Ask" && text && text !== item.title.trim()
    ? first
    : undefined;
}

function WorkbenchThreadView(props: {
  readonly item: WorkbenchThreadItem;
  readonly live: ThreadLiveState;
  readonly history: ThreadHistoryView;
  readonly apiBase: string;
  readonly theme: PageTheme;
}): ReactElement {
  const { item, live, history, apiBase, theme } = props;
  const { props: sheet, handlers } = useWorkbenchContext();
  const { staleRunMinutes } = useOverlayPrefsLive();
  const clock = useLiveClock();
  const stalledSinceMs = resolveThreadStalledSinceMs({
    item,
    live,
    feedback: sheet.feedback,
    staleRunMinutes,
    clock,
  });
  return (
    <ThreadConversation
      variant="workbench"
      targetId={item.targetId}
      threadId={item.threadId}
      messages={item.messages}
      externalHistory={history}
      hasOlderMessages={item.hasOlderMessages}
      resolved={item.resolved}
      options={item.options}
      acknowledgedMessageId={item.acknowledgedMessageId}
      statusText={live.rawStatusText}
      runs={sheet.feedback.runs}
      fallbackSteps={item.activeRunSteps}
      runError={live.runError}
      stalledSinceMs={stalledSinceMs}
      unsentReplies={live.unsent}
      workbenchLead={{
        isAsk: item.typeLabel === "Ask",
        title: item.title,
        anchorQuote: item.anchorQuote,
        opening: findOpening(item),
        afterConversation:
          item.updates.length > 0 ? (
            <UpdatesList updates={item.updates} />
          ) : undefined,
      }}
      apiBase={apiBase}
      theme={theme}
      onPickOption={handlers.pickOption}
      onReaction={handlers.toggleReaction}
      onPreviewAttachment={handlers.previewAttachment}
      onRetryWake={sheet.onRetryWake}
      onRetrySend={handlers.retryReply}
      onPingRun={sheet.onPingRun}
    />
  );
}

function PaneContent(props: {
  readonly live: ThreadLiveState | null;
  readonly history: ThreadHistoryView;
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
      <WorkbenchThreadView
        item={item}
        live={props.live}
        history={props.history}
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
  const history = useThreadHistoryState(
    thread
      ? {
          apiBase,
          targetId: thread.targetId,
          threadId: thread.threadId,
          baseMessages: thread.messages,
          hasOlderFromServer: Boolean(thread.hasOlderMessages),
          excludeMessageId: findOpening(thread)?.id,
        }
      : {
          apiBase,
          targetId: "",
          threadId: "",
          baseMessages: [],
          hasOlderFromServer: false,
        },
  );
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
            history={history}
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
