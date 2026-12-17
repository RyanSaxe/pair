/**
 * Document-anchored Note / Ask / Thread popover with whisper-quiet header
 * chrome, Claude-style hairline Composer, adaptive wide thread sizing (up to
 * 512px for tables/code), inline submitted-note outcome cards above folded
 * original notes, dark-ink minimize chip with live agent status, and per-line
 * text target highlights.
 */
import type { CSSProperties, ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import {
  Check,
  EyeOff,
  FileText,
  Maximize2,
  MessageSquare,
  Minus,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type {
  Attachment,
  DeliveryReceipt,
  Note,
  NoteOutcome,
  Submission,
  Thread,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  findNoteOutcome,
  hasWideHtmlContent,
  OUTCOME_DOT_CLASS,
  OUTCOME_LABEL,
  scrollAnchorIfOffscreen,
  type PopoverTarget,
} from "../actions.ts";
import { formatAnchorLabel } from "../anchors.ts";
import { syncActiveElementTarget } from "../highlights.ts";
import type { DockPlace } from "../hooks/useDockPosition.ts";
import {
  composeSurfaceTranslate,
  surfaceSizeKey,
  useDraggableSurface,
  type DragHandleProps,
} from "../hooks/useDraggableSurface.ts";
import {
  useResizableSurface,
  type ResizableSurface,
} from "../hooks/useResizableSurface.ts";
import {
  useSheetResize,
  type SheetResizeState,
} from "../hooks/useSheetResize.ts";
import { useViewportTick } from "../hooks/useViewportTick.ts";
import { renderBlockMarkdown, renderInlineMarkdown } from "../markdown.tsx";
import {
  initialMobilePlaceAtTop,
  isTargetAnchorHidden,
  minimizedChipStyle,
  popoverMeta,
  resolveLockedPopoverLayout,
  resolveMobilePopoverBottomPad,
  resolveTargetLineRects,
  type LockedDesktopLayout,
  type PopoverMeta,
} from "../popoverLayout.ts";
import type { PopoverDraft, PopoverEdit } from "../state/surface.ts";
import { attachmentUrl, type WakeRetryRequest } from "../transport.ts";
import { isCompactViewport } from "../viewport.ts";
import { Composer } from "./Composer.tsx";
import { ResizeHandles } from "./ResizeHandles.tsx";
import { SheetGrabber } from "./SheetGrabber.tsx";
import { ThreadMessages } from "./ThreadMessages.tsx";

export interface PopoverProps {
  target: PopoverTarget;
  draft: PopoverDraft;
  minimized: boolean;
  apiBase: string;
  theme?: "light" | "dark";
  submissions?: readonly Submission[];
  currentRoute?: string;
  dockPlace?: DockPlace;
  dockFolded?: boolean;
  hasStatusPill?: boolean;
  statusText?: string;
  errorMessage?: string | null;
  submitting?: boolean;
  readOnlyNotes?: boolean;
  isLive?: boolean;
  autoFocusComposer?: boolean;
  onEdit: (edit: PopoverEdit) => void;
  onSubmit: () => void;
  onClose: () => void;
  onDelete: () => void;
  onPickOption?: (option: ThreadOption) => void;
  onToggleResolve?: () => void;
  onReaction?: (messageId: string, emoji: string) => void;
  onToggleIncludeInReview?: () => void;
  onUploadImage: (file: File) => void;
  onPreviewAttachment: (att: Attachment, editable: boolean) => void;
  onEditDrawing: (att: Attachment) => void;
  onOpenDraw: () => void;
  onRetryWake?: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}

function targetIdentity(target: PopoverTarget): string {
  if (target.kind === "note") return `note:${target.note.id}`;
  if (target.kind === "thread") return `thread:${target.thread.id}`;
  const { anchor } = target;
  if (anchor.kind === "text") {
    return `new:text:${anchor.selector}:${anchor.quote}:${anchor.occurrence}`;
  }
  if (anchor.kind === "page") return `new:page:${anchor.route ?? "/"}`;
  if (anchor.kind === "element") return `new:el:${anchor.selector}`;
  return `new:reg:${anchor.hostSelector}:${anchor.relBox.x}:${anchor.relBox.y}`;
}

function minimizedChipTitle(
  target: PopoverTarget,
  metaTitle: string,
  hasDraftText: boolean,
): string {
  if (target.kind !== "new") return metaTitle;
  const prefix = hasDraftText ? "Draft" : "New";
  return `${prefix} ${target.mode}`;
}

function threadNeedsWideWidth(thread: Thread | null): boolean {
  if (!thread) return false;
  return thread.messages.some(
    (msg) =>
      Boolean(msg.tsx?.trim()) || hasWideHtmlContent(msg.html, msg.markdown),
  );
}

function PopoverWhisperHeader(props: {
  target: PopoverTarget;
  mode: "note" | "ask";
  anchorText: string;
  readOnlyNotes?: boolean;
  dragHandleProps: DragHandleProps;
  onEdit: (edit: PopoverEdit) => void;
  onToggleResolve?: () => void;
  onDelete: () => void;
  onClose: () => void;
}): ReactElement {
  const { target, mode } = props;
  const isThread = target.kind === "thread";
  const isEditableNote =
    target.kind === "note" && !target.note.submittedIn && !props.readOnlyNotes;
  return (
    <div className="pop-whisper-hd" {...props.dragHandleProps}>
      <span className="ctx pop-whisper-quote">
        {mode === "ask" ? (
          <Sparkles size={13} className="whisper-ic ask" aria-hidden="true" />
        ) : (
          <MessageSquare
            size={13}
            className="whisper-ic note"
            aria-hidden="true"
          />
        )}
        <q>{props.anchorText}</q>
      </span>
      <span className="pop-whisper-actions">
        {isThread && props.onToggleResolve && (
          <button
            type="button"
            className="icon-btn"
            data-tip={target.thread.resolved ? "Reopen" : "Resolve"}
            aria-label={target.thread.resolved ? "Reopen" : "Resolve"}
            onClick={props.onToggleResolve}
          >
            {target.thread.resolved ? (
              <RotateCcw size={14} />
            ) : (
              <Check size={15} />
            )}
          </button>
        )}
        {isEditableNote && (
          <button
            type="button"
            className="icon-btn danger"
            data-tip="Delete note"
            aria-label="Delete note"
            onClick={props.onDelete}
          >
            <Trash2 size={14} />
          </button>
        )}
        <button
          type="button"
          className="icon-btn"
          data-tip="Minimize"
          aria-label="Minimize popover"
          onClick={() =>
            props.onEdit({ kind: "set_minimized", minimized: true })
          }
        >
          <Minus size={15} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Close"
          onClick={props.onClose}
        >
          <X size={15} />
        </button>
      </span>
    </div>
  );
}

function SubmittedNoteView(props: {
  note: Note;
  outcome: NoteOutcome | null;
  apiBase: string;
  readOnlyNotes?: boolean;
  onPreviewAttachment: (att: Attachment, editable: boolean) => void;
  onDelete: () => void;
}): ReactElement {
  const { note, outcome } = props;
  const dotCls = outcome
    ? OUTCOME_DOT_CLASS[outcome.result]
    : "status-dot is-ok";
  let footerLabel = "Sent in review";
  if (outcome) footerLabel = "Addressed in latest update";
  else if (props.readOnlyNotes) footerLabel = "Read-only snapshot";
  return (
    <div className="submitted-note-body">
      {outcome ? (
        <>
          <div className="note-outcome-card" data-result={outcome.result}>
            <div className="note-outcome-hd">
              <span className={dotCls} aria-hidden="true" />
              <b>Agent · {OUTCOME_LABEL[outcome.result]}</b>
            </div>
            <div className="note-outcome-text">
              {renderInlineMarkdown(outcome.text)}
            </div>
          </div>
          <details className="orig-note-fold">
            <summary>Original note</summary>
            <div className="orig-note-content">
              {renderBlockMarkdown(note.text)}
            </div>
          </details>
        </>
      ) : (
        <div className="orig-note-content">
          {renderBlockMarkdown(note.text)}
        </div>
      )}
      {note.attachments.length > 0 && (
        <div className="sh-atts">
          {note.attachments.map((att) =>
            att.kind === "file" ? (
              <a
                key={att.id}
                href={attachmentUrl(att, props.apiBase)}
                target="_blank"
                rel="noopener noreferrer"
                className="att-file-chip"
              >
                <FileText size={13} aria-hidden="true" />
                <span>{att.fileName}</span>
              </a>
            ) : (
              <button
                key={att.id}
                type="button"
                className="sh-att"
                aria-label="Preview attachment"
                onClick={() => props.onPreviewAttachment(att, false)}
              >
                <img
                  src={attachmentUrl(att, props.apiBase)}
                  alt={att.fileName || "Attachment"}
                />
              </button>
            ),
          )}
        </div>
      )}
      <div className="submitted-note-ft">
        <span>{footerLabel}</span>
        {!props.readOnlyNotes && (
          <button
            type="button"
            className="btn-link danger"
            onClick={props.onDelete}
          >
            Remove
          </button>
        )}
      </div>
    </div>
  );
}

function hasLastReviewerDeliveryBanner(thread: Thread | null): boolean {
  const last = thread?.messages.at(-1);
  if (last?.author !== "reviewer") return false;
  const state = last.delivery?.state;
  return state === "wake_failed" || state === "wake_unavailable";
}

function shouldShowOfflineAskNotice(
  p: PopoverProps,
  meta: PopoverMeta,
  thread: Thread | null,
): boolean {
  if (p.isLive !== false) return false;
  if (p.target.kind === "new") return meta.mode === "ask";
  if (!thread || hasLastReviewerDeliveryBanner(thread)) return false;
  return thread.messages.at(-1)?.author === "reviewer" || !thread.resolved;
}

function PopoverNotices(props: {
  offlineAskNotice: boolean;
  errorMessage?: string | null;
  submitting?: boolean;
  onRetry: () => void;
}): ReactElement {
  return (
    <>
      {props.offlineAskNotice && (
        <output className="pop-offline-note" aria-live="polite">
          <span className="status-dot" aria-hidden="true" />
          <span>No agent connected · Your question will be saved locally</span>
        </output>
      )}
      {props.errorMessage && (
        <div className="inline-error" role="alert">
          <span>{props.errorMessage}</span>
          <button
            type="button"
            className="inline-warn-btn"
            disabled={props.submitting}
            onClick={props.onRetry}
          >
            Retry
          </button>
        </div>
      )}
    </>
  );
}

function MinimizedPopover(props: {
  meta: PopoverMeta;
  title: string;
  preview: string;
  busy?: boolean;
  style: CSSProperties;
  onExpand: () => void;
  onClose: () => void;
}): ReactElement {
  return (
    <section
      className="pop-chip ink"
      data-mode={props.meta.mode}
      data-busy={props.busy ? "true" : undefined}
      aria-label={
        props.meta.mode === "ask" ? "Minimized ask" : "Minimized note"
      }
      style={props.style}
    >
      <button type="button" className="pop-chip-main" onClick={props.onExpand}>
        <span className="pop-chip-badge" aria-hidden="true">
          {props.meta.mode === "ask" ? (
            <Sparkles size={13} />
          ) : (
            <MessageSquare size={13} />
          )}
        </span>
        <span className="pop-chip-title">{props.title}</span>
        <span className="pop-chip-sep" aria-hidden="true">
          ·
        </span>
        {props.busy && (
          <span className="status-dot is-accent is-pulse" aria-hidden="true" />
        )}
        <span className="pop-chip-preview">{props.preview}</span>
      </button>
      <button
        type="button"
        className="icon-btn"
        data-tip="Expand"
        aria-label="Expand popover"
        onClick={props.onExpand}
      >
        <Maximize2 size={14} />
      </button>
      <button
        type="button"
        className="icon-btn"
        data-tip="Close"
        aria-label="Close"
        onClick={props.onClose}
      >
        <X size={15} />
      </button>
    </section>
  );
}

function PopoverBodyContent(props: {
  p: PopoverProps;
  thread: Thread | null;
  submittedNote: Note | null;
}): ReactElement | null {
  const { p, thread, submittedNote } = props;
  if (thread) {
    return (
      <ThreadMessages
        threadId={thread.id}
        messages={thread.messages}
        options={thread.resolved ? undefined : thread.options}
        acknowledgedMessageId={thread.acknowledgedMessageId}
        statusText={p.statusText}
        apiBase={p.apiBase}
        theme={p.theme}
        onPickOption={p.onPickOption}
        onReaction={p.onReaction}
        onPreviewAttachment={(att) => p.onPreviewAttachment(att, false)}
        onRetryWake={p.onRetryWake}
      />
    );
  }
  if (!submittedNote) return null;
  const outcome = findNoteOutcome(submittedNote.id, p.submissions ?? []);
  return (
    <SubmittedNoteView
      note={submittedNote}
      outcome={outcome}
      apiBase={p.apiBase}
      readOnlyNotes={p.readOnlyNotes}
      onPreviewAttachment={p.onPreviewAttachment}
      onDelete={p.onDelete}
    />
  );
}

function PopoverComposerSlot(props: {
  p: PopoverProps;
  meta: PopoverMeta;
  thread: Thread | null;
  fill: boolean;
}): ReactElement {
  const { p, meta, thread } = props;
  return (
    <Composer
      mode={meta.mode}
      value={p.draft.text}
      placeholder={meta.placeholder}
      submitLabel={meta.submitLabel}
      attachments={p.draft.attachments}
      apiBase={p.apiBase}
      focusOnOpen={p.autoFocusComposer !== false}
      fill={props.fill}
      includeInReview={thread?.includeInReview}
      onModeChange={
        p.target.kind === "new" && !p.readOnlyNotes
          ? (mode): void => p.onEdit({ kind: "set_mode", mode })
          : undefined
      }
      onChange={(text) => p.onEdit({ kind: "set_text", text })}
      onSubmit={p.onSubmit}
      onUploadImage={p.onUploadImage}
      onRemoveAttachment={(id) => p.onEdit({ kind: "remove_attachment", id })}
      onPreviewAttachment={(att) => p.onPreviewAttachment(att, true)}
      onEditDrawing={p.onEditDrawing}
      onOpenDraw={p.onOpenDraw}
      onToggleIncludeInReview={
        thread && !p.readOnlyNotes ? p.onToggleIncludeInReview : undefined
      }
    />
  );
}

function resolveExpandedParts(
  target: PopoverTarget,
  readOnlyNotes?: boolean,
): {
  thread: Thread | null;
  submittedNote: Note | null;
  canCompose: boolean;
} {
  const thread = target.kind === "thread" ? target.thread : null;
  const submittedNote =
    target.kind === "note" && (target.note.submittedIn || readOnlyNotes)
      ? target.note
      : null;
  return {
    thread,
    submittedNote,
    canCompose: !thread?.resolved && !submittedNote,
  };
}

function captureExternalFocus(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !active.isConnected) return null;
  if (active === document.body || active === document.documentElement) {
    return null;
  }
  if (active.id === "__pair_overlay_host__") return null;
  return active;
}

function shouldRestoreExternalFocus(): boolean {
  if (typeof document === "undefined") return false;
  const cur = document.activeElement;
  return (
    cur === null ||
    cur === document.body ||
    cur === document.documentElement ||
    cur.id === "__pair_overlay_host__"
  );
}

function shouldFillComposer(
  thread: Thread | null,
  resize: ResizableSurface,
  sheetResize: SheetResizeState,
): boolean {
  if (thread) return false;
  return resize.size?.height !== undefined || sheetResize.hasExplicitHeight;
}

function resolveDialogAttrs(opts: {
  mode: "note" | "ask";
  hasThread: boolean;
  wide: boolean;
  anchoredDoc: boolean;
  resizing: boolean;
  dragging: boolean;
}): Record<string, string | undefined> {
  return {
    "data-mode": opts.mode,
    "data-has-thread": opts.hasThread ? "true" : undefined,
    "data-wide": opts.wide ? "true" : undefined,
    "data-anchored": opts.anchoredDoc ? "doc" : undefined,
    "data-resizing": opts.resizing ? "true" : undefined,
    "data-dragging": opts.dragging ? "true" : undefined,
    "aria-label": opts.mode === "ask" ? "Ask popover" : "Note popover",
  };
}

function ExpandedPopover(props: {
  p: PopoverProps;
  idKey: string;
  meta: PopoverMeta;
  anchorText: string;
  anchorHidden: boolean;
  wide: boolean;
  placeAtTop: boolean;
  style: CSSProperties;
  resize: ResizableSurface;
  sheetResize: SheetResizeState;
  prevExternalFocus: HTMLElement | null;
}): ReactElement {
  const { p, meta, wide, placeAtTop, style, resize, sheetResize } = props;
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const drag = useDraggableSurface({
    surfaceRef: dialogRef,
    resetKey: props.idKey,
    clampKey: surfaceSizeKey(resize.size),
    pauseClamp: resize.resizing,
  });
  const { thread, submittedNote, canCompose } = resolveExpandedParts(
    p.target,
    p.readOnlyNotes,
  );
  const suppressComposerFocus = p.autoFocusComposer === false;
  useEffect(() => {
    if (!suppressComposerFocus) return;
    dialogRef.current?.focus({ preventScroll: true });
  }, [suppressComposerFocus]);
  useEffect(() => {
    const prevFocus = props.prevExternalFocus;
    return (): void => {
      if (prevFocus && prevFocus.isConnected && shouldRestoreExternalFocus()) {
        prevFocus.focus({ preventScroll: true });
      }
    };
  }, [props.prevExternalFocus]);

  const offlineAskNotice = shouldShowOfflineAskNotice(p, meta, thread);
  const fillComposer = shouldFillComposer(thread, resize, sheetResize);
  const dialogAttrs = resolveDialogAttrs({
    mode: meta.mode,
    hasThread: Boolean(thread),
    wide,
    anchoredDoc: style.position === "absolute",
    resizing: resize.resizing || sheetResize.dragging,
    dragging: drag.dragging,
  });

  return (
    <dialog
      ref={dialogRef}
      open
      tabIndex={-1}
      className="popover"
      {...dialogAttrs}
      style={{
        ...style,
        ...sheetResize.style,
        translate: composeSurfaceTranslate({
          resize: resize.shift,
          drag: drag.offset,
        }),
      }}
    >
      {!placeAtTop && <SheetGrabber control={sheetResize.grabber} />}
      <PopoverWhisperHeader
        target={p.target}
        mode={meta.mode}
        anchorText={props.anchorText}
        readOnlyNotes={p.readOnlyNotes}
        dragHandleProps={drag.handleProps}
        onEdit={p.onEdit}
        onToggleResolve={p.onToggleResolve}
        onDelete={p.onDelete}
        onClose={p.onClose}
      />
      {props.anchorHidden && (
        <div className="pop-hidden-strip">
          <EyeOff size={11} aria-hidden="true" />
          <span>Quoted item is hidden in the current view</span>
        </div>
      )}
      <PopoverBodyContent p={p} thread={thread} submittedNote={submittedNote} />
      <PopoverNotices
        offlineAskNotice={offlineAskNotice}
        errorMessage={p.errorMessage}
        submitting={p.submitting}
        onRetry={p.onSubmit}
      />
      {canCompose && (
        <PopoverComposerSlot
          p={p}
          meta={meta}
          thread={thread}
          fill={fillComposer}
        />
      )}
      {placeAtTop && <SheetGrabber control={sheetResize.grabber} />}
      <ResizeHandles control={resize.handles} />
    </dialog>
  );
}

function NewTargetBoxes(props: {
  target: PopoverTarget;
  mode: "note" | "ask";
}): ReactElement | null {
  const newElementAnchor =
    props.target.kind === "new" && props.target.anchor.kind === "element"
      ? props.target.anchor
      : null;
  useEffect(
    () => syncActiveElementTarget(newElementAnchor, props.mode),
    [newElementAnchor, props.mode],
  );
  if (
    props.target.kind !== "new" ||
    props.target.anchor.kind === "page" ||
    props.target.anchor.kind === "element"
  ) {
    return null;
  }
  const anchorKind = props.target.anchor.kind;
  const outset = 0;
  const lineRects = resolveTargetLineRects(props.target);
  return (
    <>
      {lineRects.map((rect) => (
        <div
          key={`${Math.round(rect.left)}:${Math.round(rect.top)}:${Math.round(rect.width)}:${Math.round(rect.height)}`}
          className="target-box"
          data-kind={anchorKind}
          data-mode={props.mode}
          style={{
            left: `${rect.left + window.scrollX - outset}px`,
            top: `${rect.top + window.scrollY - outset}px`,
            width: `${rect.width + outset * 2}px`,
            height: `${rect.height + outset * 2}px`,
          }}
        />
      ))}
    </>
  );
}

export function Popover(props: PopoverProps): ReactElement {
  const compact = isCompactViewport();
  useViewportTick(true, {
    trackPageScroll: false,
    trackVisualViewport: compact,
  });
  const [prevExternalFocus] = useState<HTMLElement | null>(
    captureExternalFocus,
  );
  const [placeAtTop] = useState(() => initialMobilePlaceAtTop(props.target));
  const idKey = targetIdentity(props.target);
  const wide = threadNeedsWideWidth(
    props.target.kind === "thread" ? props.target.thread : null,
  );
  const surfaceKey = props.target.kind === "thread" ? "thread" : "popover";
  const resize = useResizableSurface(surfaceKey);
  const anchorHidden = isTargetAnchorHidden(props.target, props.currentRoute);
  const mobileBottomPad = resolveMobilePopoverBottomPad(
    {
      mobilePlaceAtTop: placeAtTop,
      dockPlace: props.dockPlace,
      dockFolded: props.dockFolded,
      hasStatusPill: props.hasStatusPill,
    },
    anchorHidden,
  );
  const sheetResize = useSheetResize({
    key: surfaceKey,
    edge: placeAtTop ? "bottom" : "top",
    bottomPad: mobileBottomPad,
    onCollapse: () => props.onEdit({ kind: "set_minimized", minimized: true }),
  });
  const layoutInput = {
    target: props.target,
    idKey,
    minimized: props.minimized,
    wide,
    mobilePlaceAtTop: placeAtTop,
    dockPlace: props.dockPlace,
    dockFolded: props.dockFolded,
    hasStatusPill: props.hasStatusPill,
    currentRoute: props.currentRoute,
    size: resize.size,
    sheetExpanded: sheetResize.detent === "expanded" || sheetResize.dragging,
  };
  const [lockedLayout, setLockedLayout] = useState<LockedDesktopLayout | null>(
    () => resolveLockedPopoverLayout(layoutInput, null).nextLocked,
  );
  const { style: expandedStyle, nextLocked } = resolveLockedPopoverLayout(
    layoutInput,
    lockedLayout,
  );
  if (nextLocked !== lockedLayout) setLockedLayout(nextLocked);
  const meta = popoverMeta(props.target);
  const anchorText = formatAnchorLabel(meta.anchor, true);
  const trimmedDraft = props.draft.text.trim();
  const handleExpand = (): void => {
    scrollAnchorIfOffscreen(meta.anchor);
    props.onEdit({ kind: "set_minimized", minimized: false });
  };

  return (
    <>
      <NewTargetBoxes target={props.target} mode={meta.mode} />
      {props.minimized ? (
        <MinimizedPopover
          meta={meta}
          title={minimizedChipTitle(
            props.target,
            meta.title,
            trimmedDraft.length > 0,
          )}
          preview={props.statusText || trimmedDraft || anchorText}
          busy={Boolean(props.statusText)}
          style={minimizedChipStyle({
            dockPlace: props.dockPlace,
            dockFolded: props.dockFolded,
            hasStatusPill: props.hasStatusPill,
          })}
          onExpand={handleExpand}
          onClose={props.onClose}
        />
      ) : (
        <ExpandedPopover
          p={props}
          idKey={idKey}
          meta={meta}
          anchorText={anchorText}
          anchorHidden={anchorHidden}
          wide={wide}
          placeAtTop={placeAtTop}
          style={expandedStyle}
          resize={resize}
          sheetResize={sheetResize}
          prevExternalFocus={prevExternalFocus}
        />
      )}
    </>
  );
}
