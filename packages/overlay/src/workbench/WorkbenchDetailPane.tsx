import { type ReactElement, type RefObject, useRef } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import { Search, Sparkles, X } from "lucide-react";
import { AttachmentStrip } from "../components/AttachmentStrip.tsx";
import { Composer } from "../components/Composer.tsx";
import { Fold } from "../components/OverlayControls.tsx";
import { ThreadActionBar } from "../components/ThreadActionBar.tsx";
import { ThreadConversation } from "../components/ThreadConversation.tsx";
import { ThreadNewReplyPill } from "../components/ThreadStatusViews.tsx";
import { useLivePagePreview } from "../hooks/useLivePagePreview.ts";
import {
  useDomSearchMatchStepper,
  useThreadLiveMotion,
} from "../hooks/threadScroll.ts";
import { renderBlockMarkdown } from "../lib/markdown.tsx";
import { useLiveClock } from "../state/liveClock.ts";
import { useOverlayPrefsLive } from "../state/overlayPrefs.ts";
import { needsThreadOfflineNotice } from "../state/runStatus.ts";
import { formatShortAge } from "../state/storeUtils.ts";
import {
  type ThreadHistoryView,
  useThreadHistoryState,
} from "../state/threadStore.ts";
import { useDocumentThemeState } from "../store/overlayTheme.ts";
import { resolveTargetApiBase } from "../transport.ts";
import { resolveHubLiveness } from "./hubModel.ts";
import {
  useWorkbenchContext,
  type WorkbenchContextValue,
} from "./useCommandSheet.ts";
import type {
  WorkbenchNoteItem,
  WorkbenchNotificationItem,
  WorkbenchPageItem,
  WorkbenchThreadItem,
} from "./workbenchModel.ts";
import {
  MatchStepButtons,
  resolveThreadStalledSinceMs,
} from "./workbenchRowActions.tsx";
import {
  cleanPagePreviewSnippet,
  deriveThreadLiveState,
  findOpeningMessage,
  type ThreadLiveState,
} from "./workbenchSnippets.ts";
import { WorkbenchPaneHeader } from "./WorkbenchPaneHeader.tsx";
import { keepSearchFocus } from "./workbenchStore.ts";

function WorkbenchPaneFindBar(): ReactElement {
  const { props: sheet, model, isNarrow, onStepMatch } = useWorkbenchContext();
  const { searchText } = model.data.parsedQuery;
  const { matchTotal, matchIndex } = model.state;
  const active = isNarrow && model.selected !== null && searchText !== "";
  return (
    <Fold
      className="cw-find-fold ov-fixed"
      innerClassName="cw-find-fold-inner"
      open={active}
    >
      <search
        className="cw-find-bar ov-split ov-min0 ov-gap-8"
        aria-label="In-item search matches"
      >
        <div className="cw-find-chip ov-inline ov-min0">
          <button
            type="button"
            className="cw-find-query ov-inline ov-min0 ov-gap-6"
            aria-label={`Search query ${searchText}, return to results`}
            onClick={() => sheet.workbenchStore.patch({ mobileView: "list" })}
          >
            <Search
              size={13}
              className="cw-find-ic ov-fixed"
              aria-hidden="true"
            />
            <span className="cw-find-term ov-truncate">{searchText}</span>
          </button>
          <button
            type="button"
            className="cw-find-clear ov-glyph ov-fg-3"
            aria-label="Clear search"
            onClick={() =>
              sheet.workbenchStore.dispatch({
                type: "set_query",
                query: "",
                caret: 0,
              })
            }
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
        <div
          className="cw-find-stepper ov-inline ov-fixed"
          aria-label="Search matches"
        >
          <span
            className="cw-find-count ov-num ov-nowrap ov-fg-3"
            aria-live="polite"
          >
            {matchTotal > 0 ? (
              <>
                <span className="ov-fg">{matchIndex + 1}</span>
                <span className="cw-match-sep-ch">/</span>
                <span>{matchTotal}</span>
              </>
            ) : (
              "0/0"
            )}
          </span>
          <span className="cw-match-div ov-fixed" aria-hidden="true" />
          <MatchStepButtons
            className="cw-find-btn ov-glyph ov-fg-2"
            iconSize={15}
            disabled={matchTotal <= 0 || !onStepMatch}
            onStep={onStepMatch}
          />
        </div>
      </search>
    </Fold>
  );
}

// ── Reading document renderers (updates, note, page preview, notification) ──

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

// ── Thread live view, reply footer & detail pane ──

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
      stalledSinceMs={resolveThreadStalledSinceMs({
        item,
        live,
        feedback: sheet.feedback,
        staleRunMinutes,
        clock,
      })}
      unsentReplies={live.unsent}
      workbenchLead={{
        isAsk: item.typeLabel === "Ask",
        title: item.title,
        anchorQuote: item.anchorQuote,
        opening: findOpeningMessage(item),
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

function resolveThreadTargetLiveness(
  thread: WorkbenchThreadItem,
  sheet: WorkbenchContextValue["props"],
  hubs: WorkbenchContextValue["model"]["hubs"]["all"],
): "live" | "offline" | "archived" | undefined {
  const hub = hubs.find((entry) => entry.artifactId === thread.targetId);
  const hubLiveness = hub ? resolveHubLiveness(hub) : undefined;
  return thread.targetId === sheet.artifactId
    ? (sheet.liveness ?? hubLiveness)
    : hubLiveness;
}

function ThreadFooterRegion(props: {
  readonly thread: WorkbenchThreadItem;
  readonly apiBase: string;
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
}): ReactElement {
  const { props: sheet, model, handlers } = useWorkbenchContext();
  const { thread } = props;
  const { uploadingCount, uploadError } = model.state;
  const { draft, attachments } = model.active;
  const { dispatch } = sheet.workbenchStore;
  const key = thread.key;
  const targetLiveness = resolveThreadTargetLiveness(
    thread,
    sheet,
    model.hubs.all,
  );
  const offlineAskNotice = needsThreadOfflineNotice(thread, targetLiveness);
  return (
    <div
      className="cw-reply thread-footer ov-col ov-fixed"
      data-resolved={thread.resolved ? "true" : undefined}
    >
      <Fold
        className="cw-footer-fold"
        innerClassName="cw-footer-fold-inner"
        open={!thread.resolved}
      >
        <div className="cw-reply-composer ov-col ov-gap-6">
          <Fold
            className="pop-notice-fold"
            innerClassName="pop-notice-fold-inner"
            open={offlineAskNotice}
          >
            <output
              className="pop-offline-note ov-row ov-fg-2 ov-gap-6"
              aria-live="polite"
            >
              <span className="status-dot" aria-hidden="true" />
              <span>
                No agent connected · Your question will be saved locally
              </span>
            </output>
          </Fold>
          <Composer
            key={key}
            mode="ask"
            value={draft}
            placeholder="Reply…"
            submitLabel="Send reply"
            attachments={attachments}
            apiBase={props.apiBase}
            textareaRef={props.composerRef}
            uploading={uploadingCount > 0}
            uploadError={uploadError}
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
      </Fold>
      <ThreadActionBar
        resolved={thread.resolved}
        includeInReview={thread.includeInReview}
        onToggleResolve={() => handlers.resolveThread(thread)}
        onToggleIncludeInReview={
          sheet.onToggleThreadInclude && !thread.isExternal
            ? () => handlers.toggleThreadInclude(thread)
            : undefined
        }
        onResolveMouseDown={keepSearchFocus}
      />
    </div>
  );
}

interface MotionEntry {
  readonly id: string;
  readonly author: "reviewer" | "agent";
}
const EMPTY_MOTION: readonly MotionEntry[] = [];

function derivePane({ props, model }: WorkbenchContextValue) {
  const { selected: item, active } = model;
  const base: {
    readonly itemKey: string;
    readonly isPreview: boolean;
    readonly thread: WorkbenchThreadItem | null;
    readonly live: ThreadLiveState | null;
    readonly motionMessages: readonly MotionEntry[];
    readonly unsentCount: number;
    readonly opensAtLatest: boolean;
    readonly apiBase: string;
  } = {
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
          excludeMessageId: findOpeningMessage(thread)?.id,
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
        className={`cw-scroll ov-scroll${isPreview ? " is-live-preview" : ""}${thread ? " is-thread" : ""}`}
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
