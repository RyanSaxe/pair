/**
 * Right live reading & reply pane of the Split Command Workbench (`.cw-pane`,
 * the ONLY `--raise` surface): editorial Ask/Thread view with bare numbered
 * quick-picks, conversation history, per-thread draft Composer, and warm
 * 3-frame 1:1 live page preview. Pure UI — zero `useEffect`.
 */
import type { ReactElement, RefObject } from "react";
import { useRef } from "react";
import { Sparkles } from "lucide-react";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import type {
  Attachment,
  DeliveryReceipt,
  FeedbackState,
  Thread,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import { AttachmentStrip } from "../components/AttachmentStrip.tsx";
import { Composer } from "../components/Composer.tsx";
import { HighlightedText } from "../components/OverlayControls.tsx";
import {
  isPureAckMessage,
  isWakeDeliveryFailed,
  MessageAckBadge,
  resolveVisibleStatusText,
  ThreadMessageRow,
  ThreadNewReplyPill,
  ThreadQuickPicks,
  ThreadWorkingRow,
  WakeDeliveryBanner,
} from "../components/ThreadMessages.tsx";
import {
  useThreadLiveMotion,
  type ThreadMotionEntry,
} from "../hooks/surfaceMotion.ts";
import {
  useDocumentThemeState,
  useDomSearchMatchStepper,
  useLivePagePreview,
  usePaneReturnKey,
} from "../hooks/useWorkbenchLifecycle.ts";
import { renderBlockMarkdown } from "../lib/markdown.tsx";
import { isOriginRelativeHref } from "../state/notifications.ts";
import { stableItemKey } from "../store/overlayStore.ts";
import { activeThreadStatus } from "../store/reviewHelpers.ts";
import { resolveTargetApiBase, type WakeRetryRequest } from "../transport.ts";
import {
  buildDrawOrigin,
  buildLightboxRequest,
  useWorkbenchContext,
  type WorkbenchContextValue,
} from "./useCommandSheet.ts";
import {
  cleanPagePreviewSnippet,
  type PendingWorkbenchReply,
  type WorkbenchMessage,
  type WorkbenchNoteItem,
  type WorkbenchNotificationItem,
  type WorkbenchPageItem,
  type WorkbenchThreadItem,
} from "./workbenchModel.ts";
import { WorkbenchPaneHeader } from "./WorkbenchPaneHeader.tsx";

function toThreadMessageModel(msg: WorkbenchMessage) {
  return {
    id: msg.id,
    author: msg.author,
    markdown: msg.text,
    html: msg.html,
    tsx: msg.tsx,
    reactions: msg.reactions,
    attachments: msg.attachments,
    sources: msg.sources,
    steps: msg.steps,
    delivery: msg.delivery,
    createdAt: msg.createdAt,
  };
}

function isPendingAlreadyDelivered(
  messages: readonly WorkbenchMessage[],
  entry: PendingWorkbenchReply,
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
    if (!msg || msg.author !== "reviewer" || msg.text.trim() !== needle) {
      continue;
    }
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
  pending: readonly PendingWorkbenchReply[],
): readonly PendingWorkbenchReply[] {
  if (pending.length === 0) return pending;
  const filtered = pending.filter(
    (e) => !isPendingAlreadyDelivered(messages, e),
  );
  return filtered.length === pending.length ? pending : filtered;
}

function resolveThreadLiveMeta(props: {
  readonly item: WorkbenchThreadItem;
  readonly artifactId?: string;
  readonly feedbackStatus?: FeedbackState["status"];
  readonly feedbackRuns?: FeedbackState["runs"];
  readonly localThreads?: readonly Thread[];
}): { readonly statusText?: string; readonly acknowledgedMessageId?: string } {
  const local = props.localThreads?.find((t) => t.id === props.item.threadId);
  const localStatus =
    local && props.artifactId
      ? activeThreadStatus(
          { kind: "thread", thread: local },
          props.feedbackStatus,
          {
            artifactId: props.artifactId,
            runs: props.feedbackRuns,
          },
        )
      : undefined;
  return {
    statusText: resolveVisibleStatusText(
      props.item.messages,
      local ? localStatus : props.item.activeStatusText,
    ),
    acknowledgedMessageId:
      local?.acknowledgedMessageId ?? props.item.acknowledgedMessageId,
  };
}

const isMessageAcknowledged = (
  msg: WorkbenchMessage | undefined,
  acknowledgedMessageId: string | undefined,
): boolean =>
  msg?.author === "reviewer" &&
  acknowledgedMessageId !== undefined &&
  acknowledgedMessageId === msg.id;

function ThreadLiveFooter(props: {
  readonly item: WorkbenchThreadItem;
  readonly pendingCount: number;
  readonly statusText?: string;
  readonly acknowledgedMessageId?: string;
  readonly onRetryWake?: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement | null {
  const lastMsg = props.item.messages.at(-1);
  const acked = isMessageAcknowledged(lastMsg, props.acknowledgedMessageId);
  const failedDelivery =
    props.pendingCount === 0 && !acked && isWakeDeliveryFailed(lastMsg)
      ? lastMsg?.delivery
      : undefined;
  if (failedDelivery && lastMsg) {
    return (
      <WakeDeliveryBanner
        receipt={failedDelivery}
        retryTarget={{
          targetKind: "thread",
          targetId: props.item.threadId,
          messageId: lastMsg.id,
          artifactId: props.item.targetId,
        }}
        onRetryWake={props.onRetryWake}
      />
    );
  }
  if (props.statusText) {
    return (
      <ThreadWorkingRow
        statusText={props.statusText}
        rowClassName="cw-msg is-agent"
        whoClassName="cw-msg-who"
        iconClassName="cw-agent-ic"
      />
    );
  }
  if (props.pendingCount > 0 || !acked) return null;
  return (
    <div className="msg-foot">
      <MessageAckBadge label="Sent to agent" />
    </div>
  );
}

function findOpeningAskMsg(item: WorkbenchThreadItem): WorkbenchMessage | null {
  const first = item.messages[0];
  if (!item.isAsk || !first) return null;
  const text = first.text.trim();
  return text.length > 0 && text !== item.title.trim() ? first : null;
}

function findAnsweredOptionId(
  item: WorkbenchThreadItem,
  pending: readonly PendingWorkbenchReply[],
): string | null {
  return (
    pending.toReversed().find((e) => e.selectedOptionId)?.selectedOptionId ??
    item.messages.toReversed().find((m) => m.selectedOptionId)
      ?.selectedOptionId ??
    null
  );
}

function ThreadReadingDoc(props: {
  readonly item: WorkbenchThreadItem;
  readonly targetApiBase: string;
  readonly theme: PageTheme;
  readonly pending: readonly PendingWorkbenchReply[];
  readonly statusText?: string;
  readonly acknowledgedMessageId?: string;
  readonly onPickOption: (option: ThreadOption) => void;
  readonly onReaction: (messageId: string, emoji: string) => void;
  readonly onRetrySend: (entryId: string) => void;
  readonly onRetryWake?: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
  readonly onPreviewAttachment: (att: Attachment) => void;
}): ReactElement {
  const { item } = props;
  const openingMsg = findOpeningAskMsg(item);
  const restMessages = openingMsg ? item.messages.slice(1) : item.messages;
  const answeredOptionId = findAnsweredOptionId(item, props.pending);
  const visiblePending = filterUndeliveredPending(item.messages, props.pending);

  const renderMessage = (msg: WorkbenchMessage): ReactElement => (
    <ThreadMessageRow
      key={stableItemKey(msg.id)}
      variant="workbench"
      threadId={item.threadId}
      msg={toThreadMessageModel(msg)}
      opening={msg === openingMsg}
      apiBase={props.targetApiBase}
      theme={props.theme}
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
      <ThreadQuickPicks
        options={item.resolved ? [] : item.options}
        answeredOptionId={answeredOptionId}
        className="cw-picks"
        onPick={props.onPickOption}
      />
      <div className="cw-thread">
        {restMessages.map((msg) =>
          isPureAckMessage(toThreadMessageModel(msg)) ? (
            <MessageAckBadge key={stableItemKey(msg.id)} />
          ) : (
            renderMessage(msg)
          ),
        )}
        {visiblePending.map((entry) => (
          <ThreadMessageRow
            key={entry.id}
            variant="workbench"
            msg={{
              author: "reviewer",
              markdown: entry.text,
              attachments: entry.attachments ?? [],
              createdAt: entry.createdAt,
            }}
            apiBase={props.targetApiBase}
            theme={props.theme}
            pending={entry.status !== "failed"}
            onRetrySend={
              entry.status === "failed"
                ? () => props.onRetrySend(entry.id)
                : undefined
            }
            onPreviewAttachment={props.onPreviewAttachment}
          />
        ))}
        <ThreadLiveFooter
          item={item}
          pendingCount={visiblePending.length}
          statusText={props.statusText}
          acknowledgedMessageId={props.acknowledgedMessageId}
          onRetryWake={props.onRetryWake}
        />
      </div>
    </article>
  );
}

function NoteReadingDoc(props: {
  readonly item: WorkbenchNoteItem;
  readonly targetApiBase: string;
  readonly onPreviewAttachment: (att: Attachment) => void;
}): ReactElement {
  const { item } = props;
  let heading: string | null = null;
  if (item.note.text.trim().length === 0) heading = item.title;
  else if (item.note.anchor.kind === "page") heading = "General note";
  return (
    <article className="cw-doc">
      {heading && <h2 className="cw-h">{heading}</h2>}
      {item.anchorQuote && (
        <blockquote className="cw-quote">{item.anchorQuote}</blockquote>
      )}
      <div className="cw-prose">{renderBlockMarkdown(item.note.text)}</div>
      <AttachmentStrip
        attachments={item.note.attachments}
        apiBase={props.targetApiBase}
        className="atts cw-msg-atts"
        itemClassName="att att-open"
        fileIconSize={12}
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

function PageLivePreview(props: {
  readonly href: string;
  readonly title: string;
  readonly theme: PageTheme;
  readonly searchText: string;
  readonly snippet: string;
  readonly matchStep?: { readonly seq: number; readonly delta: -1 | 1 };
  readonly onMatchStateChange?: (state: {
    readonly total: number;
    readonly active: number;
  }) => void;
  readonly onMoveList?: (delta: -1 | 1) => void;
  readonly onReturnToSearch?: () => void;
}): ReactElement {
  const preview = useLivePagePreview(props);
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

function PageReadingFallback(props: {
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
      {body && (
        <p className="cw-prose">
          <HighlightedText text={body} query={props.searchText} />
        </p>
      )}
    </article>
  );
}

function previewAttachment(
  ctx: WorkbenchContextValue,
  att: Attachment,
  editable: boolean,
): void {
  const { props, model, active } = ctx;
  const req = buildLightboxRequest({
    selected: model.selected,
    att,
    editable,
    initialTab: model.state.view === "inbox" ? "updates" : "all",
    artifactId: props.artifactId,
    draft: active.currentDraft,
    attachments: active.currentAttachments,
  });
  if (req) props.onPreviewAttachment(req);
}

function retryPendingSend(ctx: WorkbenchContextValue, id: string): void {
  const target = ctx.model.state.pendingReplies.find(
    (r) => r.id === id && r.status === "failed",
  );
  if (!target) return;
  ctx.props.workbenchStore.dispatch({
    type: "set_reply_status",
    id,
    status: "sending",
  });
  ctx.handlers.commitEntry({ ...target, status: "sending" });
}

function PaneReadingContent(opts: {
  readonly targetApiBase: string;
  readonly theme: PageTheme;
}): ReactElement | null {
  const ctx = useWorkbenchContext();
  const { props, model, handlers, active } = ctx;
  const { state, data, visibleItems, selected: item } = model;
  if (!item) {
    return visibleItems.length === 0 ? null : (
      <div className="cw-pane-empty">Select an item to read or reply.</div>
    );
  }
  if (item.kind === "thread") {
    const live = resolveThreadLiveMeta({
      item,
      artifactId: props.artifactId,
      feedbackStatus: props.feedback.status,
      feedbackRuns: props.feedback.runs,
      localThreads: props.feedback.threads,
    });
    return (
      <ThreadReadingDoc
        item={item}
        targetApiBase={opts.targetApiBase}
        theme={opts.theme}
        pending={active.pendingForSelected}
        statusText={live.statusText}
        acknowledgedMessageId={live.acknowledgedMessageId}
        onPickOption={(opt) =>
          handlers.sendThreadReply(item, opt.label, { selectedOption: opt })
        }
        onReaction={(id, emoji) => handlers.toggleReaction(item, id, emoji)}
        onRetrySend={(id) => retryPendingSend(ctx, id)}
        onRetryWake={props.onRetryWake}
        onPreviewAttachment={(att) => previewAttachment(ctx, att, false)}
      />
    );
  }
  if (item.kind === "note") {
    return (
      <NoteReadingDoc
        item={item}
        targetApiBase={opts.targetApiBase}
        onPreviewAttachment={(att) => previewAttachment(ctx, att, false)}
      />
    );
  }
  if (item.kind === "page") {
    const effectiveHref = active.activePageVersion?.href ?? item.href;
    if (isOriginRelativeHref(effectiveHref)) {
      return (
        <PageLivePreview
          href={effectiveHref}
          title={item.title}
          theme={opts.theme}
          searchText={data.parsedQuery.searchText}
          snippet={cleanPagePreviewSnippet(item.snippet, item.title)}
          matchStep={{ seq: state.matchStepSeq, delta: state.matchStepDelta }}
          onMatchStateChange={({ total, active: idx }) =>
            props.workbenchStore.patch({ matchTotal: total, matchIndex: idx })
          }
          onMoveList={handlers.moveList}
          onReturnToSearch={handlers.focusSearchNow}
        />
      );
    }
    return (
      <PageReadingFallback
        item={item}
        searchText={data.parsedQuery.searchText}
      />
    );
  }
  const notifItem: WorkbenchNotificationItem = item;
  return (
    <article className="cw-doc">
      <h2 className="cw-h">{notifItem.title}</h2>
      <p className="cw-prose">{notifItem.notification.summary}</p>
    </article>
  );
}

function PaneReplyBox(opts: {
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
  readonly targetApiBase: string;
}): ReactElement {
  const ctx = useWorkbenchContext();
  const { props, model, handlers, active } = ctx;
  const { state, selected } = model;
  const { workbenchStore: store } = props;
  const tab = state.view === "inbox" ? "updates" : "all";
  const makeOrigin = () =>
    buildDrawOrigin({
      selected,
      tab,
      draft: active.currentDraft,
      attachments: active.currentAttachments,
    });
  return (
    <div className="cw-reply">
      {(state.uploadingCount > 0 || state.uploadError) && (
        <div
          className={
            state.uploadError ? "cw-reply-status is-err" : "cw-reply-status"
          }
        >
          {state.uploadError ?? "Uploading…"}
        </div>
      )}
      <Composer
        mode="ask"
        value={active.currentDraft}
        placeholder="Reply…"
        submitLabel="Send reply"
        attachments={active.currentAttachments}
        apiBase={opts.targetApiBase}
        textareaRef={opts.composerRef}
        disabled={state.uploadingCount > 0}
        focusOnOpen={false}
        onChange={(text) => {
          if (active.selectedKey) {
            store.dispatch({
              type: "set_draft",
              key: active.selectedKey,
              text,
            });
          }
        }}
        onSubmit={() => {
          if (selected?.kind !== "thread") return;
          const trimmed = active.currentDraft.trim();
          if (!trimmed && active.currentAttachments.length === 0) return;
          handlers.sendThreadReply(selected, trimmed, {
            attachments: active.currentAttachments,
          });
        }}
        onUploadFiles={handlers.uploadFiles}
        onRemoveAttachment={(attachmentId) => {
          if (active.selectedKey) {
            store.dispatch({
              type: "remove_attachment",
              key: active.selectedKey,
              attachmentId,
            });
          }
        }}
        onPreviewAttachment={(att) => previewAttachment(ctx, att, true)}
        onEditDrawing={(att) => {
          const origin = makeOrigin();
          if (origin) props.onEditDrawing(att, origin);
        }}
        onOpenDraw={() => {
          const origin = makeOrigin();
          if (origin) props.onOpenDraw(origin);
        }}
      />
    </div>
  );
}

const EMPTY_MOTION_MESSAGES: readonly ThreadMotionEntry[] = [];

function derivePaneState(ctx: WorkbenchContextValue) {
  const { props, model, active } = ctx;
  const item = model.selected;
  if (item?.kind !== "thread") {
    return {
      itemKey: item?.key ?? "",
      scrollToBottom: active.pendingForSelected.length > 0,
      showComposer: false,
      targetApiBase: props.apiBase,
      messages: EMPTY_MOTION_MESSAGES,
      pendingCount: 0,
      statusText: undefined,
    };
  }
  const live = resolveThreadLiveMeta({
    item,
    artifactId: props.artifactId,
    feedbackStatus: props.feedback.status,
    feedbackRuns: props.feedback.runs,
    localThreads: props.feedback.threads,
  });
  return {
    itemKey: item.key,
    scrollToBottom:
      model.data.parsedQuery.searchText.trim().length === 0 &&
      (active.pendingForSelected.length > 0 ||
        Boolean(live.statusText) ||
        item.messages.length > 1),
    showComposer: !item.resolved,
    targetApiBase: resolveTargetApiBase(props.apiBase, item.targetId),
    messages: item.messages,
    pendingCount: filterUndeliveredPending(
      item.messages,
      active.pendingForSelected,
    ).length,
    statusText: live.statusText,
  };
}

export function WorkbenchDetailPane(refs: {
  readonly paneRef: RefObject<HTMLElement | null>;
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
}): ReactElement {
  const ctx = useWorkbenchContext();
  const { props, model, handlers, active, paneVisible } = ctx;
  const { client, state, data, selected: item } = model;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const theme = useDocumentThemeState();
  const pane = derivePaneState(ctx);
  const isLivePagePreview =
    item?.kind === "page" && isOriginRelativeHref(item.href);

  const threadMotion = useThreadLiveMotion({
    scrollRef,
    threadKey: pane.itemKey,
    messages: pane.messages,
    pendingCount: pane.pendingCount,
    statusText: pane.statusText,
    visible: paneVisible,
    scrollToBottomOnOpen: pane.scrollToBottom,
  });

  useDomSearchMatchStepper({
    scrollRef,
    enabled: !isLivePagePreview && item !== null,
    itemKey: pane.itemKey,
    query: data.parsedQuery.searchText,
    contentVersion: pane.messages.length + pane.pendingCount,
    matchStep: { seq: state.matchStepSeq, delta: state.matchStepDelta },
    onMatchStateChange: ({ total, active: idx }) =>
      props.workbenchStore.patch({ matchTotal: total, matchIndex: idx }),
  });

  usePaneReturnKey(refs.paneRef, handlers.focusSearchNow);

  return (
    <section
      ref={refs.paneRef}
      className="cw-pane"
      aria-label="Reading pane"
      tabIndex={-1}
    >
      {item && (
        <WorkbenchPaneHeader
          item={item}
          scopedNamespace={data.parsedQuery.activeNamespace}
          apiBase={props.apiBase}
          revision={props.revision}
          hasPrevious={props.hasPrevious}
          selectedVersion={active.activePageVersion}
          onSelectVersion={(version) => {
            props.workbenchStore.patch({
              selectedPageVersion: { itemKey: item.key, version },
            });
            handlers.focusSearchHome();
          }}
          onReturnFocus={handlers.focusSearchHome}
          onOpenItem={handlers.openItem}
          onResolveThread={handlers.resolveThread}
          onDeleteNote={handlers.deleteNote}
          onTogglePin={client.togglePinByDocId}
        />
      )}
      <div
        ref={scrollRef}
        className={
          isLivePagePreview ? "cw-scroll is-live-preview" : "cw-scroll"
        }
      >
        <PaneReadingContent targetApiBase={pane.targetApiBase} theme={theme} />
      </div>
      <ThreadNewReplyPill
        visible={threadMotion.hasNewBelow}
        onClick={threadMotion.jumpToLatest}
      />
      {props.undoDelete && (
        <output className="cw-toast">
          <span>Note {props.undoDelete.noteNumber} deleted</span>
          <button
            type="button"
            onClick={() => {
              props.undoDelete?.undo();
              handlers.focusSearchHome();
            }}
          >
            Undo
          </button>
        </output>
      )}
      {pane.showComposer && (
        <PaneReplyBox
          composerRef={refs.composerRef}
          targetApiBase={pane.targetApiBase}
        />
      )}
    </section>
  );
}
