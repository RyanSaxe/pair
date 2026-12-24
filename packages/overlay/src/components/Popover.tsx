/**
 * Zero-effect document-anchored Note / Ask / Thread popover with whisper-quiet
 * header chrome, hairline Composer, adaptive wide thread sizing, inline
 * submitted-note outcome cards, and per-line text target highlights.
 */
import type { MouseEvent, ReactElement } from "react";
import { useRef, useState } from "react";
import {
  Check,
  EyeOff,
  MessageSquare,
  RotateCcw,
  Sparkles,
  Trash2,
} from "lucide-react";
import type {
  Attachment,
  DeliveryReceipt,
  Note,
  Submission,
  Thread,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import { formatAnchorLabel } from "../anchors.ts";
import {
  edgeOfSlot,
  readSafeInsets,
  type DockSlot,
  type SafeInsets,
} from "../dock/dockGeometry.ts";
import { useSurfaceInteraction } from "../hooks/surfaceInteraction.ts";
import {
  captureExternalFocus,
  usePopoverLifecycle,
} from "../hooks/useAnnotationLifecycle.ts";
import { useLayoutTick } from "../hooks/usePinLifecycle.ts";
import { renderBlockMarkdown, renderInlineMarkdown } from "../lib/markdown.tsx";
import {
  isTargetAnchorHidden,
  popoverMeta,
  resolveLockedPopoverLayout,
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
import type { PopoverDraft, PopoverEdit } from "../store/overlayStore.ts";
import {
  findNoteOutcome,
  hasWideHtmlContent,
  OUTCOME_DOT_CLASS,
  OUTCOME_LABEL,
  popoverTargetIdentity,
  type PopoverTarget,
} from "../store/reviewHelpers.ts";
import type { WakeRetryRequest } from "../transport.ts";
import { useVisualViewportSelect } from "../viewport.ts";
import { AttachmentStrip } from "./AttachmentStrip.tsx";
import { Composer } from "./Composer.tsx";
import { OverlaySurface, SurfaceHeader } from "./OverlaySurface.tsx";
import { ThreadMessages } from "./ThreadMessages.tsx";

export interface PopoverProps {
  target: PopoverTarget;
  instanceKey?: string;
  draft: PopoverDraft;
  apiBase: string;
  theme?: "light" | "dark";
  submissions?: readonly Submission[];
  artifactId?: string;
  currentRoute?: string;
  dockSlot?: DockSlot;
  dockFolded?: boolean;
  dockSafe?: SafeInsets;
  statusText?: string;
  errorMessage?: string | null;
  submitting?: boolean;
  readOnlyNotes?: boolean;
  isLive?: boolean;
  autoFocusComposer?: boolean;
  highlightQuery?: string;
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

const threadNeedsWideWidth = (thread: Thread | null): boolean =>
  Boolean(
    thread?.messages.some(
      (msg) =>
        Boolean(msg.tsx?.trim()) || hasWideHtmlContent(msg.html, msg.markdown),
    ),
  );

function hasReviewerDeliveryFailure(thread: Thread): boolean {
  const last = thread.messages.at(-1);
  if (last?.author !== "reviewer") return false;
  return (
    last.delivery?.state === "wake_failed" ||
    last.delivery?.state === "wake_unavailable"
  );
}

function shouldShowOfflineAskNotice(
  p: PopoverProps,
  meta: PopoverMeta,
  thread: Thread | null,
): boolean {
  if (p.isLive !== false) return false;
  if (p.target.kind === "new") return meta.mode === "ask";
  if (!thread || hasReviewerDeliveryFailure(thread)) return false;
  return thread.messages.at(-1)?.author === "reviewer" || !thread.resolved;
}

function resolvePopoverSheetClear(
  dockSlot: DockSlot | undefined,
  dockFolded: boolean | undefined,
): { topClear: number; bottomClear: number } {
  const side = edgeOfSlot(dockSlot ?? "rm");
  if (side === "top") return { topClear: 58, bottomClear: 0 };
  if (side === "bottom") {
    return { topClear: 0, bottomClear: dockFolded ? 56 : 64 };
  }
  return { topClear: 0, bottomClear: 0 };
}

function formatOriginRouteLabel(route: string, pageId?: string): string {
  if (pageId) return pageId;
  const match = /\/p\/([^/?#]+)$/.exec(route);
  if (!match?.[1]) return route;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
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

function persistJumpState(p: PopoverProps, clear = false): void {
  if (!p.artifactId) return;
  if (clear) {
    if (p.target.kind === "new") clearPendingDraft(p.artifactId);
    else clearPendingOpen(p.artifactId);
    return;
  }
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

function HiddenAnchorStrip(props: {
  p: PopoverProps;
  meta: PopoverMeta;
}): ReactElement {
  const origin = buildHiddenOriginInfo(props.p, props.meta);
  const handleJump = (ev: MouseEvent<HTMLAnchorElement>): void => {
    if (
      !origin?.href ||
      ev.button !== 0 ||
      ev.metaKey ||
      ev.ctrlKey ||
      ev.shiftKey ||
      ev.altKey
    ) {
      return;
    }
    persistJumpState(props.p, false);
    if (tryInPlaceHostNavigation(origin.href).prevented) {
      ev.preventDefault();
      persistJumpState(props.p, true);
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

function SubmittedNoteView(props: {
  note: Note;
  submissions: readonly Submission[];
  apiBase: string;
  readOnlyNotes?: boolean;
  onPreviewAttachment: (att: Attachment, editable: boolean) => void;
  onDelete: () => void;
}): ReactElement {
  const { note } = props;
  const outcome = findNoteOutcome(note.id, props.submissions);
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
      <AttachmentStrip
        attachments={note.attachments}
        apiBase={props.apiBase}
        className="sh-atts"
        itemClassName="sh-att"
        onPreviewAttachment={(att) => props.onPreviewAttachment(att, false)}
      />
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

function NewTargetBoxes(props: {
  target: PopoverTarget;
  mode: "note" | "ask";
  anchorHidden: boolean;
  currentRoute?: string;
  artifactId?: string;
}): ReactElement | null {
  if (
    props.anchorHidden ||
    props.target.kind !== "new" ||
    props.target.anchor.kind === "page"
  ) {
    return null;
  }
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
          data-kind={
            props.target.kind === "new" ? props.target.anchor.kind : undefined
          }
          data-mode={props.mode}
          style={{
            left: `${rect.left + window.scrollX}px`,
            top: `${rect.top + window.scrollY}px`,
            width: `${rect.width}px`,
            height: `${rect.height}px`,
          }}
        />
      ))}
    </>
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
      data-tip="Ask the agent now"
      onMouseDown={(event) => event.preventDefault()}
      onClick={p.onAskNow}
    >
      <Sparkles size={12} aria-hidden="true" />
      <span>Ask now</span>
    </button>
  );
}

function PopoverHeaderActions(props: {
  p: PopoverProps;
  thread: Thread | null;
}): ReactElement {
  const { p, thread } = props;
  const isEditableNote =
    p.target.kind === "note" && !p.target.note.submittedIn && !p.readOnlyNotes;
  const resolveLabel = thread?.resolved ? "Reopen" : "Resolve";
  return (
    <>
      {thread && p.onToggleResolve && (
        <button
          type="button"
          className="icon-btn"
          data-tip={resolveLabel}
          aria-label={resolveLabel}
          onClick={p.onToggleResolve}
        >
          {thread.resolved ? <RotateCcw size={14} /> : <Check size={15} />}
        </button>
      )}
      {isEditableNote && (
        <button
          type="button"
          className="icon-btn danger"
          data-tip="Delete note"
          aria-label="Delete note"
          onClick={p.onDelete}
        >
          <Trash2 size={14} />
        </button>
      )}
    </>
  );
}

function PopoverHeader(props: {
  p: PopoverProps;
  mode: "note" | "ask";
  thread: Thread | null;
  anchorText: string;
}): ReactElement {
  const { p, mode, thread } = props;
  return (
    <SurfaceHeader
      className="pop-whisper-hd"
      actionsClassName="pop-whisper-actions"
      actions={<PopoverHeaderActions p={p} thread={thread} />}
      closeLabel="Close"
      onClose={p.onClose}
    >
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
    </SurfaceHeader>
  );
}

function PopoverNotices(props: {
  offlineAskNotice: boolean;
  errorMessage?: string | null;
  submitting?: boolean;
  onRetry: () => void;
}): ReactElement {
  return (
    <>
      <div
        className="pop-notice-fold"
        data-open={props.offlineAskNotice ? "true" : "false"}
        aria-hidden={!props.offlineAskNotice || undefined}
        inert={!props.offlineAskNotice || undefined}
      >
        <div className="pop-notice-fold-inner">
          <output className="pop-offline-note" aria-live="polite">
            <span className="status-dot" aria-hidden="true" />
            <span>
              No agent connected · Your question will be saved locally
            </span>
          </output>
        </div>
      </div>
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

function PopoverComposerSlot(props: {
  p: PopoverProps;
  meta: PopoverMeta;
  thread: Thread | null;
  fillComposer: boolean;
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
      fill={props.fillComposer}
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
        highlightQuery={p.highlightQuery}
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
  return (
    <SubmittedNoteView
      note={submittedNote}
      submissions={p.submissions ?? []}
      apiBase={p.apiBase}
      readOnlyNotes={p.readOnlyNotes}
      onPreviewAttachment={p.onPreviewAttachment}
      onDelete={p.onDelete}
    />
  );
}

function PopoverBody(props: {
  p: PopoverProps;
  meta: PopoverMeta;
  thread: Thread | null;
  fillComposer: boolean;
}): ReactElement {
  const { p, meta, thread } = props;
  const submittedNote =
    p.target.kind === "note" && (p.target.note.submittedIn || p.readOnlyNotes)
      ? p.target.note
      : null;
  return (
    <div className="pop-body">
      <PopoverBodyContent p={p} thread={thread} submittedNote={submittedNote} />
      <PopoverNotices
        offlineAskNotice={shouldShowOfflineAskNotice(p, meta, thread)}
        errorMessage={p.errorMessage}
        submitting={p.submitting}
        onRetry={p.onSubmit}
      />
      {!thread?.resolved && !submittedNote && (
        <PopoverComposerSlot
          p={p}
          meta={meta}
          thread={thread}
          fillComposer={props.fillComposer}
        />
      )}
    </div>
  );
}

function buildPopoverDialogAttrs(opts: {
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

function shouldFillComposer(
  thread: Thread | null,
  interaction: { size?: { height?: number }; hasExplicitHeight: boolean },
): boolean {
  if (thread) return false;
  return (
    interaction.size?.height !== undefined || interaction.hasExplicitHeight
  );
}

export function Popover(props: PopoverProps): ReactElement {
  useLayoutTick(true);
  const [prevExternalFocus] = useState<HTMLElement | null>(
    captureExternalFocus,
  );
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const idKey = props.instanceKey ?? popoverTargetIdentity(props.target);
  const thread = props.target.kind === "thread" ? props.target.thread : null;
  const wide = threadNeedsWideWidth(thread);
  const anchorHidden = isTargetAnchorHidden(
    props.target,
    props.currentRoute,
    props.artifactId,
  );
  const safe = props.dockSafe ?? readSafeInsets();
  const { topClear, bottomClear } = resolvePopoverSheetClear(
    props.dockSlot,
    props.dockFolded,
  );
  const interaction = useSurfaceInteraction({
    key: thread ? "thread" : "popover",
    surfaceRef: dialogRef,
    resetKey: idKey,
    bottomPad: bottomClear + safe.bottom + 12,
    onCollapse: props.onClose,
  });
  const layoutInput = {
    target: props.target,
    idKey,
    wide,
    dockSlot: props.dockSlot,
    dockFolded: props.dockFolded,
    dockSafe: props.dockSafe,
    currentRoute: props.currentRoute,
    artifactId: props.artifactId,
    size: interaction.size,
  };
  const [lockedLayout, setLockedLayout] = useState<LockedDesktopLayout | null>(
    () => resolveLockedPopoverLayout(layoutInput, null).nextLocked,
  );
  const { style, nextLocked } = resolveLockedPopoverLayout(
    layoutInput,
    lockedLayout,
  );
  if (nextLocked !== lockedLayout) setLockedLayout(nextLocked);
  const meta = popoverMeta(props.target);

  usePopoverLifecycle({
    dialogRef,
    suppressComposerFocus: props.autoFocusComposer === false,
    prevExternalFocus,
    anchorHidden,
    anchor: meta.anchor,
  });

  const surfaceMode = useVisualViewportSelect((v) => v.surfaceMode);
  const isDocAnchored = style.position === "absolute";
  const dialogAttrs = buildPopoverDialogAttrs({
    mode: meta.mode,
    hasThread: Boolean(thread),
    wide,
    anchoredDoc: isDocAnchored,
    resizing: interaction.resizing,
    dragging: interaction.dragging,
  });

  return (
    <>
      <NewTargetBoxes
        target={props.target}
        mode={meta.mode}
        anchorHidden={anchorHidden}
        currentRoute={props.currentRoute}
        artifactId={props.artifactId}
      />
      <OverlaySurface
        dialogRef={dialogRef}
        className="popover"
        stageZIndex="var(--z-popover, 2147483020)"
        placement={isDocAnchored ? "doc" : "sheet-top"}
        scrim="none"
        stageTopClear={topClear}
        stageBottomClear={bottomClear}
        floatingStyle={style}
        dialogAttrs={dialogAttrs}
        interaction={interaction}
        modalFocus={
          surfaceMode === "sheet"
            ? { autoFocus: false, focusContainer: false, lockScroll: true }
            : false
        }
      >
        <PopoverHeader
          p={props}
          mode={meta.mode}
          thread={thread}
          anchorText={formatAnchorLabel(meta.anchor, true)}
        />
        {anchorHidden && <HiddenAnchorStrip p={props} meta={meta} />}
        <PopoverBody
          p={props}
          meta={meta}
          thread={thread}
          fillComposer={shouldFillComposer(thread, interaction)}
        />
      </OverlaySurface>
    </>
  );
}
