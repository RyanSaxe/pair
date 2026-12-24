import { WorkbenchPagePreview } from "./WorkbenchPagePreview.tsx";
/**
 * Right live reading & reply pane of the Split Command Workbench (`.cw-pane`,
 * the ONLY `--raise` surface): editorial Ask/Thread view with bare numbered
 * quick-picks, conversation history with clickable attachments,
 * per-thread draft composer with file upload & draw,
 * and Page/Note/Notification previews.
 */
import type { ReactElement, RefObject } from "react";
import { useEffect, useRef, useState } from "react";
import { Check, Sparkles } from "lucide-react";
import {
  useDomSearchMatchStepper,
  type PendingWorkbenchReply,
} from "../hooks/useCommandSheetData.ts";
import {
  useThreadLiveMotion,
  type ThreadMotionEntry,
} from "../hooks/surfaceMotion.ts";
import {
  detectDocumentTheme,
  subscribeDocumentTheme,
  type PageTheme,
} from "@ryansaxe/pair-protocol/page-theme";
import type {
  Attachment,
  DeliveryReceipt,
  FeedbackState,
  Thread,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import { stableItemKey } from "../store/overlayStore.ts";
import { activeThreadStatus } from "../store/reviewHelpers.ts";
import {
  cleanPagePreviewSnippet,
  type WorkbenchItem,
  type WorkbenchMessage,
  type WorkbenchNoteItem,
  type WorkbenchNotificationItem,
  type WorkbenchPageItem,
  type WorkbenchThreadItem,
  type WorkbenchView,
} from "../hooks/workbenchTypes.ts";
import { renderBlockMarkdown } from "../lib/markdown.tsx";
import { isOriginRelativeHref } from "../state/notifications.ts";
import { resolveTargetApiBase, type WakeRetryRequest } from "../transport.ts";
import { isPaneReturnSearchKey } from "./commandSheetHelpers.ts";
import { AttachmentStrip } from "./AttachmentStrip.tsx";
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
} from "./ThreadMessages.tsx";
import {
  HighlightedProse,
  PaneMetaBar,
  WorkbenchPaneActions,
  type PageVersionEntry,
} from "./WorkbenchPaneActions.tsx";
import { Composer } from "./Composer.tsx";

export interface WorkbenchPaneProps {
  readonly paneRef: RefObject<HTMLElement | null>;
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
  readonly apiBase: string;
  readonly artifactId?: string;
  readonly feedbackStatus?: FeedbackState["status"];
  readonly feedbackRuns?: FeedbackState["runs"];
  readonly localThreads?: readonly Thread[];
  readonly item: WorkbenchItem | null;
  readonly hasVisibleItems?: boolean;
  readonly isSearching?: boolean;
  readonly effectiveView?: WorkbenchView;
  readonly scopedNamespace: string | null;
  readonly searchText: string;
  readonly matchStep?: { readonly seq: number; readonly delta: -1 | 1 };
  readonly onMatchStateChange?: (state: {
    readonly total: number;
    readonly active: number;
  }) => void;
  readonly onMoveList?: (delta: -1 | 1) => void;
  readonly draft: string;
  readonly attachments: readonly Attachment[];
  readonly uploading: boolean;
  readonly uploadError: string | null;
  readonly pendingForItem: readonly PendingWorkbenchReply[];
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
  readonly onRetrySend: (entryId: string) => void;
  readonly onRetryWake?: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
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

function findAnsweredOptionId(
  item: WorkbenchThreadItem,
  pending: readonly PendingWorkbenchReply[],
): string | null {
  for (const entry of pending.toReversed()) {
    if (entry.selectedOptionId) return entry.selectedOptionId;
  }
  for (const msg of item.messages.toReversed()) {
    if (msg.selectedOptionId) return msg.selectedOptionId;
  }
  return null;
}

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
  const localStatus =
    local && props.artifactId
      ? activeThreadStatus(
          { kind: "thread", thread: local },
          props.feedbackStatus,
          { artifactId: props.artifactId, runs: props.feedbackRuns },
        )
      : undefined;
  const rawStatus = local ? localStatus : props.item.activeStatusText;
  return {
    statusText: resolveVisibleStatusText(props.item.messages, rawStatus),
    acknowledgedMessageId:
      local?.acknowledgedMessageId ?? props.item.acknowledgedMessageId,
  };
}

function isLastMessageAcked(
  lastMsg: WorkbenchMessage | undefined,
  acknowledgedMessageId?: string,
): boolean {
  return (
    lastMsg?.author === "reviewer" &&
    acknowledgedMessageId !== undefined &&
    acknowledgedMessageId === lastMsg.id
  );
}

function ThreadLiveFooter(props: {
  readonly item: WorkbenchThreadItem;
  readonly pendingCount: number;
  readonly statusText?: string;
  readonly acknowledgedMessageId?: string;
  readonly onRetryWake?: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement | null {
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
  if (props.pendingCount > 0) return null;
  const lastMsg = props.item.messages.at(-1);
  if (isLastMessageAcked(lastMsg, props.acknowledgedMessageId)) {
    return (
      <div className="msg-foot">
        <MessageAckBadge label="Sent to agent" />
      </div>
    );
  }
  if (lastMsg?.delivery && isWakeDeliveryFailed(lastMsg)) {
    return (
      <WakeDeliveryBanner
        receipt={lastMsg.delivery}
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
  return null;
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
  pending: readonly PendingWorkbenchReply[],
): readonly PendingWorkbenchReply[] {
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
  const firstMsg = item.messages[0];
  const openingMsg = isOpeningAskProse(item, firstMsg) ? firstMsg : null;
  const restMessages: readonly WorkbenchMessage[] = openingMsg
    ? item.messages.slice(1)
    : item.messages;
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
    readonly previewHref?: string;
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
        onRetryWake={props.onRetryWake}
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
    const effectiveHref = props.previewHref ?? item.href;
    if (isOriginRelativeHref(effectiveHref)) {
      return (
        <WorkbenchPagePreview
          href={effectiveHref}
          title={item.title}
          theme={props.theme}
          searchText={props.searchText}
          snippet={cleanPagePreviewSnippet(item.snippet, item.title)}
          matchStep={props.matchStep}
          onMatchStateChange={props.onMatchStateChange}
          onMoveList={props.onMoveList}
          onReturnToSearch={props.onReturnToSearch}
        />
      );
    }
    return <PageReadingDoc item={item} searchText={props.searchText} />;
  }
  return <NotificationReadingDoc item={item} />;
}

const EMPTY_MOTION_MESSAGES: readonly ThreadMotionEntry[] = [];

function derivePaneState(props: WorkbenchPaneProps): {
  itemKey: string;
  scrollToBottom: boolean;
  showComposer: boolean;
  targetApiBase: string;
  messages: readonly ThreadMotionEntry[];
  pendingCount: number;
  statusText?: string;
} {
  const item = props.item;
  if (item?.kind !== "thread") {
    return {
      itemKey: item?.key ?? "",
      scrollToBottom: props.pendingForItem.length > 0,
      showComposer: false,
      targetApiBase: props.apiBase,
      messages: EMPTY_MOTION_MESSAGES,
      pendingCount: 0,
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
    feedbackRuns: props.feedbackRuns,
    localThreads: props.localThreads,
  });
  return {
    itemKey: item.key,
    scrollToBottom:
      props.searchText.trim().length === 0 &&
      (props.pendingForItem.length > 0 ||
        Boolean(live.statusText) ||
        item.messages.length > 1),
    showComposer: !item.resolved,
    targetApiBase: resolveTargetApiBase(props.apiBase, item.targetId),
    messages: item.messages,
    pendingCount: visiblePendingCount,
    statusText: live.statusText,
  };
}

function resolveScrollClassName(item: WorkbenchItem | null): string {
  return item?.kind === "page" && isOriginRelativeHref(item.href)
    ? "cw-scroll is-live-preview"
    : "cw-scroll";
}

function resolveActivePageVersion(
  item: WorkbenchItem | null,
  selected: {
    readonly itemKey: string;
    readonly version: PageVersionEntry;
  } | null,
): PageVersionEntry | null {
  if (item?.kind !== "page" || selected?.itemKey !== item.key) return null;
  return selected.version;
}

function WorkbenchPaneHeader(props: {
  readonly paneProps: WorkbenchPaneProps;
  readonly activePageVersion: PageVersionEntry | null;
  readonly onSelectVersion: (version: PageVersionEntry) => void;
}): ReactElement | null {
  const { paneProps, activePageVersion } = props;
  const { item } = paneProps;
  if (!item) return null;
  return (
    <div className="cw-pane-bar">
      {item.kind === "thread" && item.resolved && (
        <span className="cw-resolved">
          <Check size={13} />
          Resolved
        </span>
      )}
      <PaneMetaBar
        item={item}
        scopedNamespace={paneProps.scopedNamespace}
        updatedAtOverride={activePageVersion?.updatedAt}
      />
      <WorkbenchPaneActions
        item={item}
        apiBase={paneProps.apiBase}
        revision={paneProps.revision}
        hasPrevious={paneProps.hasPrevious}
        revisionHrefTemplate={paneProps.revisionHrefTemplate}
        hideRevisionFooter={paneProps.hideRevisionFooter}
        selectedVersion={activePageVersion}
        onSelectVersion={
          item.kind === "page" ? props.onSelectVersion : undefined
        }
        onOpenItem={paneProps.onOpenItem}
        onResolveThread={paneProps.onResolveThread}
        onDeleteNote={paneProps.onDeleteNote}
        onTogglePin={paneProps.onTogglePin}
      />
    </div>
  );
}

function PaneReplyBox(props: {
  readonly paneProps: WorkbenchPaneProps;
  readonly targetApiBase: string;
}): ReactElement {
  const { paneProps: p } = props;
  return (
    <div className="cw-reply">
      {(p.uploading || p.uploadError) && (
        <div
          className={
            p.uploadError ? "cw-reply-status is-err" : "cw-reply-status"
          }
        >
          {p.uploadError ?? "Uploading…"}
        </div>
      )}
      <Composer
        mode="ask"
        value={p.draft}
        placeholder="Reply…"
        submitLabel="Send reply"
        attachments={p.attachments}
        apiBase={props.targetApiBase}
        textareaRef={p.composerRef}
        disabled={p.uploading}
        focusOnOpen={false}
        onChange={p.onDraftChange}
        onSubmit={p.onSubmitReply}
        onUploadFiles={p.onUploadFiles}
        onRemoveAttachment={p.onRemoveAttachment}
        onPreviewAttachment={(att) => p.onPreviewAttachment(att, true)}
        onEditDrawing={p.onEditDrawing}
        onOpenDraw={p.onOpenDraw}
      />
    </div>
  );
}

export function WorkbenchPane(props: WorkbenchPaneProps): ReactElement {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [theme, setTheme] = useState<PageTheme>(detectDocumentTheme);
  const [selectedVersion, setSelectedVersion] = useState<{
    readonly itemKey: string;
    readonly version: PageVersionEntry;
  } | null>(null);
  useEffect(() => subscribeDocumentTheme(setTheme), []);
  const state = derivePaneState(props);
  const activePageVersion = resolveActivePageVersion(
    props.item,
    selectedVersion,
  );
  const threadMotion = useThreadLiveMotion({
    scrollRef,
    threadKey: state.itemKey,
    messages: state.messages,
    pendingCount: state.pendingCount,
    statusText: state.statusText,
    visible: props.visible ?? true,
    scrollToBottomOnOpen: state.scrollToBottom,
  });
  const isLivePagePreview =
    props.item?.kind === "page" && isOriginRelativeHref(props.item.href);
  useDomSearchMatchStepper({
    scrollRef,
    enabled: !isLivePagePreview && props.item !== null,
    itemKey: state.itemKey,
    query: props.searchText,
    contentVersion: state.messages.length + state.pendingCount,
    matchStep: props.matchStep,
    onMatchStateChange: props.onMatchStateChange,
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
      <WorkbenchPaneHeader
        paneProps={props}
        activePageVersion={activePageVersion}
        onSelectVersion={(version) => {
          if (props.item) {
            setSelectedVersion({ itemKey: props.item.key, version });
          }
        }}
      />
      <div ref={scrollRef} className={resolveScrollClassName(props.item)}>
        <PaneReadingContent
          {...props}
          targetApiBase={state.targetApiBase}
          theme={theme}
          previewHref={activePageVersion?.href}
        />
      </div>
      <ThreadNewReplyPill
        visible={threadMotion.hasNewBelow}
        onClick={threadMotion.jumpToLatest}
      />
      {props.undoDelete && (
        <output className="cw-toast">
          <span>Note {props.undoDelete.noteNumber} deleted</span>
          <button type="button" onClick={props.undoDelete.undo}>
            Undo
          </button>
        </output>
      )}
      {state.showComposer && (
        <PaneReplyBox paneProps={props} targetApiBase={state.targetApiBase} />
      )}
    </section>
  );
}
