import type {
  Attachment,
  Note,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  launchEditStage,
  launchPopoverDrawingStage,
} from "../drawing/stageSession.ts";
import { useOverlayContext } from "../OverlayContext.tsx";
import {
  popoverMeta,
  isTargetAnchorHidden,
  readTopConsoleClearance,
  resolveTargetLineRects,
  resolveLockedPopoverLayout,
  type LockedDesktopLayout,
} from "../popoverLayout.ts";
import {
  IDLE_SURFACE,
  OPTIMISTIC_ID_PREFIX,
  type PopoverEdit,
  type PopoverSurface,
} from "../store/overlayStore.ts";
import {
  activeThreadError,
  activeThreadStatus,
  isWakeDeliveryFailed,
} from "../store/optimisticFeedback.ts";
import {
  hasWideHtmlContent,
  type PopoverTarget,
  findNoteOutcome,
  OUTCOME_DOT_CLASS,
  OUTCOME_LABEL,
} from "../store/anchorReveal.ts";
import { type MouseEvent, type ReactElement, useRef, useState } from "react";
import {
  Check,
  EyeOff,
  MessageSquare,
  RotateCcw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { formatAnchorLabel } from "../anchors.ts";
import {
  tryInPlaceHostNavigation,
  clearPendingDraft,
  clearPendingOpen,
  savePendingDraft,
  savePendingOpen,
  anchorMatchesRoute,
  buildArtifactRouteUrl,
  resolveAnchorRoute,
} from "../route.ts";
import { isPlainPrimaryClick } from "../lib/dom.ts";
import { renderBlockMarkdown, renderInlineMarkdown } from "../lib/markdown.tsx";
import { AttachmentStrip } from "./AttachmentStrip.tsx";
import { Composer } from "./Composer.tsx";
import { Fold, IconButton, InlineError } from "./OverlayControls.tsx";
import { SurfaceHeader, OverlaySurface } from "./OverlaySurface.tsx";
import { ThreadMessages } from "./ThreadMessages.tsx";
import { edgeOfSlot, type DockSlot } from "../dock/dockGeometry.ts";
import { useSurfaceInteraction } from "../hooks/surfaceInteraction.ts";
import {
  captureExternalFocus,
  usePopoverLifecycle,
  useLayoutTick,
} from "../hooks/usePinLifecycle.ts";
import { toDataFlag } from "../store/presentation.ts";
import { useSurfaceMode } from "../viewport.ts";

type PopoverModel = ReturnType<typeof usePopoverModel>;

const threadNeedsWideWidth = (thread: Thread | null): boolean =>
  Boolean(
    thread?.messages.some(
      (msg) =>
        Boolean(msg.tsx?.trim()) || hasWideHtmlContent(msg.html, msg.markdown),
    ),
  );

function needsOfflineAskNotice(
  target: PopoverTarget,
  liveness: string | undefined,
): boolean {
  if (liveness !== "offline" && liveness !== "archived") return false;
  if (target.kind === "new") return target.mode === "ask";
  if (target.kind === "note") return false;
  const last = target.thread.messages.at(-1);
  if (isWakeDeliveryFailed(last)) return false;
  return last?.author === "reviewer" || !target.thread.resolved;
}

function usePopoverModel(popover: PopoverSurface, target: PopoverTarget) {
  const ctx = useOverlayContext();
  const { actions, commands, config, runtime, state, store } = ctx;
  const { readOnlyNotes } = ctx.route;
  const thread: Thread | null = target.kind === "thread" ? target.thread : null;
  const note: Note | null = target.kind === "note" ? target.note : null;
  const isEditableNote = note !== null && !note.submittedIn && !readOnlyNotes;

  return {
    popover,
    target,
    thread,
    note,
    meta: popoverMeta(target),
    draft: popover.draft,
    wide: threadNeedsWideWidth(thread),
    readOnlyNotes,
    isEditableNote,
    submittedNote: isEditableNote ? null : note,
    submissions: state.feedback.submissions,
    artifactId: config.artifactId,
    apiBase: config.apiBase,
    theme: state.theme,
    currentRoute: ctx.currentRoute,
    errorMessage: state.popoverError,
    offlineAskNotice: needsOfflineAskNotice(target, state.liveness),
    submitting:
      commands.isSubmitting() ||
      Boolean(thread?.id.startsWith(OPTIMISTIC_ID_PREFIX)),
    statusText: activeThreadStatus(target, state.feedback.status, {
      artifactId: config.artifactId,
      runs: state.feedback.runs,
    }),
    runError: activeThreadError(target, state.feedback.status, {
      artifactId: config.artifactId,
      runs: state.feedback.runs,
    }),
    edit: (edit: PopoverEdit): void => {
      if (state.popoverError) store.patch({ popoverError: null });
      store.dispatch({ type: "popover_edit", edit });
    },
    submit: (): void =>
      commands.submitPopover({ target, popover, readOnlyNotes }),
    askNow: (): void => {
      if (note) commands.convertNoteToAsk({ note, popover, readOnlyNotes });
    },
    close: (): void => {
      store.patch({ popoverError: null });
      if (commands.isSubmitting()) store.setSurface(IDLE_SURFACE);
      else commands.closePopover(popover, readOnlyNotes);
    },
    deleteNote: (): void => {
      store.patch({ popoverError: null });
      if (note) runtime.deleteNote(note.id);
      store.setSurface(IDLE_SURFACE);
    },
    uploadImage: (file: File): void => {
      void actions
        .uploadFile(file)
        .then((attachment) => {
          if (!attachment) return;
          store.dispatch({
            type: "popover_edit",
            edit: { kind: "add_attachment", attachment },
          });
        })
        .catch(() =>
          runtime.reportError("Could not upload file. Check connection."),
        );
    },
    previewAttachment: (attachment: Attachment, editable: boolean): void =>
      actions.openLightbox(attachment, { kind: "popover", popover, editable }),
    editDrawing: (attachment: Attachment): void =>
      launchEditStage(
        attachment,
        { kind: "popover", popover },
        actions.stageEnv(),
      ),
    openDraw: (): void =>
      launchPopoverDrawingStage(popover, actions.stageEnv()),
  };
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

function buildHiddenOrigin(
  p: PopoverModel,
): { label: string; href: string } | null {
  const { anchor } = p.meta;
  if (
    anchor.kind === "page" ||
    anchorMatchesRoute(anchor, p.currentRoute, p.artifactId)
  ) {
    return null;
  }
  const route = resolveAnchorRoute(anchor, p.artifactId);
  if (!route) return null;
  const itemId = p.thread?.id ?? p.note?.id;
  const hash = itemId ? `#${p.target.kind}=${encodeURIComponent(itemId)}` : "";
  return {
    label: formatOriginRouteLabel(route, anchor.pageId),
    href: `${buildArtifactRouteUrl(p.artifactId, route)}${hash}`,
  };
}

function saveJumpState({ artifactId, target, draft }: PopoverModel): void {
  if (target.kind !== "new") {
    const id = target.kind === "note" ? target.note.id : target.thread.id;
    savePendingOpen(artifactId, { kind: target.kind, id });
    return;
  }
  savePendingDraft(artifactId, {
    mode: target.mode,
    anchor: target.anchor,
    rect: target.rect,
    draft,
    route: resolveAnchorRoute(target.anchor, artifactId),
  });
}

function HiddenAnchorStrip(props: { p: PopoverModel }): ReactElement {
  const { p } = props;
  const origin = buildHiddenOrigin(p);
  const handleJump = (ev: MouseEvent<HTMLAnchorElement>): void => {
    if (!origin || !isPlainPrimaryClick(ev.nativeEvent)) return;
    saveJumpState(p);
    if (!tryInPlaceHostNavigation(origin.href).prevented) return;
    ev.preventDefault();
    if (p.target.kind === "new") clearPendingDraft(p.artifactId);
    else clearPendingOpen(p.artifactId);
  };
  return (
    <div className="pop-hidden-strip ov-row ov-fg-3 ov-gap-6">
      <EyeOff size={11} aria-hidden="true" />
      <span className="ov-truncate ov-fill">
        {origin
          ? `Hidden on this page · ${origin.label}`
          : "Quoted item is hidden in the current view"}
      </span>
      {origin && (
        <a
          href={origin.href}
          className="pop-hidden-jump ov-fixed ov-nowrap"
          onClick={handleJump}
        >
          Go to page
        </a>
      )}
    </div>
  );
}

function SubmittedNoteView(props: {
  readonly p: PopoverModel;
  readonly note: Note;
}): ReactElement {
  const { p, note } = props;
  const outcome = findNoteOutcome(note.id, p.submissions);
  const original = (
    <div className="orig-note-content ov-fg">
      {renderBlockMarkdown(note.text)}
    </div>
  );
  let footerLabel = "Sent in review";
  if (outcome) footerLabel = "Addressed in latest update";
  else if (p.readOnlyNotes) footerLabel = "Read-only snapshot";
  return (
    <div className="submitted-note-body ov-col ov-gap-8">
      {outcome ? (
        <>
          <div
            className="note-outcome-card ov-col ov-gap-4"
            data-result={outcome.result}
          >
            <div className="note-outcome-hd ov-row ov-gap-6">
              <span
                className={OUTCOME_DOT_CLASS[outcome.result]}
                aria-hidden="true"
              />
              <b>Agent · {OUTCOME_LABEL[outcome.result]}</b>
            </div>
            <div className="note-outcome-text ov-fg">
              {renderInlineMarkdown(outcome.text)}
            </div>
          </div>
          <details className="orig-note-fold ov-fg-2">
            <summary>Original note</summary>
            {original}
          </details>
        </>
      ) : (
        original
      )}
      <AttachmentStrip
        attachments={note.attachments}
        apiBase={p.apiBase}
        className="sh-atts ov-row ov-gap-6"
        itemClassName="sh-att"
        onPreviewAttachment={(att) => p.previewAttachment(att, false)}
      />
      <div className="submitted-note-ft ov-split ov-fg-3 ov-gap-8">
        <span>{footerLabel}</span>
        {!p.readOnlyNotes && (
          <button
            type="button"
            className="btn-link ov-inline ov-fg-2 ov-gap-4 danger"
            onClick={p.deleteNote}
          >
            Remove
          </button>
        )}
      </div>
    </div>
  );
}

function HeaderActions(props: { p: PopoverModel }): ReactElement {
  const { p } = props;
  const { runtime } = useOverlayContext();
  const { thread } = p;
  return (
    <>
      {thread && (
        <IconButton
          tip
          label={thread.resolved ? "Reopen" : "Resolve"}
          icon={thread.resolved ? <RotateCcw size={14} /> : <Check size={15} />}
          onClick={() => runtime.resolveThread(thread.id, !thread.resolved)}
        />
      )}
      {p.isEditableNote && (
        <IconButton
          tip
          className="icon-btn danger"
          label="Delete note"
          icon={<Trash2 size={14} />}
          onClick={p.deleteNote}
        />
      )}
    </>
  );
}

function PopoverHeader(props: { p: PopoverModel }): ReactElement {
  const { p } = props;
  return (
    <SurfaceHeader
      className="pop-whisper-hd"
      actionsClassName="pop-whisper-actions ov-gap-2"
      actions={<HeaderActions p={p} />}
      closeLabel="Close"
      onClose={p.close}
    >
      <span className="ctx ov-fg-2 pop-whisper-quote">
        {p.meta.mode === "ask" ? (
          <Sparkles size={13} className="whisper-ic ask" aria-hidden="true" />
        ) : (
          <MessageSquare
            size={13}
            className="whisper-ic note"
            aria-hidden="true"
          />
        )}
        <q>
          {p.thread?.title?.trim() || formatAnchorLabel(p.meta.anchor, true)}
        </q>
      </span>
      {p.thread?.resolved && (
        <span className="pop-resolved-badge ov-inline ov-fixed ov-nowrap">
          Resolved
        </span>
      )}
    </SurfaceHeader>
  );
}

function AskNowButton(props: { p: PopoverModel }): ReactElement {
  const { p } = props;
  const isEmpty =
    p.draft.text.trim().length === 0 && p.draft.attachments.length === 0;
  return (
    <button
      type="button"
      className="pop-ask-now ov-inline ov-nowrap ov-gap-5"
      disabled={p.submitting || isEmpty}
      data-tip="Ask the agent now"
      onMouseDown={(event) => event.preventDefault()}
      onClick={p.askNow}
    >
      <Sparkles size={12} aria-hidden="true" />
      <span>Ask now</span>
    </button>
  );
}

function PopoverComposer(props: {
  readonly p: PopoverModel;
  readonly fill: boolean;
}): ReactElement {
  const { p } = props;
  const { runtime } = useOverlayContext();
  const { thread, meta, draft } = p;
  const isOptimisticThread = Boolean(
    thread?.id.startsWith(OPTIMISTIC_ID_PREFIX),
  );
  let rightSlot: ReactElement | undefined;
  if (p.isEditableNote) rightSlot = <AskNowButton p={p} />;
  else if (isOptimisticThread) {
    rightSlot = <span className="hm-upload-status ov-fg-3">Sending…</span>;
  }
  return (
    <Composer
      mode={meta.mode}
      value={draft.text}
      placeholder={meta.placeholder}
      submitLabel={isOptimisticThread ? "Sending…" : meta.submitLabel}
      attachments={draft.attachments}
      apiBase={p.apiBase}
      disabled={p.submitting}
      focusOnOpen={p.popover.autoFocusComposer !== false}
      fill={props.fill}
      includeInReview={thread?.includeInReview}
      onModeChange={
        p.target.kind === "new" && !p.readOnlyNotes
          ? (mode): void => p.edit({ kind: "set_mode", mode })
          : undefined
      }
      onChange={(text) => p.edit({ kind: "set_text", text })}
      onSubmit={p.submit}
      onUploadImage={p.uploadImage}
      onRemoveAttachment={(id) => p.edit({ kind: "remove_attachment", id })}
      onPreviewAttachment={(att) => p.previewAttachment(att, true)}
      onEditDrawing={p.editDrawing}
      onOpenDraw={p.openDraw}
      onToggleIncludeInReview={
        thread && !p.readOnlyNotes
          ? (): void =>
              runtime.toggleThreadInclude(
                thread.id,
                !thread.includeInReview,
                true,
              )
          : undefined
      }
      rightSlot={rightSlot}
    />
  );
}

function ThreadConversation(props: {
  readonly p: PopoverModel;
  readonly thread: Thread;
}): ReactElement {
  const { p, thread } = props;
  const { commands, runtime } = useOverlayContext();
  return (
    <ThreadMessages
      threadId={thread.id}
      messages={thread.messages}
      options={thread.resolved ? undefined : thread.options}
      acknowledgedMessageId={thread.acknowledgedMessageId}
      statusText={p.statusText}
      runError={p.runError}
      highlightQuery={p.popover.highlightQuery}
      apiBase={p.apiBase}
      theme={p.theme}
      onPickOption={(option) => commands.submitThreadOption(thread, option)}
      onReaction={(messageId, emoji) =>
        runtime.toggleReaction(thread.id, messageId, emoji)
      }
      onPreviewAttachment={(att) => p.previewAttachment(att, false)}
      onRetryWake={runtime.retryWake}
    />
  );
}

function PopoverBody(props: {
  readonly p: PopoverModel;
  readonly fillComposer: boolean;
}): ReactElement {
  const { p } = props;
  const { thread, submittedNote } = p;
  return (
    <div className="pop-body ov-col">
      {thread && <ThreadConversation p={p} thread={thread} />}
      {submittedNote && <SubmittedNoteView p={p} note={submittedNote} />}
      <Fold
        className="pop-notice-fold"
        innerClassName="pop-notice-fold-inner"
        open={p.offlineAskNotice}
      >
        <output
          className="pop-offline-note ov-row ov-fg-2 ov-gap-6"
          aria-live="polite"
        >
          <span className="status-dot" aria-hidden="true" />
          <span>No agent connected · Your question will be saved locally</span>
        </output>
      </Fold>
      {p.errorMessage && (
        <InlineError
          message={p.errorMessage}
          actionLabel="Retry"
          actionDisabled={p.submitting}
          onAction={p.submit}
        />
      )}
      {!thread?.resolved && !submittedNote && (
        <PopoverComposer p={p} fill={props.fillComposer} />
      )}
    </div>
  );
}

function resolveSheetClear(
  dockSlot: DockSlot,
  dockFolded: boolean,
): { topClear: number; bottomClear: number } {
  const side = edgeOfSlot(dockSlot);
  const statusTop = Math.max(0, readTopConsoleClearance() - 12);
  if (side === "top") {
    return { topClear: Math.max(58, statusTop), bottomClear: 0 };
  }
  if (side !== "bottom") return { topClear: statusTop, bottomClear: 0 };
  return { topClear: statusTop, bottomClear: dockFolded ? 56 : 64 };
}

function NewTargetBoxes({ p }: { p: PopoverModel }): ReactElement | null {
  const { target } = p;
  if (target.kind !== "new") return null;
  return (
    <>
      {resolveTargetLineRects(target, p.currentRoute, p.artifactId).map(
        (rect) => (
          <div
            key={`${Math.round(rect.left)}:${Math.round(rect.top)}:${Math.round(rect.width)}:${Math.round(rect.height)}`}
            className="target-box"
            data-kind={target.anchor.kind}
            data-mode={target.mode}
            style={{
              left: `${rect.left + window.scrollX}px`,
              top: `${rect.top + window.scrollY}px`,
              width: `${rect.width}px`,
              height: `${rect.height}px`,
            }}
          />
        ),
      )}
    </>
  );
}

interface PopoverProps {
  readonly surface: PopoverSurface;
  readonly target: PopoverTarget;
  readonly idKey: string;
}

/** Drag, resize, and a desktop position that stays put until it must move. */
function usePopoverPlacement(props: PopoverProps, p: PopoverModel) {
  const { target, idKey } = props;
  const { dockSlot, dockFolded, dockSafe } = useOverlayContext();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const { topClear, bottomClear } = resolveSheetClear(dockSlot, dockFolded);
  const interaction = useSurfaceInteraction({
    key: p.thread ? "thread" : "popover",
    surfaceRef: dialogRef,
    resetKey: idKey,
    bottomPad: bottomClear + dockSafe.bottom + 12,
    onCollapse: p.close,
  });
  const layoutInput = {
    target,
    idKey,
    wide: p.wide,
    dockSlot,
    dockFolded,
    dockSafe,
    currentRoute: p.currentRoute,
    artifactId: p.artifactId,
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
  return { dialogRef, interaction, style, topClear, bottomClear };
}

const SHEET_FOCUS = {
  autoFocus: false,
  focusContainer: false,
  lockScroll: true,
} as const;

export function Popover(props: PopoverProps): ReactElement {
  useLayoutTick();
  const { target } = props;
  const p = usePopoverModel(props.surface, target);
  const { mode, anchor } = p.meta;
  const { dialogRef, interaction, style, topClear, bottomClear } =
    usePopoverPlacement(props, p);
  const [prevExternalFocus] = useState(captureExternalFocus);
  const surfaceMode = useSurfaceMode();
  const anchorHidden = isTargetAnchorHidden(
    target,
    p.currentRoute,
    p.artifactId,
  );
  usePopoverLifecycle({
    dialogRef,
    suppressComposerFocus: props.surface.autoFocusComposer === false,
    prevExternalFocus,
    anchorHidden,
    anchor,
  });

  const isDocAnchored = style.position === "absolute";
  const hasUserHeight =
    interaction.size?.height !== undefined || interaction.hasExplicitHeight;
  return (
    <>
      {!anchorHidden && <NewTargetBoxes p={p} />}
      <OverlaySurface
        dialogRef={dialogRef}
        className="popover"
        stageZIndex="var(--z-popover, 2147483020)"
        placement={isDocAnchored ? "doc" : "sheet-top"}
        scrim="none"
        stageTopClear={topClear}
        stageBottomClear={bottomClear}
        floatingStyle={style}
        ariaLabel={mode === "ask" ? "Ask popover" : "Note popover"}
        dialogAttrs={{
          "data-mode": mode,
          "data-has-thread": toDataFlag(p.thread !== null),
          "data-wide": toDataFlag(p.wide),
          "data-anchored": isDocAnchored ? "doc" : undefined,
        }}
        interaction={interaction}
        modalFocus={surfaceMode === "sheet" ? SHEET_FOCUS : false}
      >
        <PopoverHeader p={p} />
        {anchorHidden && <HiddenAnchorStrip p={p} />}
        <PopoverBody p={p} fillComposer={!p.thread && hasUserHeight} />
      </OverlaySurface>
    </>
  );
}
