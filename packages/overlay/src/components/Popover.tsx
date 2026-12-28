import type { Attachment, Thread } from "@ryansaxe/pair-protocol/overlay-types";
import {
  launchEditStage,
  launchPopoverDrawingStage,
} from "../drawing/stageSession.ts";
import { useOverlayContext } from "../OverlayContext.tsx";
import {
  resolveLockedPopoverLayout,
  type LockedDesktopLayout,
} from "../popoverLayout.ts";
import {
  IDLE_SURFACE,
  type PopoverEdit,
  type PopoverSurface,
} from "../store/overlayStore.ts";
import {
  activeThreadError,
  activeThreadStatus,
  isWakeDeliveryFailed,
} from "../state/runStatus.ts";
import {
  buildHiddenOrigin,
  hasWideHtmlContent,
  isTargetAnchorHidden,
  popoverMeta,
  resolvePinOriginVars,
  resolveSheetClear,
  resolveTargetLineRects,
  type PopoverTarget,
} from "../store/anchorReveal.ts";
import { type MouseEvent, type ReactElement, useRef, useState } from "react";
import {
  Check,
  ChevronLeft,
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
  resolveAnchorRoute,
} from "../route.ts";
import { isPlainPrimaryClick } from "../lib/dom.ts";
import { Composer } from "./Composer.tsx";
import { Fold, IconButton, InlineError } from "./OverlayControls.tsx";
import {
  SurfaceHeader,
  OverlaySurface,
  useSurfacePresence,
} from "./OverlaySurface.tsx";
import { SubmittedNoteView } from "./SendQueue.tsx";
import { ThreadConversation } from "./ThreadConversation.tsx";
import {
  captureExternalFocus,
  usePopoverLifecycle,
  useLayoutTick,
} from "../hooks/usePinLifecycle.ts";
import { useModePillIndicator } from "../hooks/listMotion.ts";
import { useSurfaceInteraction } from "../hooks/surfaceDragResize.ts";
import { useBoxMorph } from "../hooks/surfaceMotion.ts";
import { toDataFlag } from "../store/presentation.ts";
import { isCoarsePointer, useSurfaceMode } from "../viewport.ts";
import { resolveActiveThreadOptions } from "../workbench/workbenchSnippets.ts";

type PopoverModel = ReturnType<typeof usePopoverModel>;

function messageNeedsWideWidth(msg: Thread["messages"][number]): boolean {
  return Boolean(msg.tsx?.trim()) || hasWideHtmlContent(msg.html, msg.markdown);
}

const threadNeedsWideWidth = (thread: Thread | null): boolean =>
  Boolean(thread?.messages.some((msg) => messageNeedsWideWidth(msg)));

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
  const thread = target.kind === "thread" ? target.thread : null;
  const note = target.kind === "note" ? target.note : null;
  const isEditableNote = note !== null && !note.submittedIn && !readOnlyNotes;
  const runOpts = { artifactId: config.artifactId, runs: state.feedback.runs };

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
    submitting: commands.isSubmitting(),
    statusText: activeThreadStatus(target, state.feedback.status, runOpts),
    runs: state.feedback.runs,
    runError: activeThreadError(target, state.feedback.status, runOpts),
    edit: (edit: PopoverEdit): void => {
      if (state.popoverError) store.patch({ popoverError: null });
      store.dispatch({ type: "popover_edit", edit });
    },
    submit: () => commands.submitPopover({ target, popover, readOnlyNotes }),
    askNow: () => {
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
          if (attachment) {
            store.dispatch({
              type: "popover_edit",
              edit: { kind: "add_attachment", attachment },
            });
          }
        })
        .catch(() =>
          runtime.reportError("Could not upload file. Check connection."),
        );
    },
    previewAttachment: (attachment: Attachment, editable: boolean) =>
      actions.openLightbox(attachment, { kind: "popover", popover, editable }),
    editDrawing: (attachment: Attachment) =>
      launchEditStage(
        attachment,
        { kind: "popover", popover },
        actions.stageEnv(),
      ),
    openDraw: () => launchPopoverDrawingStage(popover, actions.stageEnv()),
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
  const origin = buildHiddenOrigin({
    anchor: p.meta.anchor,
    targetKind: p.target.kind,
    itemId: p.thread?.id ?? p.note?.id,
    currentRoute: p.currentRoute,
    artifactId: p.artifactId,
  });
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

function shouldAutoFocusPopoverComposer(
  autoFocusComposer: boolean | undefined,
  hasThread: boolean,
): boolean {
  return autoFocusComposer !== false && !(hasThread && isCoarsePointer());
}

function summarizeReturnLabel(p: PopoverModel, fallback: string): string {
  for (const raw of [
    p.thread?.title,
    p.thread?.messages[0]?.markdown,
    p.draft.text,
    p.note?.text,
  ]) {
    const cleaned = raw?.replaceAll(/\s+/g, " ").trim();
    if (cleaned) return cleaned;
  }
  return fallback;
}

function PopoverHeaderActions({ p }: { p: PopoverModel }): ReactElement {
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
  const { actions, bellUnreadCount, bellHasWarning, notifications } =
    useOverlayContext();
  const isSheet = useSurfaceMode() === "sheet";
  const { thread } = p;
  const titleLabel =
    thread?.title?.trim() || formatAnchorLabel(p.meta.anchor, true);
  const openInbox = (): void => {
    notifications.refresh();
    actions.switchToSurface({
      kind: "sheet",
      initialTab: "updates",
      returnToPopover: {
        popover: p.popover,
        label: summarizeReturnLabel(p, titleLabel),
        isThread: thread !== null,
      },
    });
  };
  return (
    <SurfaceHeader
      className="pop-whisper-hd"
      actionsClassName="pop-whisper-actions ov-gap-2"
      actions={<PopoverHeaderActions p={p} />}
      closeLabel="Close"
      onClose={p.close}
    >
      {isSheet && (
        <>
          <button
            type="button"
            className="pop-inbox-btn ov-inline ov-fixed ov-nowrap"
            onClick={openInbox}
          >
            <ChevronLeft size={16} aria-hidden="true" />
            <span>Inbox</span>
            {bellUnreadCount > 0 && (
              <span
                className="pop-inbox-badge ov-num"
                data-tone={bellHasWarning ? "warn" : undefined}
              >
                {bellUnreadCount > 99 ? "99+" : bellUnreadCount}
              </span>
            )}
          </button>
          <span className="pop-inbox-sep ov-fixed" aria-hidden="true" />
        </>
      )}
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
        <q>{titleLabel}</q>
      </span>
      <Fold
        className="pop-resolved-badge-wrap ov-fixed"
        innerClassName="pop-resolved-badge-inner"
        open={Boolean(thread?.resolved)}
        exitMs={180}
      >
        <span className="pop-resolved-badge ov-inline ov-fixed ov-nowrap">
          Resolved
        </span>
      </Fold>
    </SurfaceHeader>
  );
}

function PopoverComposer(props: {
  readonly p: PopoverModel;
  readonly fill: boolean;
}): ReactElement {
  const { p } = props;
  const { runtime } = useOverlayContext();
  const { thread, meta, draft } = p;
  const canSwitchMode = p.target.kind === "new" && !p.readOnlyNotes;
  const emptyDraft =
    draft.text.trim().length === 0 && draft.attachments.length === 0;
  return (
    <Composer
      mode={meta.mode}
      value={draft.text}
      placeholder={meta.placeholder}
      submitLabel={meta.submitLabel}
      attachments={draft.attachments}
      apiBase={p.apiBase}
      disabled={p.submitting}
      focusOnOpen={shouldAutoFocusPopoverComposer(
        p.popover.autoFocusComposer,
        thread !== null,
      )}
      fill={props.fill}
      includeInReview={thread?.includeInReview}
      onModeChange={
        canSwitchMode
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
      rightSlot={
        p.isEditableNote ? (
          <button
            type="button"
            className="pop-ask-now ov-inline ov-nowrap ov-gap-5"
            disabled={p.submitting || emptyDraft}
            data-tip="Ask the agent now"
            onMouseDown={(event) => event.preventDefault()}
            onClick={p.askNow}
          >
            <Sparkles size={12} aria-hidden="true" />
            <span>Ask now</span>
          </button>
        ) : undefined
      }
    />
  );
}

function PopoverBody(props: {
  readonly p: PopoverModel;
  readonly fillComposer: boolean;
}): ReactElement {
  const { p } = props;
  const { commands, runtime, transport } = useOverlayContext();
  const { thread, submittedNote } = p;
  return (
    <div className="pop-body ov-col">
      {thread && (
        <ThreadConversation
          variant="popover"
          targetId={p.artifactId}
          threadId={thread.id}
          messages={thread.messages}
          hasOlderMessages={thread.hasOlderMessages}
          resolved={thread.resolved}
          options={resolveActiveThreadOptions(thread)}
          acknowledgedMessageId={thread.acknowledgedMessageId}
          statusText={p.statusText}
          runs={p.runs}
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
          onPingRun={
            transport.pingRun
              ? (runId) => transport.pingRun?.(runId)
              : undefined
          }
        />
      )}
      {submittedNote && (
        <SubmittedNoteView
          note={submittedNote}
          submissions={p.submissions}
          readOnlyNotes={p.readOnlyNotes}
          apiBase={p.apiBase}
          onPreviewAttachment={p.previewAttachment}
          onDeleteNote={p.deleteNote}
        />
      )}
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
      <Fold
        className="pop-notice-fold"
        innerClassName="pop-notice-fold-inner"
        open={Boolean(p.errorMessage)}
      >
        {p.errorMessage && (
          <InlineError
            message={p.errorMessage}
            actionLabel="Retry"
            actionDisabled={p.submitting}
            onAction={p.submit}
          />
        )}
      </Fold>
      {thread ? (
        <>
          <Fold
            className="pop-composer-fold"
            innerClassName="pop-composer-fold-inner"
            open={!thread.resolved}
            exitMs={190}
          >
            <PopoverComposer p={p} fill={false} />
          </Fold>
          <Fold
            className="pop-composer-fold"
            innerClassName="pop-composer-fold-inner"
            open={thread.resolved}
            exitMs={190}
          >
            <div className="pop-resolved-footer ov-split ov-fixed ov-gap-8">
              <span className="cw-resolved">
                <Check size={14} aria-hidden="true" />
                Resolved
              </span>
              <button
                type="button"
                className="btn"
                onClick={() => runtime.resolveThread(thread.id, false)}
              >
                <RotateCcw size={13} aria-hidden="true" />
                <span>Reopen</span>
              </button>
            </div>
          </Fold>
        </>
      ) : (
        !submittedNote && <PopoverComposer p={p} fill={props.fillComposer} />
      )}
    </div>
  );
}

function NewTargetBoxes({ p }: { p: PopoverModel }): ReactElement | null {
  const { closing } = useSurfacePresence();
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
            data-closing={closing ? "true" : undefined}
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

const SHEET_FOCUS = {
  autoFocus: false,
  focusContainer: false,
  lockScroll: true,
} as const;

const flag = (value: unknown): number => (value ? 1 : 0);

function buildPopoverLiveRectKey(
  p: PopoverModel,
  size?: { width?: number; height?: number },
): string {
  const msgs = p.thread ? p.thread.messages : [];
  const hasStatus = Boolean(p.statusText) && msgs.at(-1)?.author !== "reviewer";
  return [
    p.draft.text.length,
    p.draft.attachments.length,
    msgs.length,
    flag(p.thread?.resolved),
    flag(hasStatus),
    flag(p.errorMessage),
    flag(p.offlineAskNotice),
    size?.width ?? "",
    size?.height ?? "",
  ].join(":");
}

function usePopoverSurfacePlacement(props: PopoverProps, p: PopoverModel) {
  const { dockSlot, dockFolded, dockSafe } = useOverlayContext();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const interaction = useSurfaceInteraction({
    key: p.thread ? "thread" : "popover",
    surfaceRef: dialogRef,
    resetKey: props.idKey,
  });
  const layoutInput = {
    target: props.target,
    idKey: props.idKey,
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
  const { style: rawStyle, nextLocked } = resolveLockedPopoverLayout(
    layoutInput,
    lockedLayout,
  );
  if (nextLocked !== lockedLayout) setLockedLayout(nextLocked);
  useBoxMorph(dialogRef, {
    morphKey: `${props.target.kind}:${flag(p.wide)}:${flag(p.runError)}`,
    resetKey: props.idKey,
    liveRectKey: buildPopoverLiveRectKey(p, interaction.size),
    disabled: Boolean(interaction.resizing || interaction.draggingAttr),
    requireOpenPhase: true,
  });
  useModePillIndicator(
    dialogRef,
    p.meta.mode,
    props.target.kind === "new" && !p.readOnlyNotes,
  );
  const originVars = resolvePinOriginVars({
    target: props.target,
    locked: nextLocked,
    currentRoute: p.currentRoute,
    artifactId: p.artifactId,
  });
  return {
    dialogRef,
    interaction,
    style: { ...rawStyle, ...originVars },
    side: nextLocked?.side,
    ...resolveSheetClear(dockSlot, dockFolded),
  };
}

export function Popover(props: PopoverProps): ReactElement {
  useLayoutTick();
  const { target } = props;
  const p = usePopoverModel(props.surface, target);
  const { mode, anchor } = p.meta;
  const { dialogRef, interaction, style, side, topClear, bottomClear } =
    usePopoverSurfacePlacement(props, p);
  const [prevExternalFocus] = useState(captureExternalFocus);
  const surfaceMode = useSurfaceMode();
  const anchorHidden = isTargetAnchorHidden(
    target,
    p.currentRoute,
    p.artifactId,
  );
  const isDocAnchored = style.position === "absolute";
  const hasThread = p.thread !== null;
  usePopoverLifecycle({
    dialogRef,
    suppressComposerFocus: !shouldAutoFocusPopoverComposer(
      props.surface.autoFocusComposer,
      hasThread,
    ),
    prevExternalFocus,
    anchorHidden,
    anchor,
    onEscape: p.close,
  });

  const dialogAttrs = {
    "data-mode": mode,
    "data-has-thread": toDataFlag(hasThread),
    "data-wide": toDataFlag(p.wide),
    "data-anchored": isDocAnchored ? "doc" : undefined,
    "data-side": isDocAnchored ? side : undefined,
  };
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
        dialogAttrs={dialogAttrs}
        interaction={interaction}
        modalFocus={surfaceMode === "sheet" ? SHEET_FOCUS : false}
      >
        <PopoverHeader p={p} />
        {anchorHidden && <HiddenAnchorStrip p={p} />}
        <PopoverBody
          p={p}
          fillComposer={!hasThread && interaction.size?.height !== undefined}
        />
      </OverlaySurface>
    </>
  );
}
