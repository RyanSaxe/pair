/**
 * Compact anchored Send popover opened directly from the dock's Send button:
 * collapsible queue sections (Notes, Threads, Resolved, Answers) with route
 * grouping, optional host-supplied sendIntents, hairline optional message,
 * file attachments, undo/wake/error banners, and offline handoff copy.
 */
import type { ChangeEvent, ReactElement, ReactNode, RefObject } from "react";
import { useRef, useState } from "react";
import {
  Check,
  ChevronRight,
  Paperclip,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import type {
  Attachment,
  DeliveryReceipt,
  FeedbackState,
  InputDescriptor,
  SendIntentOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import { formatAnchorLabel } from "../anchors.ts";
import { useSurfaceInteraction } from "../hooks/surfaceInteraction.ts";
import { useTextareaAutosize } from "../hooks/useOverlayEffects.ts";
import {
  useFocusOnShow,
  useScrollIntoViewOnTruth,
  useSendNotesMotion,
  useSubmitHandlerBinding,
  useUnmountCallback,
} from "../hooks/useSurfaceLifecycle.ts";
import { sendPopoverStyle } from "../popoverLayout.ts";
import { countDistinctItemRoutes, groupItemsByRoute } from "../route.ts";
import {
  edgeOfSlot,
  readSafeInsets,
  type DockSlot,
  type SafeInsets,
} from "../dock/dockGeometry.ts";
import {
  latestWakeFailure,
  UNDO_DELETE_DURATION_MS,
} from "../console/statusModel.ts";
import { useOverlayStore } from "../store/overlayStore.ts";
import {
  collectDocumentRouteTitles,
  resolveRouteDisplayTitle,
} from "../store/presentation.ts";
import {
  cleanInputKey,
  deriveSendQueueView,
  formatInputEntry,
  resolveDefaultIntent,
  type SendDerivedView,
} from "../store/reviewHelpers.ts";
import type { WakeRetryRequest } from "../transport.ts";
import { isCoarsePointer, useVisualViewportSelect } from "../viewport.ts";
import { AttachmentStrip } from "./AttachmentStrip.tsx";
import { CopyActionButton } from "./OverlayControls.tsx";
import { OverlaySurface, SurfaceHeader } from "./OverlaySurface.tsx";
import { WakeDeliveryBanner } from "./ThreadMessages.tsx";

export interface SendPopoverProps {
  apiBase: string;
  dockSlot: DockSlot;
  dockFolded: boolean;
  dockSafe?: SafeInsets;
  uploadError?: string | null;
  sendIntents?: readonly SendIntentOption[];
  sendDisabledReason?: string;
  liveness?: "live" | "offline" | "archived";
  handoffText?: string;
  readOnlyNotes?: boolean;
  attachments: readonly Attachment[];
  uploadState?: { fileName: string; progress: number } | null;
  submitHandlerRef?: RefObject<(() => void) | null>;
  onChangeSummary: (value: string) => void;
  onUploadFiles: (files: readonly File[]) => void;
  onOpenDraw?: () => void;
  onEditDrawing?: (att: Attachment) => void;
  onRemoveAttachment: (id: string) => void;
  onClearUploadError?: () => void;
  onUndoDelete?: (noteId: string) => void;
  onClose: () => void;
  onSelectNote: (noteId: string) => void;
  onSelectThread?: (threadId: string) => void;
  onDeleteNote: (noteId: string) => void;
  onToggleThreadInclude: (threadId: string, include: boolean) => void;
  onSend: (summary: string, intent?: string) => Promise<void> | void;
  onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}

const formatNotesCount = (count: number): string =>
  count === 1 ? "1 note" : `${count} notes`;
const formatThreadsCount = (included: number, total: number): string =>
  included === total
    ? `${included} included`
    : `${included} of ${total} included`;
const formatAnswersCount = (count: number): string =>
  count === 1 ? "1 answer" : `${count} answers`;

const selectSurfaceMode = (snap: {
  readonly surfaceMode: "floating" | "sheet";
}): "floating" | "sheet" => snap.surfaceMode;

function SendGroupedList<T>(props: {
  readonly items: readonly T[];
  readonly groupByRoute: boolean;
  readonly routeTitles: ReadonlyMap<string, string>;
  readonly listRef?: RefObject<HTMLDivElement | null>;
  readonly getRoute: (item: T) => string | undefined;
  readonly renderItem: (item: T) => ReactElement;
}): ReactElement {
  if (!props.groupByRoute) {
    return (
      <div ref={props.listRef} className="send-list">
        {props.items.map(props.renderItem)}
      </div>
    );
  }
  const groups = groupItemsByRoute(props.items, props.getRoute);
  return (
    <div ref={props.listRef} className="send-list">
      {groups.map((group) => (
        <div key={group.route} className="send-route-group">
          <div className="send-route-hd">
            {resolveRouteDisplayTitle(group.route, props.routeTitles)}
          </div>
          {group.items.map(props.renderItem)}
        </div>
      ))}
    </div>
  );
}

function SendNoteRow(props: {
  note: FeedbackState["notes"][number];
  num: number;
  apiBase: string;
  onSelectNote: (noteId: string) => void;
  onDeleteNote: (noteId: string) => void;
}): ReactElement {
  const { note, num } = props;
  const anchorLabel = formatAnchorLabel(note.anchor);
  const hasQuoteSub =
    note.text.trim().length > 0 && note.anchor.kind !== "page";
  return (
    <div className="send-row" data-send-note-id={note.id}>
      <span className="sh-num">{num}</span>
      <button
        type="button"
        className="send-row-main"
        onClick={() => props.onSelectNote(note.id)}
      >
        <span className="send-row-title-line">
          <span className="send-row-text">{note.text || anchorLabel}</span>
          {note.draft && <span className="send-draft-tag">Draft</span>}
        </span>
        {hasQuoteSub && <span className="send-row-sub">{anchorLabel}</span>}
        <AttachmentStrip
          attachments={note.attachments}
          apiBase={props.apiBase}
          variant="compact"
          fileIconSize={12}
        />
      </button>
      <button
        type="button"
        className="icon-btn danger"
        aria-label="Delete note"
        onClick={() => props.onDeleteNote(note.id)}
      >
        <Trash2 size={13} />
      </button>
    </div>
  );
}

function SendThreadIncludeButton(props: {
  readonly included: boolean;
  readonly onToggle: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label={
        props.included
          ? "Exclude thread from review"
          : "Include thread in review"
      }
      onClick={props.onToggle}
    >
      {props.included ? <Check size={13} /> : <Plus size={13} />}
    </button>
  );
}

function SendThreadRow(props: {
  thread: FeedbackState["threads"][number];
  num: number;
  resolvedOnly?: boolean;
  onSelectThread?: (threadId: string) => void;
  onToggleThreadInclude?: (threadId: string, include: boolean) => void;
}): ReactElement {
  const { thread, num, resolvedOnly, onToggleThreadInclude } = props;
  const included = !resolvedOnly && thread.includeInReview;
  const anchorLabel = formatAnchorLabel(thread.anchor);
  const firstMsg = thread.messages[0]?.markdown.trim() ?? "";
  const showSub = firstMsg.length > 0 && thread.anchor.kind !== "page";
  return (
    <div className={included ? "send-row ask" : "send-row ask excluded"}>
      <span className="sh-num">{num}</span>
      <button
        type="button"
        className="send-row-main"
        onClick={() => props.onSelectThread?.(thread.id)}
      >
        <span className="send-row-title-line">
          <span className="send-row-text">{firstMsg || anchorLabel}</span>
        </span>
        {showSub && <span className="send-row-sub">{anchorLabel}</span>}
      </button>
      {!resolvedOnly && onToggleThreadInclude && (
        <SendThreadIncludeButton
          included={included}
          onToggle={() => onToggleThreadInclude(thread.id, !included)}
        />
      )}
    </div>
  );
}

function CollapsibleSendSection(props: {
  id: string;
  title: string;
  countLabel: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      className="send-sec"
      data-section={props.id}
      data-open={props.open ? "true" : "false"}
    >
      <button
        type="button"
        className="send-sec-hd send-sec-toggle"
        aria-expanded={props.open}
        onClick={props.onToggle}
      >
        <span className="send-sec-left">
          <ChevronRight
            size={13}
            className="send-sec-chev"
            aria-hidden="true"
          />
          <span className="send-sec-title">{props.title}</span>
        </span>
        <span className="send-sec-count">{props.countLabel}</span>
      </button>
      <div
        className="send-sec-fold"
        aria-hidden={!props.open || undefined}
        inert={!props.open || undefined}
      >
        <div className="send-sec-fold-inner">
          <div className="send-sec-panel">{props.children}</div>
        </div>
      </div>
    </div>
  );
}

function SendQueueSections(props: {
  readonly view: SendDerivedView;
  readonly send: SendPopoverProps;
  readonly inputMeta: ReadonlyMap<string, InputDescriptor>;
}): ReactElement | null {
  const { view, send, inputMeta } = props;
  const [openSec, setOpenSec] = useState<Record<string, boolean>>({});
  const notesListRef = useRef<HTMLDivElement | null>(null);
  useSendNotesMotion(
    notesListRef,
    view.notes.map(({ note }) => note.id).join("\0"),
  );
  const toggle = (key: string): void =>
    setOpenSec((prev) => ({ ...prev, [key]: !prev[key] }));
  const totalCount =
    view.notes.length +
    view.threads.length +
    view.resolvedThreads.length +
    view.filledInputs.length;
  if (totalCount === 0) {
    return view.hasOtherPayload ? null : (
      <div className="send-empty">
        <span className="send-empty-title">Nothing to send yet</span>
      </div>
    );
  }
  const allThreads = [...view.threads, ...view.resolvedThreads].map(
    (entry) => entry.thread,
  );
  const groupByRoute =
    countDistinctItemRoutes(
      view.notes.map((entry) => entry.note),
      allThreads,
    ) >= 2;
  const routeTitles = groupByRoute
    ? collectDocumentRouteTitles()
    : new Map<string, string>();
  const includedCount = view.threads.filter(
    (t) => t.thread.includeInReview,
  ).length;

  return (
    <>
      {view.notes.length > 0 && (
        <CollapsibleSendSection
          id="notes"
          title="Notes"
          countLabel={formatNotesCount(view.notes.length)}
          open={Boolean(openSec.notes)}
          onToggle={() => toggle("notes")}
        >
          <SendGroupedList
            items={view.notes}
            groupByRoute={groupByRoute}
            routeTitles={routeTitles}
            listRef={notesListRef}
            getRoute={(entry) => entry.note.anchor.route}
            renderItem={({ note, num }) => (
              <SendNoteRow
                key={note.id}
                note={note}
                num={num}
                apiBase={send.apiBase}
                onSelectNote={send.onSelectNote}
                onDeleteNote={send.onDeleteNote}
              />
            )}
          />
        </CollapsibleSendSection>
      )}
      {view.threads.length > 0 && (
        <CollapsibleSendSection
          id="threads"
          title="Threads"
          countLabel={formatThreadsCount(includedCount, view.threads.length)}
          open={Boolean(openSec.threads)}
          onToggle={() => toggle("threads")}
        >
          <SendGroupedList
            items={view.threads}
            groupByRoute={groupByRoute}
            routeTitles={routeTitles}
            getRoute={(entry) => entry.thread.anchor.route}
            renderItem={({ thread, num }) => (
              <SendThreadRow
                key={thread.id}
                thread={thread}
                num={num}
                onSelectThread={send.onSelectThread}
                onToggleThreadInclude={send.onToggleThreadInclude}
              />
            )}
          />
        </CollapsibleSendSection>
      )}
      {view.resolvedThreads.length > 0 && (
        <CollapsibleSendSection
          id="resolved"
          title="Resolved"
          countLabel={`${view.resolvedThreads.length}`}
          open={Boolean(openSec.resolved)}
          onToggle={() => toggle("resolved")}
        >
          <div className="send-list">
            {view.resolvedThreads.map(({ thread, num }) => (
              <SendThreadRow
                key={thread.id}
                thread={thread}
                num={num}
                resolvedOnly
                onSelectThread={send.onSelectThread}
              />
            ))}
          </div>
        </CollapsibleSendSection>
      )}
      {view.filledInputs.length > 0 && (
        <CollapsibleSendSection
          id="answers"
          title="Answers"
          countLabel={formatAnswersCount(view.filledInputs.length)}
          open={Boolean(openSec.answers)}
          onToggle={() => toggle("answers")}
        >
          <div className="send-list">
            {view.filledInputs.map(([key, value]) => {
              const meta =
                inputMeta.get(key) ?? inputMeta.get(cleanInputKey(key));
              const entry = formatInputEntry(key, value, meta);
              return (
                <div key={key} className="send-input-row">
                  <span className="send-input-label">{entry.label}</span>
                  <span className="send-input-val">{entry.display}</span>
                </div>
              );
            })}
          </div>
        </CollapsibleSendSection>
      )}
    </>
  );
}

function OptionalMessageField(props: {
  summary: string;
  onChangeSummary: (value: string) => void;
}): ReactElement {
  const [expanded, setExpanded] = useState(() => props.summary.length > 0);
  const pendingFocusRef = useRef(false);
  const summaryRef = useRef<HTMLTextAreaElement | null>(null);
  const showField = expanded || props.summary.length > 0;
  useTextareaAutosize(summaryRef, props.summary, { autoFocus: false });
  useFocusOnShow(summaryRef, showField, pendingFocusRef);

  if (!showField) {
    return (
      <button
        type="button"
        className="send-msg-toggle"
        onClick={() => {
          pendingFocusRef.current = true;
          setExpanded(true);
        }}
      >
        <Plus size={13} aria-hidden="true" />
        <span>Add a message</span>
      </button>
    );
  }
  return (
    <div className="summary-field">
      <textarea
        ref={summaryRef}
        rows={1}
        placeholder="Add an optional message…"
        aria-label="Optional message"
        value={props.summary}
        onChange={(e) => props.onChangeSummary(e.target.value)}
      />
    </div>
  );
}

function SendBannerFold(props: {
  readonly open: boolean;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div
      className="send-banner-fold"
      data-open={props.open ? "true" : "false"}
      aria-hidden={!props.open || undefined}
      inert={!props.open || undefined}
    >
      <div className="send-banner-fold-inner">{props.children}</div>
    </div>
  );
}

function resolveStatusNotice(opts: {
  readOnlyNotes?: boolean;
  isOffline: boolean;
  sendDisabledReason?: string;
}): { text: string; disabledNotice?: true } | null {
  if (opts.readOnlyNotes) {
    return { text: "Read-only snapshot · Ask threads remain active." };
  }
  if (opts.isOffline) {
    return { text: "No live agent connected. Notes stay saved as drafts." };
  }
  if (opts.sendDisabledReason) {
    return { text: opts.sendDisabledReason, disabledNotice: true };
  }
  return null;
}

function SendIntentsFieldset(props: {
  readonly intents: readonly SendIntentOption[];
  readonly selectedIntent: string | undefined;
  readonly onSelect: (id: string) => void;
}): ReactElement {
  return (
    <fieldset className="send-intents" aria-label="Send intent">
      {props.intents.map((opt) => {
        const checked = opt.id === props.selectedIntent;
        const inputId = `pair-intent-${opt.id}`;
        return (
          <label
            key={opt.id}
            htmlFor={inputId}
            aria-label={opt.label}
            className={checked ? "send-intent-opt on" : "send-intent-opt"}
          >
            <input
              id={inputId}
              type="radio"
              name="pair-send-intent"
              value={opt.id}
              checked={checked}
              onChange={() => props.onSelect(opt.id)}
            />
            <span className="send-intent-copy">
              <span className="send-intent-label">{opt.label}</span>
              <span className="send-intent-desc">{opt.description}</span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

function SendErrorBanner(props: {
  readonly message?: string | null;
  readonly actionLabel?: string;
  readonly actionDisabled?: boolean;
  readonly onAction?: () => void;
}): ReactElement {
  const bannerRef = useRef<HTMLDivElement | null>(null);
  useScrollIntoViewOnTruth(bannerRef, props.message);
  return (
    <SendBannerFold open={Boolean(props.message)}>
      {props.message && (
        <div ref={bannerRef} className="inline-error" role="alert">
          <span>{props.message}</span>
          {props.actionLabel && props.onAction && (
            <button
              type="button"
              className="inline-warn-btn"
              disabled={props.actionDisabled}
              onClick={props.onAction}
            >
              {props.actionLabel}
            </button>
          )}
        </div>
      )}
    </SendBannerFold>
  );
}

function SendComposeBanners(props: {
  readonly send: SendPopoverProps;
  readonly view: SendDerivedView;
  readonly store: ReturnType<typeof useOverlayStore>;
  readonly wakeFailure: ReturnType<typeof latestWakeFailure>;
  readonly onSubmit: () => void;
}): ReactElement {
  const { send, view, store, wakeFailure } = props;
  const { undoDelete } = store;
  const showWake = !view.isOffline && Boolean(wakeFailure);
  return (
    <>
      <SendBannerFold open={Boolean(undoDelete && send.onUndoDelete)}>
        {undoDelete && send.onUndoDelete && (
          <output
            key={undoDelete.noteId}
            className="send-undo-row"
            aria-live="polite"
          >
            <span>Note {undoDelete.noteNumber} deleted</span>
            <button
              type="button"
              className="inline-warn-btn"
              onClick={() => send.onUndoDelete?.(undoDelete.noteId)}
            >
              Undo
            </button>
            <span
              className="st-drain"
              aria-hidden="true"
              style={{ animationDuration: `${UNDO_DELETE_DURATION_MS}ms` }}
            />
          </output>
        )}
      </SendBannerFold>
      <SendBannerFold open={Boolean(send.uploadState)}>
        {send.uploadState && (
          <div className="send-upload-progress" aria-live="polite">
            <span className="send-upload-label">
              Uploading {send.uploadState.fileName}… {send.uploadState.progress}
              %
            </span>
            <div className="send-upload-bar">
              <div
                className="send-upload-fill"
                style={{ width: `${send.uploadState.progress}%` }}
              />
            </div>
          </div>
        )}
      </SendBannerFold>
      <SendBannerFold open={showWake}>
        {showWake && wakeFailure && (
          <WakeDeliveryBanner
            receipt={wakeFailure.receipt}
            retryTarget={wakeFailure.retryTarget}
            onRetryWake={send.onRetryWake}
            className="send-wake-note"
            textClassName="send-wake-text"
            actionsClassName="send-wake-actions"
            savedPrefix={false}
          />
        )}
      </SendBannerFold>
      <SendErrorBanner
        message={send.uploadError}
        actionLabel="Dismiss"
        onAction={send.onClearUploadError}
      />
      <SendErrorBanner
        message={store.sheetError}
        actionLabel="Retry"
        actionDisabled={store.sending || !view.canSend}
        onAction={props.onSubmit}
      />
    </>
  );
}

function hasAnyBanner(
  send: SendPopoverProps,
  store: ReturnType<typeof useOverlayStore>,
  showWake: boolean,
): boolean {
  return Boolean(
    store.undoDelete ||
    send.uploadState ||
    showWake ||
    send.uploadError ||
    store.sheetError,
  );
}

function hasComposeSectionContent(opts: {
  readonly notice: ReturnType<typeof resolveStatusNotice>;
  readonly showIntents: boolean;
  readonly send: SendPopoverProps;
  readonly store: ReturnType<typeof useOverlayStore>;
  readonly showWake: boolean;
}): boolean {
  return (
    Boolean(opts.notice) ||
    opts.showIntents ||
    opts.send.attachments.length > 0 ||
    hasAnyBanner(opts.send, opts.store, opts.showWake)
  );
}

function SendComposeSection(props: {
  readonly send: SendPopoverProps;
  readonly view: SendDerivedView;
  readonly store: ReturnType<typeof useOverlayStore>;
  readonly onSelectIntent: (id: string) => void;
  readonly onSubmit: () => void;
}): ReactElement | null {
  const { send, view, store } = props;
  const wakeFailure = latestWakeFailure(store.feedback);
  const intents =
    !view.isOffline && !send.readOnlyNotes && send.sendIntents?.length
      ? send.sendIntents
      : null;
  const notice = resolveStatusNotice({
    readOnlyNotes: send.readOnlyNotes,
    isOffline: view.isOffline,
    sendDisabledReason: send.sendDisabledReason,
  });
  const hasContent = hasComposeSectionContent({
    notice,
    showIntents: Boolean(intents),
    send,
    store,
    showWake: !view.isOffline && Boolean(wakeFailure),
  });
  if (!hasContent) return null;
  return (
    <div className="send-compose">
      {notice && (
        <output
          className="send-offline-note"
          data-send-disabled-notice={notice.disabledNotice ? "1" : undefined}
          aria-live="polite"
        >
          <span className="status-dot" aria-hidden="true" />
          <span>{notice.text}</span>
        </output>
      )}
      {intents && (
        <SendIntentsFieldset
          intents={intents}
          selectedIntent={view.effectiveIntent}
          onSelect={props.onSelectIntent}
        />
      )}
      <AttachmentStrip
        variant="editable"
        attachments={send.attachments}
        apiBase={send.apiBase}
        className="atts send-att-chips"
        ariaLabel="Attached files"
        showBytes
        onEditDrawing={send.onEditDrawing}
        onRemoveAttachment={send.onRemoveAttachment}
      />
      <SendComposeBanners
        send={send}
        view={view}
        store={store}
        wakeFailure={wakeFailure}
        onSubmit={props.onSubmit}
      />
    </div>
  );
}

function SendFooterBar(props: {
  readonly send: SendPopoverProps;
  readonly view: SendDerivedView;
  readonly sending: boolean;
  readonly onSubmit: () => void;
}): ReactElement {
  const { send, view, sending } = props;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const handleFileChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = event.target.files ? Array.from(event.target.files) : [];
    if (files.length > 0) send.onUploadFiles(files);
    event.target.value = "";
  };
  return (
    <div className="send-ft">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={handleFileChange}
      />
      <div className="send-ft-tools">
        <button
          type="button"
          className="icon-btn"
          data-tip="Attach file"
          aria-label="Attach file"
          disabled={view.uploading}
          onClick={() => fileInputRef.current?.click()}
        >
          <Paperclip size={15} />
        </button>
        {send.onOpenDraw && !send.readOnlyNotes && (
          <button
            type="button"
            className="icon-btn"
            data-tip="Draw"
            aria-label="Draw"
            disabled={view.uploading || sending}
            onClick={send.onOpenDraw}
          >
            <Pencil size={15} />
          </button>
        )}
      </div>
      {view.isOffline ? (
        <CopyActionButton
          text={send.handoffText ?? ""}
          label="Copy for agent"
          className="btn lg primary send-submit-btn"
          iconSize={13}
          showIdleIcon
        />
      ) : (
        <button
          type="button"
          className="btn lg primary send-submit-btn"
          disabled={!view.canSend}
          title={send.sendDisabledReason}
          onMouseDown={(event) => event.preventDefault()}
          onClick={props.onSubmit}
        >
          {sending ? "Sending…" : "Send to agent"}
        </button>
      )}
    </div>
  );
}

function resolveSendBottomClear(slot: DockSlot, folded: boolean): number {
  if (edgeOfSlot(slot) !== "bottom") return 0;
  return folded ? 56 : 64;
}

export function SendPopover(props: SendPopoverProps): ReactElement {
  const storeState = useOverlayStore();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const surfaceMode = useVisualViewportSelect(selectSurfaceMode);
  useUnmountCallback(props.onClearUploadError);

  const safe = props.dockSafe ?? readSafeInsets();
  const bottomClear = resolveSendBottomClear(props.dockSlot, props.dockFolded);
  const interaction = useSurfaceInteraction({
    key: "send",
    surfaceRef: dialogRef,
    bottomPad: bottomClear + safe.bottom + 12,
    onCollapse: props.onClose,
  });
  const [selectedIntent, setSelectedIntent] = useState<string | undefined>(() =>
    resolveDefaultIntent(props.sendIntents),
  );
  const view = deriveSendQueueView({
    storeState,
    sendIntents: props.sendIntents,
    selectedIntent,
    attachmentsCount: props.attachments.length,
    liveness: props.liveness,
    readOnlyNotes: props.readOnlyNotes,
    sendDisabledReason: props.sendDisabledReason,
    uploading: Boolean(props.uploadState),
  });

  const submit = (): void => {
    if (!view.canSend || view.isOffline || props.readOnlyNotes) return;
    void props.onSend(storeState.summary, view.effectiveIntent);
  };
  useSubmitHandlerBinding(props.submitHandlerRef, submit);

  return (
    <OverlaySurface
      dialogRef={dialogRef}
      className="send-popover"
      stageZIndex="var(--z-panel, 2147483024)"
      placement="sheet-bottom"
      scrim="sheet"
      stageBottomClear={bottomClear}
      floatingStyle={sendPopoverStyle({
        dockSlot: props.dockSlot,
        dockFolded: props.dockFolded,
        dockSafe: props.dockSafe,
        size: interaction.size,
      })}
      interaction={interaction}
      ariaLabel="Send feedback"
      modalFocus={{
        autoFocus: !isCoarsePointer(),
        focusContainer: !isCoarsePointer(),
        restoreSelector: '[data-act="send"]',
        lockScroll: surfaceMode === "sheet",
      }}
      onDismiss={props.onClose}
      onKeyDown={(event) => {
        if (
          (event.metaKey || event.ctrlKey) &&
          event.key === "Enter" &&
          view.canSend
        ) {
          event.preventDefault();
          event.stopPropagation();
          submit();
        }
      }}
    >
      <SurfaceHeader
        className="send-hd"
        title={
          <span className="send-title">
            {view.isOffline ? "Feedback drafts" : "Send"}
          </span>
        }
        closeLabel="Close send popover"
        onClose={props.onClose}
      />
      <div className="send-scroll">
        {view.showQueueBody && (
          <div className="send-body">
            <SendQueueSections
              view={view}
              send={props}
              inputMeta={storeState.inputMeta}
            />
          </div>
        )}
        <SendComposeSection
          send={props}
          view={view}
          store={storeState}
          onSelectIntent={setSelectedIntent}
          onSubmit={submit}
        />
      </div>
      {!props.readOnlyNotes && (
        <div className="send-msg-bar">
          <OptionalMessageField
            summary={storeState.summary}
            onChangeSummary={props.onChangeSummary}
          />
        </div>
      )}
      <SendFooterBar
        send={props}
        view={view}
        sending={storeState.sending}
        onSubmit={submit}
      />
    </OverlaySurface>
  );
}
