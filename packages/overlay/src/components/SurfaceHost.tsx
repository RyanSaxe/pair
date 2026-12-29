import {
  useRef,
  type ReactElement,
  type PointerEvent as ReactPointerEvent,
  type CSSProperties,
} from "react";
import {
  MOTION_MENU_EXIT_MS,
  useFoldPresence,
} from "../hooks/surfaceMotion.ts";
import { useNavProgressState } from "../hooks/useOverlayEffects.ts";
import { MessageSquare, Sparkles } from "lucide-react";
import { readVisualViewport } from "../viewport.ts";
import * as stageOps from "../drawing/stageSession.ts";
import type { ShieldPointerHandlers } from "../hooks/usePointerLifecycle.ts";
import {
  useOverlayContext,
  type OverlayContextValue,
} from "../OverlayContext.tsx";
import {
  ELEMENT_HIGHLIGHT_OUTSET,
  type BoxRect,
} from "../targeting/domTarget.ts";
import { CommandSheet } from "../workbench/CommandSheet.tsx";
import { sheetOpenKey } from "../workbench/workbenchStore.ts";
import {
  EMPTY_DRAFT,
  type OverlaySurface,
  type PopoverSurface,
  type StageMode,
  type StageSurface,
} from "../store/overlayStore.ts";
import {
  popoverTargetIdentity,
  resolvePopoverTarget,
} from "../store/anchorReveal.ts";
import { CommentsDrawer } from "./CommentsDrawer.tsx";
import { CompareModal } from "./CompareModal.tsx";
import { DrawingStage } from "./DrawingStage.tsx";
import { HostModal } from "./HostModal.tsx";
import { Lightbox } from "./Lightbox.tsx";
import { OutlinePopover } from "./OutlinePopover.tsx";
import { SurfaceLayers } from "./OverlaySurface.tsx";
import { Popover } from "./Popover.tsx";
import { SendPopover } from "./SendPopover.tsx";
import { SettingsModal } from "./SettingsModal.tsx";

export function NavProgressBar(): ReactElement | null {
  const barRef = useRef<HTMLDivElement | null>(null);
  const progress = useNavProgressState(barRef);
  if (progress.phase === "idle") return null;
  return (
    <div
      ref={barRef}
      key={progress.seq}
      className="ov-nav-progress"
      data-state={progress.phase}
      aria-hidden="true"
    />
  );
}

function preventMousePointerDown(
  event: ReactPointerEvent<HTMLButtonElement>,
): void {
  if (event.pointerType === "mouse") event.preventDefault();
}

interface SelectionBarRect {
  left: number;
  top: number;
  width: number;
  height: number;
  docLeft?: number;
  docTop?: number;
}

function computeSelectionBarPosition(input: {
  rect: SelectionBarRect;
  scrollX: number;
  scrollY: number;
  docWidth: number;
  readOnlyNotes?: boolean;
}): { left: number; top: number; placement: "above" | "below" } {
  const { rect } = input;
  const docLeft = rect.docLeft ?? rect.left + input.scrollX;
  const docTop = rect.docTop ?? rect.top + input.scrollY;
  const halfW = input.readOnlyNotes ? 38 : 78;
  const maxRightPad = input.readOnlyNotes ? 96 : 172;
  const preferAbove = rect.top > 52 && docTop > 52;
  return {
    left: Math.min(
      Math.max(12, docLeft + rect.width / 2 - halfW),
      Math.max(12, input.docWidth - maxRightPad),
    ),
    top: Math.max(12, preferAbove ? docTop - 44 : docTop + rect.height + 8),
    placement: preferAbove ? "above" : "below",
  };
}

interface SelectionBarProps {
  rect: SelectionBarRect | null;
  readOnlyNotes?: boolean;
  onChoose: (mode: "note" | "ask") => void;
}

export function SelectionBar(props: SelectionBarProps): ReactElement | null {
  const presence = useFoldPresence(props.rect, MOTION_MENU_EXIT_MS, {
    animateOnMount: true,
  });
  if (!presence.mounted || !presence.value) return null;
  const vp = readVisualViewport();
  const docWidth = Math.max(vp.width, document.documentElement.scrollWidth);
  const pos = computeSelectionBarPosition({
    rect: presence.value,
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    docWidth,
    readOnlyNotes: props.readOnlyNotes,
  });

  return (
    <div
      className="seltool ov-gap-2 ink"
      role="toolbar"
      aria-label="Annotate selection"
      data-placement={pos.placement}
      data-open={presence.open ? "true" : "false"}
      aria-hidden={!presence.open || undefined}
      inert={!presence.open || undefined}
      style={{
        position: "absolute",
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        width: "max-content",
      }}
    >
      {!props.readOnlyNotes && (
        <button
          type="button"
          className="pill sm"
          onPointerDown={preventMousePointerDown}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => props.onChoose("note")}
        >
          <span className="ic">
            <MessageSquare size={15} />
          </span>
          <span className="lb">Note</span>
        </button>
      )}
      <button
        type="button"
        className="pill sm"
        onPointerDown={preventMousePointerDown}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => props.onChoose("ask")}
      >
        <span className="ic">
          <Sparkles size={15} />
        </span>
        <span className="lb">Ask</span>
      </button>
    </div>
  );
}

type SheetSurface = Extract<OverlaySurface, { kind: "sheet" }>;

const STAGE_MODES: readonly StageMode[] = ["diagram", "region", "blank"];

function renderPopover(
  surface: PopoverSurface,
  { state }: OverlayContextValue,
): ReactElement | null {
  const target = resolvePopoverTarget(
    surface.selection,
    state.feedback.notes,
    state.feedback.threads,
  );
  if (!target) return null;
  const key = surface.mountKey ?? popoverTargetIdentity(target);
  return <Popover key={key} idKey={key} surface={surface} target={target} />;
}

function SheetHost(props: {
  readonly surface: SheetSurface;
  readonly openKey: string;
}): ReactElement {
  const { surface } = props;
  const ctx = useOverlayContext();
  const { config, state, store, runtime, actions, notifications } = ctx;
  return (
    <CommandSheet
      openKey={props.openKey}
      workbenchStore={ctx.workbenchStore}
      artifactId={config.artifactId}
      artifactTitle={config.title}
      apiBase={config.apiBase}
      hubBase={ctx.hubBase}
      namespace={config.namespace}
      scopeLabel={config.scopeLabel}
      initialTab={surface.initialTab}
      initialThreadId={surface.initialThreadId}
      initialNotificationId={surface.initialNotificationId}
      pendingReplyDraft={surface.pendingReplyDraft}
      returnToPopover={
        surface.returnToPopover
          ? {
              label: surface.returnToPopover.label,
              isThread: surface.returnToPopover.isThread,
              onReturn: () => {
                const prev = surface.returnToPopover?.popover;
                if (!prev) return;
                actions.switchToSurface(
                  prev.selection.kind === "thread"
                    ? { ...prev, draft: EMPTY_DRAFT }
                    : prev,
                );
              },
            }
          : undefined
      }
      hasPrevious={state.hasPrevious}
      revision={state.revision}
      liveness={state.liveness}
      feedback={state.feedback}
      unreadThreadIds={state.unreadThreadIds}
      notifications={notifications.notifications}
      remoteThreads={notifications.remoteThreads}
      hubsRefreshSignal={state.inboxSeq + state.hubsSeq}
      currentRoute={ctx.currentRoute}
      escapeHandlerRef={ctx.sheetEscapeRef}
      onMarkNotificationRead={notifications.markRead}
      onJumpNotification={(item) => {
        actions.closeSurface();
        actions.jumpToNotification(item);
      }}
      onClose={actions.closeSurface}
      onSelectNote={(id) => actions.openItem("note", id)}
      onSelectThread={(id, draft) => {
        ctx.store.dispatch({
          type: "set_popover_draft",
          key: id,
          draft: draft
            ? { text: draft.text, attachments: [...draft.attachments] }
            : EMPTY_DRAFT,
        });
        actions.openItem("thread", id);
      }}
      onDeleteNote={ctx.route.readOnlyNotes ? undefined : runtime.deleteNote}
      onResolveThread={runtime.resolveThread}
      onToggleThreadInclude={
        ctx.route.readOnlyNotes ? undefined : runtime.toggleThreadInclude
      }
      onReaction={runtime.toggleReaction}
      onMarkThreadRead={runtime.markThreadSeen}
      onRetryWake={runtime.retryWake}
      onPingRun={(runId, targetId) => ctx.transport.pingRun?.(runId, targetId)}
      onActiveThreadChange={(activeWorkbenchThreadId) =>
        store.patch({ activeWorkbenchThreadId })
      }
      onReplyThread={actions.replyToThread}
      onUploadFile={(targetId, file) =>
        actions.uploadFile(file, { targetId }).catch(() => null)
      }
      onOpenDraw={(origin) =>
        stageOps.launchBlankStage(
          { kind: "sheet", ...origin },
          actions.stageEnv().dispatch,
        )
      }
      onEditDrawing={(att, origin) =>
        stageOps.launchEditStage(
          att,
          { kind: "sheet", ...origin },
          actions.stageEnv(),
        )
      }
      onPreviewAttachment={({ attachment, ...returnTo }) =>
        actions.openLightbox(attachment, { kind: "sheet", ...returnTo })
      }
    />
  );
}

function deriveStageTitle({ origin }: StageSurface): string | undefined {
  if (origin.kind !== "region") {
    return origin.replaceAttachmentId ? "Edit drawing" : "Sketch";
  }
  const label =
    origin.anchor.kind === "region" || origin.anchor.kind === "element"
      ? origin.anchor.label
      : undefined;
  return label?.replace(/^(?:Region|Diagram)\s*·\s*/i, "").trim() || undefined;
}

function StageHost({ surface }: { surface: StageSurface }): ReactElement {
  const { actions, sendUploads, state, store } = useOverlayContext();
  return (
    <DrawingStage
      scene={surface.scene}
      stageMode={surface.mode}
      availableModes={STAGE_MODES.filter((m) => Boolean(surface.scenes[m]))}
      title={deriveStageTitle(surface)}
      theme={state.theme}
      preserveBounds={Boolean(
        "replaceAttachmentId" in surface.origin &&
        surface.origin.replaceAttachmentId,
      )}
      onEdit={(edit) => store.dispatch({ type: "stage_edit", edit })}
      onAttach={(scene) =>
        stageOps.attachStageAndUpload(surface, scene, {
          ...actions.stageEnv(),
          onSendAttached: sendUploads.upsertAttachment,
        })
      }
    />
  );
}

type SurfaceRenderers = {
  readonly [K in OverlaySurface["kind"]]: (
    surface: Extract<OverlaySurface, { kind: K }>,
    ctx: OverlayContextValue,
  ) => ReactElement | null;
};

const RENDERERS: SurfaceRenderers = {
  idle: () => null,
  popover: renderPopover,
  sheet: (surface) => (
    <SheetHost openKey={sheetOpenKey(surface)} surface={surface} />
  ),
  // Passed as a prop so the panel keeps its files while it animates out.
  send: (_surface, { sendUploads }) => (
    <SendPopover attachments={sendUploads.attachments} />
  ),
  stage: (surface) => <StageHost surface={surface} />,
  lightbox: (surface) => <Lightbox surface={surface} />,
  "host-modal": (surface) => <HostModal surface={surface} />,
  comments: ({ filterIds }) => <CommentsDrawer filterIds={filterIds} />,
  settings: ({ initialTab }) => <SettingsModal initialTab={initialTab} />,
  outline: (_surface, { route }) =>
    route.outline ? <OutlinePopover outline={route.outline} /> : null,
  compare: (surface, { route }) =>
    route.outline ? (
      <CompareModal outline={route.outline} surface={surface} />
    ) : null,
};

function renderSurface<K extends OverlaySurface["kind"]>(
  kind: K,
  surface: Extract<OverlaySurface, { kind: K }>,
  ctx: OverlayContextValue,
): ReactElement | null {
  return RENDERERS[kind](surface, ctx);
}

export function SurfaceHost(): ReactElement {
  const ctx = useOverlayContext();
  const { surface } = ctx.state;
  return (
    <SurfaceLayers
      kind={surface.kind}
      transitionStore={ctx.surfaceTransitionStore}
    >
      {renderSurface(surface.kind, surface, ctx)}
    </SurfaceLayers>
  );
}

function boxStyle(r: BoxRect, outset = 0): CSSProperties {
  return {
    left: `${r.left - outset}px`,
    top: `${r.top - outset}px`,
    width: `${r.width + outset * 2}px`,
    height: `${r.height + outset * 2}px`,
  };
}

export function OverlayInteractionBoxes(props: {
  readonly hoverRect: BoxRect | null;
  readonly dragRect: BoxRect | null;
  readonly shieldHandlers: ShieldPointerHandlers;
}): ReactElement {
  const { pickMode, captureMode } = useOverlayContext().state;
  return (
    <>
      {(pickMode || captureMode) && (
        <div
          className="pick-shield"
          data-mode={captureMode ? "capture" : "pick"}
          aria-hidden="true"
          {...props.shieldHandlers}
        />
      )}
      {props.hoverRect && (
        <div
          className="inspect-box"
          style={boxStyle(props.hoverRect, ELEMENT_HIGHLIGHT_OUTSET)}
        />
      )}
      {props.dragRect && (
        <div className="capture-box" style={boxStyle(props.dragRect)} />
      )}
    </>
  );
}
