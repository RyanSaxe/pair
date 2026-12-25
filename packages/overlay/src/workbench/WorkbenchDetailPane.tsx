import { type ReactElement, type RefObject, useRef } from "react";
import type { FeedbackState } from "@ryansaxe/pair-protocol/overlay-types";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import {
  hasFollowUpAfterAnswer,
  isPureAckMessage,
  isWakeDeliveryFailed,
  MessageAckBadge,
  resolveVisibleStatusText,
  ThreadMessageRow,
  ThreadQuickPicks,
  ThreadRunErrorRow,
  ThreadWorkingRow,
  WakeDeliveryBanner,
  ThreadNewReplyPill,
} from "../components/ThreadMessages.tsx";
import { stableItemKey } from "../store/overlayStore.ts";
import {
  activeThreadError,
  activeThreadStatus,
} from "../store/optimisticFeedback.ts";
import {
  useWorkbenchContext,
  type WorkbenchContextValue,
} from "./useCommandSheet.ts";
import {
  type PendingWorkbenchReply,
  type WorkbenchMessage,
  type WorkbenchThreadItem,
  cleanPagePreviewSnippet,
  type WorkbenchNoteItem,
  type WorkbenchPageItem,
} from "./workbenchModel.ts";
import { Sparkles } from "lucide-react";
import { AttachmentStrip } from "../components/AttachmentStrip.tsx";
import { Composer } from "../components/Composer.tsx";
import { useThreadLiveMotion } from "../hooks/threadMotion.ts";
import {
  useDocumentThemeState,
  useDomSearchMatchStepper,
  useLivePagePreview,
  usePaneReturnKey,
} from "../hooks/useWorkbenchLifecycle.ts";
import { flagAttr } from "../lib/dom.ts";
import { renderBlockMarkdown } from "../lib/markdown.tsx";
import { resolveTargetApiBase } from "../transport.ts";
import { WorkbenchPaneHeader, UndoToast } from "./WorkbenchPaneHeader.tsx";

const DELIVERED_WINDOW_MS = 15_000;

/** The hub can echo a reply back before its own request settles. */
function isAlreadyDelivered(
  messages: readonly WorkbenchMessage[],
  entry: PendingWorkbenchReply,
): boolean {
  if (entry.status !== "sending") return false;
  return messages.slice(-4).some((msg) => {
    if (msg.author !== "reviewer") return false;
    if (msg.markdown.trim() !== entry.text.trim()) return false;
    const gapMs = Date.parse(msg.createdAt) - Date.parse(entry.createdAt);
    return Number.isNaN(gapMs) || Math.abs(gapMs) <= DELIVERED_WINDOW_MS;
  });
}

interface ThreadLiveState {
  readonly statusText?: string;
  readonly runError?: string;
  readonly unsent: readonly PendingWorkbenchReply[];
  /** Set once the agent has the reviewer's last message. */
  readonly isAcknowledged: boolean;
  /** The reviewer's last message, when it never reached the agent. */
  readonly undelivered?: WorkbenchMessage;
}

function deriveThreadLiveState(
  item: WorkbenchThreadItem,
  feedback: FeedbackState,
  pending: readonly PendingWorkbenchReply[],
): ThreadLiveState {
  const { artifactId, status, runs, threads } = feedback;
  const local = threads.find((t) => t.id === item.threadId);
  const statusText = local
    ? activeThreadStatus({ kind: "thread", thread: local }, status, {
        artifactId,
        runs,
      })
    : item.activeStatusText;
  const runError = local
    ? activeThreadError({ kind: "thread", thread: local }, status, {
        artifactId,
        runs,
      })
    : undefined;
  const unsent = pending.filter(
    (entry) => !isAlreadyDelivered(item.messages, entry),
  );
  const last = unsent.length === 0 ? item.messages.at(-1) : undefined;
  const isAcknowledged =
    last?.author === "reviewer" && last.id === item.acknowledgedMessageId;
  return {
    statusText: resolveVisibleStatusText(item.messages, statusText),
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
  const { undelivered } = live;
  if (undelivered?.delivery) {
    return (
      <WakeDeliveryBanner
        receipt={undelivered.delivery}
        retryTarget={{
          targetKind: "thread",
          targetId: item.threadId,
          messageId: undelivered.id,
          artifactId: item.targetId,
        }}
        onRetryWake={onRetryWake}
      />
    );
  }
  if (live.runError) {
    return <ThreadRunErrorRow message={live.runError} />;
  }
  if (live.statusText) {
    return (
      <ThreadWorkingRow
        statusText={live.statusText}
        rowClassName="cw-msg ov-msg is-agent"
        whoClassName="cw-msg-who ov-who"
        iconClassName="cw-agent-ic"
      />
    );
  }
  return live.isAcknowledged ? (
    <div className="msg-foot ov-row ov-fg-3 ov-gap-8">
      <MessageAckBadge label="Sent to agent" />
    </div>
  ) : null;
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
            key={entry.id}
            msg={{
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

function PaneContent(props: {
  readonly live: ThreadLiveState | null;
  readonly apiBase: string;
  readonly theme: PageTheme;
}): ReactElement | null {
  const { live, apiBase, theme } = props;
  const { selected: item, visibleItems } = useWorkbenchContext().model;
  if (!item) {
    return visibleItems.length === 0 ? null : (
      <div className="cw-pane-empty ov-fg-3">
        Select an item to read or reply.
      </div>
    );
  }
  switch (item.kind) {
    case "thread":
      return (
        live && (
          <ThreadReadingDoc
            item={item}
            live={live}
            apiBase={apiBase}
            theme={theme}
          />
        )
      );
    case "note":
      return <NoteReadingDoc item={item} />;
    case "page":
      return <PageLivePreview item={item} theme={theme} />;
    case "notification":
      return (
        <article className="">
          <h2 className="cw-h ov-fg">{item.title}</h2>
          <p className="cw-prose ov-fg">{item.notification.summary}</p>
        </article>
      );
    default:
      return null;
  }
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

/** What the pane shows, scrolls to, and searches for the selected item. */
function derivePane({ props, model }: WorkbenchContextValue) {
  const { selected: item, active } = model;
  const base = {
    itemKey: item?.key ?? "",
    isPreview: item?.kind === "page",
    thread: null,
    live: null,
    messages: [],
    unsentCount: 0,
    opensAtLatest: false,
    apiBase: props.apiBase,
  };
  if (item?.kind !== "thread") return base;
  const { messages } = item;
  const live = deriveThreadLiveState(item, props.feedback, active.pending);
  return {
    ...base,
    thread: item,
    live,
    messages,
    unsentCount: live.unsent.length,
    opensAtLatest: active.pending.length > 0 || messages.length > 1,
    apiBase: resolveTargetApiBase(props.apiBase, item.targetId),
  };
}

export function WorkbenchDetailPane(refs: {
  readonly paneRef: RefObject<HTMLElement | null>;
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
  readonly narrowHidden?: boolean;
}): ReactElement {
  const ctx = useWorkbenchContext();
  const { props, model, handlers } = ctx;
  const { selected: item } = model;
  const { undoDelete } = props;
  const { searchText } = model.data.parsedQuery;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const theme = useDocumentThemeState();
  const pane = derivePane(ctx);
  const { itemKey, isPreview, thread, live, messages, apiBase } = pane;

  const threadMotion = useThreadLiveMotion({
    scrollRef,
    threadKey: itemKey,
    messages,
    pendingCount: pane.unsentCount,
    statusText: live?.statusText,
    visible: ctx.paneVisible,
    scrollToBottomOnOpen: pane.opensAtLatest && !searchText,
  });
  useDomSearchMatchStepper({
    scrollRef,
    enabled: !isPreview && item !== null,
    itemKey,
    query: searchText,
    contentVersion: messages.length + pane.unsentCount,
    matchStep: model.state.matchStep,
    onMatchStateChange: handlers.reportMatches,
  });
  usePaneReturnKey(refs.paneRef, handlers.focusSearch);

  const hidden = Boolean(refs.narrowHidden);
  return (
    <section
      ref={refs.paneRef}
      className="cw-pane ov-col ov-min0"
      aria-label="Reading pane"
      aria-hidden={flagAttr(hidden)}
      inert={hidden}
      tabIndex={-1}
    >
      {item && <WorkbenchPaneHeader item={item} />}
      <div
        ref={scrollRef}
        className={
          isPreview
            ? "cw-scroll ov-scroll is-live-preview"
            : "cw-scroll ov-scroll"
        }
      >
        <PaneContent live={live} apiBase={apiBase} theme={theme} />
      </div>
      <ThreadNewReplyPill
        visible={threadMotion.hasNewBelow}
        onClick={threadMotion.jumpToLatest}
      />
      {undoDelete && (
        <UndoToast
          label={`Note ${undoDelete.noteNumber} deleted`}
          onUndo={() => {
            undoDelete.undo();
            handlers.focusSearchHome();
          }}
        />
      )}
      {thread && !thread.resolved && (
        <PaneReplyBox
          itemKey={thread.key}
          apiBase={apiBase}
          composerRef={refs.composerRef}
        />
      )}
    </section>
  );
}
