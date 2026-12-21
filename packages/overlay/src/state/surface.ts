/**
 * Explicit OverlaySurface state machine (including SendPopover and multi-mode
 * StageMode), pure reducer, surface visibility selector, and Escape-key action
 * selector governing all overlay surfaces.
 */
import type { Anchor, Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import {
  activeItemId,
  upsertAttachment,
  type ActiveSelection,
} from "../actions.ts";
import type { ExcalidrawScene } from "../drawing/scene.ts";
import type { BoxRect } from "../hooks/useCommentMode.ts";
import type { HostModalSpec } from "../hostModalTypes.ts";
import { readDefaultCommentMode } from "./overlayPrefs.ts";

export interface PopoverDraft {
  text: string;
  attachments: Attachment[];
}

export interface PopoverSurface {
  kind: "popover";
  selection: ActiveSelection;
  draft: PopoverDraft;
  minimized: boolean;
  autoFocusComposer?: boolean;
  returnToMinimized?: PopoverSurface;
  mountKey?: string;
}

export interface SheetPendingReplyDraft {
  readonly threadKey: string;
  readonly text: string;
  readonly attachments: Attachment[];
}

export interface HostModalSurface {
  kind: "host-modal";
  spec: HostModalSpec;
  values: Record<string, string | boolean>;
  attachments: Attachment[];
  returnToMinimized?: PopoverSurface;
}

export type HostModalEdit =
  | { kind: "set_value"; fieldId: string; value: string | boolean }
  | { kind: "add_attachment"; attachment: Attachment }
  | { kind: "remove_attachment"; id: string };

export type StageOrigin =
  | { kind: "region"; anchor: Anchor; rect: BoxRect; mode?: "note" | "ask" }
  | { kind: "popover"; popover: PopoverSurface; replaceAttachmentId?: string }
  | { kind: "send"; replaceAttachmentId?: string }
  | {
      kind: "host-modal";
      modal: HostModalSurface;
      replaceAttachmentId?: string;
    }
  | {
      kind: "sheet";
      initialTab?: SheetInitialTab;
      threadKey: string;
      threadId: string;
      targetId: string;
      draftText: string;
      attachments: Attachment[];
      replaceAttachmentId?: string;
    };

export type StageMode = "region" | "diagram" | "blank";

export interface StageSurface {
  kind: "stage";
  mode: StageMode;
  scene: ExcalidrawScene;
  scenes: Partial<Record<StageMode, ExcalidrawScene>>;
  origin: StageOrigin;
}

export type SheetInitialTab = "all" | "updates" | "hubs";

export type LightboxReturn =
  | { kind: "popover"; popover: PopoverSurface; editable: boolean }
  | { kind: "host-modal"; modal: HostModalSurface; editable: boolean }
  | {
      kind: "sheet";
      initialTab?: SheetInitialTab;
      initialThreadId?: string;
      targetId?: string;
      pendingReplyDraft?: SheetPendingReplyDraft;
      editable?: boolean;
    };

export interface LightboxSurface {
  kind: "lightbox";
  attachment: Attachment;
  returnTo: LightboxReturn;
}

export type OverlaySurface =
  | { kind: "idle" }
  | PopoverSurface
  | {
      kind: "sheet";
      initialTab?: SheetInitialTab;
      initialThreadId?: string;
      pendingReplyDraft?: SheetPendingReplyDraft;
      returnToMinimized?: PopoverSurface;
    }
  | { kind: "send"; returnToMinimized?: PopoverSurface }
  | { kind: "outline"; returnToMinimized?: PopoverSurface }
  | {
      kind: "comments";
      filterIds?: readonly string[];
      returnToMinimized?: PopoverSurface;
    }
  | { kind: "switcher"; returnToMinimized?: PopoverSurface }
  | { kind: "settings"; returnToMinimized?: PopoverSurface }
  | HostModalSurface
  | StageSurface
  | LightboxSurface;

export type PopoverEdit =
  | { kind: "set_mode"; mode: "note" | "ask" }
  | { kind: "set_text"; text: string }
  | { kind: "add_attachment"; attachment: Attachment }
  | { kind: "remove_attachment"; id: string }
  | { kind: "set_minimized"; minimized: boolean }
  | { kind: "clear_draft" }
  | { kind: "restore_draft"; draft: PopoverDraft };

export type StageEdit =
  | { kind: "switch_mode"; mode: StageMode }
  | { kind: "set_scene"; scene: ExcalidrawScene }
  | { kind: "cancel" };

export type SurfaceAction =
  | {
      type: "set_surface";
      next: OverlaySurface;
      force?: boolean;
      onlyIfIdleOrThreadId?: string;
      onlyIfKind?: OverlaySurface["kind"];
    }
  | { type: "popover_edit"; edit: PopoverEdit }
  | { type: "host_modal_edit"; edit: HostModalEdit }
  | { type: "remap_thread_id"; fromId: string; toId: string }
  | { type: "stage_edit"; edit: StageEdit }
  | { type: "stage_attached"; origin: StageOrigin; attachment: Attachment }
  | { type: "close_lightbox" }
  | { type: "dismiss_escape" };

export interface SurfaceFlags {
  selectionDisabled: boolean;
  selectionBarAllowed: boolean;
  dismissOutsideEnabled: boolean;
  pinsHidden: boolean;
  dockVisible: boolean;
  activeId: string | null;
  openThreadId: string | null;
}

export type EscapeAction =
  | { kind: "none" }
  | { kind: "close_lightbox" }
  | { kind: "attach_stage"; stage: StageSurface }
  | { kind: "cancel_stage" }
  | { kind: "close_sheet" }
  | { kind: "close_send" }
  | { kind: "close_outline" }
  | { kind: "close_comments" }
  | { kind: "close_switcher" }
  | { kind: "close_settings" }
  | { kind: "close_host_modal"; modal: HostModalSurface }
  | { kind: "close_popover"; popover: PopoverSurface };

export const EMPTY_DRAFT: PopoverDraft = { text: "", attachments: [] };
export const IDLE_SURFACE: OverlaySurface = { kind: "idle" };
export const SHEET_SURFACE: OverlaySurface = {
  kind: "sheet",
  initialTab: "all",
};
export const UPDATES_SHEET_SURFACE: OverlaySurface = {
  kind: "sheet",
  initialTab: "updates",
};
export const HUBS_SHEET_SURFACE: OverlaySurface = {
  kind: "sheet",
  initialTab: "hubs",
};
export const SEND_SURFACE: OverlaySurface = { kind: "send" };
export const OUTLINE_SURFACE: OverlaySurface = { kind: "outline" };
export const COMMENTS_SURFACE: OverlaySurface = { kind: "comments" };
export const SWITCHER_SURFACE: OverlaySurface = { kind: "switcher" };
export const SETTINGS_SURFACE: OverlaySurface = { kind: "settings" };

const BASE_FLAGS: SurfaceFlags = {
  selectionDisabled: false,
  selectionBarAllowed: false,
  dismissOutsideEnabled: false,
  pinsHidden: false,
  dockVisible: true,
  activeId: null,
  openThreadId: null,
};

const MODAL_FLAGS: SurfaceFlags = {
  ...BASE_FLAGS,
  selectionDisabled: true,
  pinsHidden: true,
  dockVisible: false,
};

function restoreDraftIfEmpty(
  surface: PopoverSurface,
  draft: PopoverDraft,
): PopoverSurface {
  const isEmpty =
    surface.draft.text.trim() === "" && surface.draft.attachments.length === 0;
  return isEmpty ? { ...surface, draft } : surface;
}

function remapThreadSelection(
  surface: OverlaySurface,
  fromId: string,
  toId: string,
): OverlaySurface {
  if (surface.kind !== "popover" || surface.selection.kind !== "thread") {
    return surface;
  }
  if (surface.selection.threadId !== fromId) return surface;
  return { ...surface, selection: { kind: "thread", threadId: toId } };
}

function setPopoverMinimized(
  surface: PopoverSurface,
  minimized: boolean,
): PopoverSurface {
  if (!minimized) return { ...surface, minimized: false };
  const { returnToMinimized: _dropped, ...rest } = surface;
  return { ...rest, minimized: true };
}

function applyPopoverEdit(
  surface: OverlaySurface,
  edit: PopoverEdit,
): OverlaySurface {
  if (surface.kind !== "popover") return surface;
  switch (edit.kind) {
    case "set_mode":
      return surface.selection.kind === "new"
        ? { ...surface, selection: { ...surface.selection, mode: edit.mode } }
        : surface;
    case "set_text":
      return { ...surface, draft: { ...surface.draft, text: edit.text } };
    case "add_attachment":
      return {
        ...surface,
        draft: {
          ...surface.draft,
          attachments: [...surface.draft.attachments, edit.attachment],
        },
      };
    case "remove_attachment":
      return {
        ...surface,
        draft: {
          ...surface.draft,
          attachments: surface.draft.attachments.filter(
            (a) => a.id !== edit.id,
          ),
        },
      };
    case "set_minimized":
      return setPopoverMinimized(surface, edit.minimized);
    case "clear_draft":
      return { ...surface, draft: EMPTY_DRAFT };
    case "restore_draft":
      return restoreDraftIfEmpty(surface, edit.draft);
    default: {
      const exhaustive: never = edit;
      return exhaustive;
    }
  }
}

function applyHostModalEdit(
  surface: OverlaySurface,
  edit: HostModalEdit,
): OverlaySurface {
  if (surface.kind !== "host-modal") return surface;
  switch (edit.kind) {
    case "set_value":
      return {
        ...surface,
        values: { ...surface.values, [edit.fieldId]: edit.value },
      };
    case "add_attachment":
      return {
        ...surface,
        attachments: [...surface.attachments, edit.attachment],
      };
    case "remove_attachment":
      return {
        ...surface,
        attachments: surface.attachments.filter((a) => a.id !== edit.id),
      };
    default: {
      const exhaustive: never = edit;
      return exhaustive;
    }
  }
}

function cancelStageOrigin(origin: StageOrigin): OverlaySurface {
  if (origin.kind === "popover") return origin.popover;
  if (origin.kind === "send") return SEND_SURFACE;
  if (origin.kind === "host-modal") return origin.modal;
  if (origin.kind === "sheet") {
    return {
      kind: "sheet",
      initialTab: origin.initialTab,
      initialThreadId: origin.threadId,
      pendingReplyDraft: {
        threadKey: origin.threadKey,
        text: origin.draftText,
        attachments: origin.attachments,
      },
    };
  }
  return IDLE_SURFACE;
}

function applyStageEdit(
  surface: OverlaySurface,
  edit: StageEdit,
): OverlaySurface {
  if (surface.kind !== "stage") return surface;
  switch (edit.kind) {
    case "switch_mode": {
      const targetScene = surface.scenes[edit.mode];
      if (surface.mode === edit.mode || !targetScene) return surface;
      const syncedTarget =
        edit.mode === "blank" && targetScene.elements.length === 0
          ? {
              ...targetScene,
              canvasWidth: surface.scene.canvasWidth,
              canvasHeight: surface.scene.canvasHeight,
            }
          : targetScene;
      return {
        ...surface,
        mode: edit.mode,
        scene: syncedTarget,
        scenes: {
          ...surface.scenes,
          [surface.mode]: surface.scene,
          [edit.mode]: syncedTarget,
        },
      };
    }
    case "set_scene":
      return {
        ...surface,
        scene: edit.scene,
        scenes: { ...surface.scenes, [surface.mode]: edit.scene },
      };
    case "cancel":
      return cancelStageOrigin(surface.origin);
    default: {
      const exhaustive: never = edit;
      return exhaustive;
    }
  }
}

function applyStageAttached(
  surface: OverlaySurface,
  origin: StageOrigin,
  attachment: Attachment,
): OverlaySurface {
  if (origin.kind === "region") {
    return {
      kind: "popover",
      selection: {
        kind: "new",
        mode: origin.mode ?? readDefaultCommentMode(),
        anchor: origin.anchor,
        rect: origin.rect,
      },
      draft: { text: "", attachments: [attachment] },
      minimized: false,
    };
  }
  if (origin.kind === "send") {
    return SEND_SURFACE;
  }
  if (origin.kind === "host-modal") {
    return {
      ...origin.modal,
      attachments: upsertAttachment(
        origin.modal.attachments,
        attachment,
        origin.replaceAttachmentId,
      ),
    };
  }
  if (origin.kind === "sheet") {
    return {
      kind: "sheet",
      initialTab: origin.initialTab,
      initialThreadId: origin.threadId,
      pendingReplyDraft: {
        threadKey: origin.threadKey,
        text: origin.draftText,
        attachments: upsertAttachment(
          origin.attachments,
          attachment,
          origin.replaceAttachmentId,
        ),
      },
    };
  }
  const base = surface.kind === "popover" ? surface : origin.popover;
  return {
    ...base,
    draft: {
      ...base.draft,
      attachments: upsertAttachment(
        base.draft.attachments,
        attachment,
        origin.replaceAttachmentId,
      ),
    },
  };
}

function closeLightbox(surface: OverlaySurface): OverlaySurface {
  if (surface.kind !== "lightbox") return surface;
  if (surface.returnTo.kind === "popover") return surface.returnTo.popover;
  if (surface.returnTo.kind === "host-modal") return surface.returnTo.modal;
  return {
    kind: "sheet",
    initialTab: surface.returnTo.initialTab ?? "all",
    ...(surface.returnTo.initialThreadId
      ? { initialThreadId: surface.returnTo.initialThreadId }
      : {}),
    ...(surface.returnTo.pendingReplyDraft
      ? { pendingReplyDraft: surface.returnTo.pendingReplyDraft }
      : {}),
  };
}

function carriedMinimized(surface: OverlaySurface): PopoverSurface | undefined {
  if (
    surface.kind === "send" ||
    surface.kind === "outline" ||
    surface.kind === "comments" ||
    surface.kind === "switcher" ||
    surface.kind === "sheet" ||
    surface.kind === "settings" ||
    surface.kind === "host-modal"
  ) {
    return surface.returnToMinimized;
  }
  return undefined;
}

function activeMinimizedForNext(
  surface: OverlaySurface,
): PopoverSurface | undefined {
  if (surface.kind === "popover" && surface.minimized) return surface;
  return carriedMinimized(surface);
}

function sameSelectionIdentity(
  a: ActiveSelection,
  b: ActiveSelection,
): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "thread" && b.kind === "thread") {
    return a.threadId === b.threadId;
  }
  if (a.kind === "note" && b.kind === "note") {
    return a.noteId === b.noteId;
  }
  return false;
}

function shouldAttachMinimizedToPopover(
  next: PopoverSurface,
  minimized: PopoverSurface,
): boolean {
  if (next.minimized || next.returnToMinimized) return false;
  return !sameSelectionIdentity(next.selection, minimized.selection);
}

function attachToNonPopoverSurface(
  next: Exclude<OverlaySurface, PopoverSurface>,
  minimized: PopoverSurface,
): OverlaySurface {
  switch (next.kind) {
    case "send":
    case "outline":
    case "comments":
    case "switcher":
    case "sheet":
    case "settings":
    case "host-modal":
      return next.returnToMinimized
        ? next
        : { ...next, returnToMinimized: minimized };
    default:
      return next;
  }
}

function attachReturnToMinimized(
  next: OverlaySurface,
  minimized: PopoverSurface | undefined,
): OverlaySurface {
  if (!minimized) return next;
  if (next.kind === "popover") {
    return shouldAttachMinimizedToPopover(next, minimized)
      ? { ...next, returnToMinimized: minimized }
      : next;
  }
  return attachToNonPopoverSurface(next, minimized);
}

function matchesRestoreGuard(
  surface: OverlaySurface,
  onlyIfIdleOrThreadId: string | undefined,
): boolean {
  if (!onlyIfIdleOrThreadId) return true;
  if (surface.kind === "idle") return true;
  if (
    surface.kind === "popover" &&
    surface.selection.kind === "thread" &&
    surface.selection.threadId === onlyIfIdleOrThreadId
  ) {
    return true;
  }
  return false;
}

function hasDraftContent(draft: PopoverDraft): boolean {
  return draft.text.trim().length > 0 || draft.attachments.length > 0;
}

function mergePreservedPopoverDraft(
  surface: OverlaySurface,
  next: OverlaySurface,
): OverlaySurface {
  if (next.kind !== "popover") return next;
  const candidate =
    surface.kind === "popover" &&
    sameSelectionIdentity(surface.selection, next.selection)
      ? surface
      : activeMinimizedForNext(surface);
  if (
    !candidate ||
    !sameSelectionIdentity(candidate.selection, next.selection) ||
    !hasDraftContent(candidate.draft)
  ) {
    return next;
  }
  return { ...next, draft: candidate.draft, minimized: false };
}

function applySetSurface(
  surface: OverlaySurface,
  action: {
    next: OverlaySurface;
    force?: boolean;
    onlyIfIdleOrThreadId?: string;
    onlyIfKind?: OverlaySurface["kind"];
  },
): OverlaySurface {
  if (action.onlyIfKind && surface.kind !== action.onlyIfKind) {
    return surface;
  }
  if (!matchesRestoreGuard(surface, action.onlyIfIdleOrThreadId)) {
    return surface;
  }
  if (action.force) return action.next;
  if (action.next.kind === "idle") {
    return carriedMinimized(surface) ?? action.next;
  }
  const next = mergePreservedPopoverDraft(surface, action.next);
  return attachReturnToMinimized(next, activeMinimizedForNext(surface));
}

function dismissEscape(surface: OverlaySurface): OverlaySurface {
  if (surface.kind === "lightbox") return closeLightbox(surface);
  if (surface.kind === "stage") {
    return applyStageEdit(surface, { kind: "cancel" });
  }
  return carriedMinimized(surface) ?? IDLE_SURFACE;
}

export function overlayReducer(
  surface: OverlaySurface,
  action: SurfaceAction,
): OverlaySurface {
  switch (action.type) {
    case "set_surface":
      return applySetSurface(surface, action);
    case "popover_edit":
      return applyPopoverEdit(surface, action.edit);
    case "host_modal_edit":
      return applyHostModalEdit(surface, action.edit);
    case "remap_thread_id":
      return remapThreadSelection(surface, action.fromId, action.toId);
    case "stage_edit":
      return applyStageEdit(surface, action.edit);
    case "stage_attached":
      return applyStageAttached(surface, action.origin, action.attachment);
    case "close_lightbox":
      return closeLightbox(surface);
    case "dismiss_escape":
      return dismissEscape(surface);
    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}

function selectionIds(
  selection: ActiveSelection,
): Pick<SurfaceFlags, "activeId" | "openThreadId"> {
  return {
    activeId: activeItemId(selection),
    openThreadId: selection.kind === "thread" ? selection.threadId : null,
  };
}

const STATIC_SURFACE_FLAGS: Readonly<
  Partial<Record<OverlaySurface["kind"], SurfaceFlags>>
> = {
  idle: { ...BASE_FLAGS, selectionBarAllowed: true },
  send: { ...BASE_FLAGS, selectionDisabled: true, dismissOutsideEnabled: true },
  outline: {
    ...BASE_FLAGS,
    selectionDisabled: true,
    dismissOutsideEnabled: true,
  },
  comments: {
    ...BASE_FLAGS,
    selectionDisabled: true,
    dismissOutsideEnabled: true,
  },
  switcher: {
    ...BASE_FLAGS,
    selectionDisabled: true,
    dismissOutsideEnabled: false,
  },
  sheet: MODAL_FLAGS,
  settings: MODAL_FLAGS,
  "host-modal": MODAL_FLAGS,
  stage: MODAL_FLAGS,
};

export function selectSurfaceFlags(surface: OverlaySurface): SurfaceFlags {
  const staticFlags = STATIC_SURFACE_FLAGS[surface.kind];
  if (staticFlags) return staticFlags;
  if (surface.kind === "popover") {
    const ids = selectionIds(surface.selection);
    return {
      ...BASE_FLAGS,
      selectionBarAllowed: true,
      dismissOutsideEnabled: !surface.minimized,
      activeId: ids.activeId,
      openThreadId: surface.minimized ? null : ids.openThreadId,
    };
  }
  if (surface.kind === "lightbox") {
    if (
      surface.returnTo.kind === "sheet" ||
      surface.returnTo.kind === "host-modal"
    ) {
      return MODAL_FLAGS;
    }
    return {
      ...BASE_FLAGS,
      selectionDisabled: true,
      ...selectionIds(surface.returnTo.popover.selection),
    };
  }
  return BASE_FLAGS;
}

const STATIC_ESCAPE_ACTIONS: Readonly<
  Partial<Record<OverlaySurface["kind"], EscapeAction>>
> = {
  idle: { kind: "none" },
  sheet: { kind: "close_sheet" },
  send: { kind: "close_send" },
  outline: { kind: "close_outline" },
  comments: { kind: "close_comments" },
  switcher: { kind: "close_switcher" },
  settings: { kind: "close_settings" },
  lightbox: { kind: "close_lightbox" },
};

export function selectEscapeAction(surface: OverlaySurface): EscapeAction {
  const staticAction = STATIC_ESCAPE_ACTIONS[surface.kind];
  if (staticAction) return staticAction;
  if (surface.kind === "popover") {
    return { kind: "close_popover", popover: surface };
  }
  if (surface.kind === "host-modal") {
    return { kind: "close_host_modal", modal: surface };
  }
  if (surface.kind === "stage") {
    return surface.scene.elements.length > 0
      ? { kind: "attach_stage", stage: surface }
      : { kind: "cancel_stage" };
  }
  return { kind: "none" };
}
