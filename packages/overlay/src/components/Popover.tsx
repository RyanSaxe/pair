/**
 * Document-anchored Note / Ask / Thread popover with whisper-quiet header
 * chrome, Claude-style hairline Composer, adaptive wide thread sizing (up to
 * 512px for tables/code), inline submitted-note outcome cards above folded
 * original notes, dark-ink minimize chip with live agent status, and per-line
 * text target highlights.
 */
import type { CSSProperties, MouseEvent, ReactElement } from "react";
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
  popoverTargetIdentity,
  scrollAnchorIfOffscreen,
  type PopoverTarget,
} from "../actions.ts";
import { formatAnchorLabel } from "../anchors.ts";
import { syncActiveElementTarget } from "../highlights.ts";
import type { DockPlace, SafeInsets } from "../hooks/useDockPosition.ts";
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
  isOverlayTextInputFocused,
  isTargetAnchorHidden,
  minimizedChipStyle,
  popoverMeta,
  resolveLockedPopoverLayout,
  resolveMobilePopoverBottomPad,
  resolveTargetLineRects,
  type LockedDesktopLayout,
  type PopoverMeta,
} from "../popoverLayout.ts";
import {
  anchorMatchesRoute,
  buildArtifactRouteUrl,
  clearPendingDraft,
  clearPendingOpen,
  resolveAnchorRoute,
  savePendingDraft,
  savePendingOpen,
  tryInPlaceHostNavigation,
} from "../route.ts";
import type { PopoverDraft, PopoverEdit } from "../state/surface.ts";
import { attachmentUrl, type WakeRetryRequest } from "../transport.ts";
import { isCompactViewport, readVisualBox } from "../viewport.ts";
import { Composer } from "./Composer.tsx";
import { ResizeHandles } from "./ResizeHandles.tsx";
import { SheetGrabber } from "./SheetGrabber.tsx";
import { ThreadMessages } from "./ThreadMessages.tsx";

export interface PopoverProps {
  target: PopoverTarget;
  instanceKey?: string;
  draft: PopoverDraft;
  minimized: boolean;
  apiBase: string;
  theme?: "light" | "dark";
  submissions?: readonly Submission[];
  artifactId?: string;
  currentRoute?: string;
  dockPlace?: DockPlace;
  dockFolded?: boolean;
  dockSafe?: SafeInsets;
  hasStatusPill?: boolean;
  statusText?: string;
  errorMessage?: string | null;
  submitting?: boolean;
  readOnlyNotes?: boolean;
  isLive?: boolean;
  autoFocusComposer?: boolean;
  onEdit: (edit: PopoverEdit) => void;
  onSubmit: () => void;
  onAskNow?: () => void;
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

function PopoverResolveButton(props: {
  resolved: boolean;
  onToggleResolve: () => void;
}): ReactElement {
  const label = props.resolved ? "Reopen" : "Resolve";
  return (
    <button
      type="button"
      className="icon-btn"
      data-tip={label}
      aria-label={label}
      onClick={props.onToggleResolve}
    >
      {props.resolved ? <RotateCcw size={14} /> : <Check size={15} />}
    </button>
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
  const thread = target.kind === "thread" ? target.thread : null;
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
      {thread?.resolved && <span className="pop-resolved-badge">Resolved</span>}
      <span className="pop-whisper-actions">
        {thread && props.onToggleResolve && (
          <PopoverResolveButton
            resolved={thread.resolved}
            onToggleResolve={props.onToggleResolve}
          />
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

function renderAskNowSlot(p: PopoverProps): ReactElement | undefined {
  if (
    p.target.kind !== "note" ||
    p.target.note.submittedIn ||
    p.readOnlyNotes ||
    !p.onAskNow
  ) {
    return undefined;
  }
  const disabled =
    Boolean(p.submitting) ||
    (p.draft.text.trim().length === 0 && p.draft.attachments.length === 0);
  return (
    <button
      type="button"
      className="pop-ask-now"
      disabled={disabled}
      data-tip="Convert to a live thread and wake the agent now"
      title="Convert to a live thread and wake the agent now"
      onClick={p.onAskNow}
    >
      <Sparkles size={12} aria-hidden="true" />
      <span>Ask now</span>
    </button>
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
      rightSlot={renderAskNowSlot(p)}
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

function formatOriginRouteLabel(route: string, pageId?: string): string {
  if (pageId) return pageId;
  const pageMatch = /\/p\/([^/?#]+)$/.exec(route);
  if (pageMatch?.[1]) {
    try {
      return decodeURIComponent(pageMatch[1]);
    } catch {
      return pageMatch[1];
    }
  }
  return route;
}

function buildHiddenOriginInfo(
  p: PopoverProps,
  meta: PopoverMeta,
): { label: string; href: string } | null {
  if (p.currentRoute === undefined || meta.anchor.kind === "page") return null;
  if (anchorMatchesRoute(meta.anchor, p.currentRoute, p.artifactId)) {
    return null;
  }
  const targetRoute = resolveAnchorRoute(meta.anchor, p.artifactId);
  if (!targetRoute) return null;
  const label = formatOriginRouteLabel(targetRoute, meta.anchor.pageId);
  if (!p.artifactId) return { label, href: "" };
  const baseHref = buildArtifactRouteUrl(p.artifactId, targetRoute);
  if (p.target.kind === "note") {
    return {
      label,
      href: `${baseHref}#note=${encodeURIComponent(p.target.note.id)}`,
    };
  }
  if (p.target.kind === "thread") {
    return {
      label,
      href: `${baseHref}#thread=${encodeURIComponent(p.target.thread.id)}`,
    };
  }
  return { label, href: baseHref };
}

function persistJumpState(p: PopoverProps): void {
  if (!p.artifactId) return;
  if (p.target.kind === "new") {
    savePendingDraft(p.artifactId, {
      mode: p.target.mode,
      anchor: p.target.anchor,
      rect: p.target.rect,
      draft: p.draft,
      route: resolveAnchorRoute(p.target.anchor, p.artifactId),
    });
    return;
  }
  const id = p.target.kind === "note" ? p.target.note.id : p.target.thread.id;
  savePendingOpen(p.artifactId, { kind: p.target.kind, id });
}

function clearPersistedJumpState(p: PopoverProps): void {
  if (!p.artifactId) return;
  if (p.target.kind === "new") clearPendingDraft(p.artifactId);
  else clearPendingOpen(p.artifactId);
}

function isPlainPrimaryClick(ev: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    ev.button === 0 && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey && !ev.altKey
  );
}

function HiddenAnchorStrip(props: {
  p: PopoverProps;
  meta: PopoverMeta;
}): ReactElement {
  const origin = buildHiddenOriginInfo(props.p, props.meta);
  const { p } = props;
  const handleJump = (ev: MouseEvent<HTMLAnchorElement>): void => {
    if (!origin?.href || !isPlainPrimaryClick(ev)) return;
    persistJumpState(p);
    if (tryInPlaceHostNavigation(origin.href).prevented) {
      ev.preventDefault();
      clearPersistedJumpState(p);
    }
  };
  return (
    <div className="pop-hidden-strip">
      <EyeOff size={11} aria-hidden="true" />
      <span className="pop-hidden-text">
        {origin
          ? `Hidden on this page · ${origin.label}`
          : "Quoted item is hidden in the current view"}
      </span>
      {origin?.href && (
        <a href={origin.href} className="pop-hidden-jump" onClick={handleJump}>
          Go to page
        </a>
      )}
    </div>
  );
}

function ExpandedPopover(props: {
  p: PopoverProps;
  idKey: string;
  meta: PopoverMeta;
  anchorText: string;
  anchorHidden: boolean;
  wide: boolean;
  placeAtTop: boolean;
  typingActive: boolean;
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
        ...(props.typingActive ? undefined : sheetResize.style),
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
      {props.anchorHidden && <HiddenAnchorStrip p={p} meta={meta} />}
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
  anchorHidden: boolean;
  currentRoute?: string;
  artifactId?: string;
}): ReactElement | null {
  const newElementAnchor =
    !props.anchorHidden &&
    props.target.kind === "new" &&
    props.target.anchor.kind === "element"
      ? props.target.anchor
      : null;
  useEffect(
    () => syncActiveElementTarget(newElementAnchor, props.mode),
    [newElementAnchor, props.mode],
  );
  if (
    props.anchorHidden ||
    props.target.kind !== "new" ||
    props.target.anchor.kind === "page" ||
    props.target.anchor.kind === "element"
  ) {
    return null;
  }
  const anchorKind = props.target.anchor.kind;
  const outset = 0;
  const lineRects = resolveTargetLineRects(
    props.target,
    props.currentRoute,
    props.artifactId,
  );
  if (lineRects.length === 0) return null;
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

function isMobileTypingActive(compact: boolean): boolean {
  return (
    compact && (readVisualBox().keyboardOpen || isOverlayTextInputFocused())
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
  const idKey = props.instanceKey ?? popoverTargetIdentity(props.target);
  const wide = threadNeedsWideWidth(
    props.target.kind === "thread" ? props.target.thread : null,
  );
  const surfaceKey = props.target.kind === "thread" ? "thread" : "popover";
  const resize = useResizableSurface(surfaceKey);
  const anchorHidden = isTargetAnchorHidden(
    props.target,
    props.currentRoute,
    props.artifactId,
  );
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
    dockSafe: props.dockSafe,
    hasStatusPill: props.hasStatusPill,
    currentRoute: props.currentRoute,
    artifactId: props.artifactId,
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
  const prevHiddenRef = useRef(anchorHidden);
  useEffect(() => {
    if (prevHiddenRef.current && !anchorHidden) {
      scrollAnchorIfOffscreen(meta.anchor);
    }
    prevHiddenRef.current = anchorHidden;
  }, [anchorHidden, meta.anchor]);
  const anchorText = formatAnchorLabel(meta.anchor, true);
  const trimmedDraft = props.draft.text.trim();
  const handleExpand = (): void => {
    scrollAnchorIfOffscreen(meta.anchor);
    props.onEdit({ kind: "set_minimized", minimized: false });
  };

  return (
    <>
      <NewTargetBoxes
        target={props.target}
        mode={meta.mode}
        anchorHidden={anchorHidden}
        currentRoute={props.currentRoute}
        artifactId={props.artifactId}
      />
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
          typingActive={isMobileTypingActive(compact)}
          style={expandedStyle}
          resize={resize}
          sheetResize={sheetResize}
          prevExternalFocus={prevExternalFocus}
        />
      )}
    </>
  );
}
