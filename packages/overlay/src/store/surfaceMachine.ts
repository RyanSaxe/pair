/**
 * Pure OverlaySurface state machine, visibility flags, and Escape-key policy.
 */
import type { Anchor, Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import type { ExcalidrawScene } from "../drawing/scene.ts";
import type { BoxRect } from "../hooks/commentTargeting.ts";
import type { HostModalSpec } from "../hostBridge.ts";
import { readDefaultCommentMode } from "../state/overlayPrefs.ts";
import { parseInboxLocationParams } from "../workbench/workbenchModel.ts";

export type ActiveSelection =
  | { kind: "new"; mode: "note" | "ask"; anchor: Anchor; rect: BoxRect }
  | { kind: "note"; noteId: string }
  | { kind: "thread"; threadId: string };

export function activeItemId(active: ActiveSelection | null): string | null {
  if (active?.kind === "note") return active.noteId;
  return active?.kind === "thread" ? active.threadId : null;
}

export function upsertAttachment(
  list: Attachment[],
  next: Attachment,
  replaceId?: string,
): Attachment[] {
  return replaceId
    ? list.map((item) => (item.id === replaceId ? next : item))
    : [...list, next];
}

export interface PopoverDraft {
  text: string;
  attachments: Attachment[];
}

export interface PopoverSurface {
  kind: "popover";
  selection: ActiveSelection;
  draft: PopoverDraft;
  autoFocusComposer?: boolean;
  highlightQuery?: string;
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

export interface LightboxImage {
  readonly src: string;
  readonly alt?: string;
  readonly caption?: string;
}

export type LightboxReturn =
  | { kind: "idle" }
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

export type OverlaySurface =
  | { kind: "idle" }
  | PopoverSurface
  | {
      kind: "sheet";
      initialTab?: SheetInitialTab;
      initialThreadId?: string;
      initialNotificationId?: string;
      pendingReplyDraft?: SheetPendingReplyDraft;
    }
  | { kind: "send" }
  | { kind: "outline" }
  | { kind: "compare"; leftRev?: number; rightRev?: number }
  | { kind: "comments"; filterIds?: readonly string[] }
  | { kind: "settings"; initialTab?: string }
  | HostModalSurface
  | StageSurface
  | {
      kind: "lightbox";
      attachment?: Attachment;
      image?: LightboxImage;
      returnTo: LightboxReturn;
    };

export type PopoverEdit =
  | { kind: "set_mode"; mode: "note" | "ask" }
  | { kind: "set_text"; text: string }
  | { kind: "add_attachment"; attachment: Attachment }
  | { kind: "remove_attachment"; id: string }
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
  readonly selectionDisabled: boolean;
  readonly selectionBarAllowed: boolean;
  readonly dismissOutsideEnabled: boolean;
  readonly pinsHidden: boolean;
  readonly dockVisible: boolean;
  readonly activeId: string | null;
  readonly openThreadId: string | null;
}

export type EscapeAction =
  | { kind: "none" }
  | { kind: "close_lightbox" }
  | { kind: "attach_stage"; stage: StageSurface }
  | { kind: "cancel_stage" }
  | { kind: "close_sheet" }
  | { kind: "close_send" }
  | { kind: "close_outline" }
  | { kind: "close_compare" }
  | { kind: "close_comments" }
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
export const COMPARE_SURFACE: OverlaySurface = { kind: "compare" };
export const COMMENTS_SURFACE: OverlaySurface = { kind: "comments" };
export const SETTINGS_SURFACE: OverlaySurface = { kind: "settings" };
export const SHORTCUTS_SETTINGS_SURFACE: OverlaySurface = {
  kind: "settings",
  initialTab: "shortcuts",
};

export const MODAL_BLOCKED_SURFACES = new Set<OverlaySurface["kind"]>([
  "stage",
  "lightbox",
  "sheet",
  "compare",
  "settings",
  "host-modal",
]);

export function isDockPopoverSurface(kind: OverlaySurface["kind"]): boolean {
  return kind === "send" || kind === "outline" || kind === "comments";
}

export function resolveInitialOverlaySurface(): OverlaySurface {
  if (typeof window === "undefined") return IDLE_SURFACE;
  const { openInbox, threadId } = parseInboxLocationParams(
    window.location.search,
  );
  if (!openInbox) return IDLE_SURFACE;
  return {
    kind: "sheet",
    initialTab: "updates",
    ...(threadId ? { initialThreadId: threadId } : {}),
  };
}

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
const POPOVER_FLAGS: SurfaceFlags = {
  ...BASE_FLAGS,
  selectionDisabled: true,
  dismissOutsideEnabled: true,
};
const STATIC_SURFACE_FLAGS: Readonly<
  Partial<Record<OverlaySurface["kind"], SurfaceFlags>>
> = {
  idle: { ...BASE_FLAGS, selectionBarAllowed: true },
  send: POPOVER_FLAGS,
  outline: POPOVER_FLAGS,
  comments: POPOVER_FLAGS,
  sheet: MODAL_FLAGS,
  compare: MODAL_FLAGS,
  settings: MODAL_FLAGS,
  "host-modal": MODAL_FLAGS,
  stage: MODAL_FLAGS,
};

const hasDraftContent = (draft: PopoverDraft): boolean =>
  draft.text.trim().length > 0 || draft.attachments.length > 0;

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
    case "clear_draft":
      return { ...surface, draft: EMPTY_DRAFT };
    case "restore_draft":
      return hasDraftContent(surface.draft)
        ? surface
        : { ...surface, draft: edit.draft };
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
  if (edit.kind === "set_value") {
    return {
      ...surface,
      values: { ...surface.values, [edit.fieldId]: edit.value },
    };
  }
  if (edit.kind === "add_attachment") {
    return {
      ...surface,
      attachments: [...surface.attachments, edit.attachment],
    };
  }
  return {
    ...surface,
    attachments: surface.attachments.filter((a) => a.id !== edit.id),
  };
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
  if (edit.kind === "cancel") return cancelStageOrigin(surface.origin);
  if (edit.kind === "set_scene") {
    return {
      ...surface,
      scene: edit.scene,
      scenes: { ...surface.scenes, [surface.mode]: edit.scene },
    };
  }
  const target = surface.scenes[edit.mode];
  if (surface.mode === edit.mode || !target) return surface;
  const synced =
    edit.mode === "blank" && target.elements.length === 0
      ? {
          ...target,
          canvasWidth: surface.scene.canvasWidth,
          canvasHeight: surface.scene.canvasHeight,
        }
      : target;
  return {
    ...surface,
    mode: edit.mode,
    scene: synced,
    scenes: {
      ...surface.scenes,
      [surface.mode]: surface.scene,
      [edit.mode]: synced,
    },
  };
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
    };
  }
  if (origin.kind === "send") return SEND_SURFACE;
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

function closeLightboxSurface(surface: OverlaySurface): OverlaySurface {
  if (surface.kind !== "lightbox") return surface;
  if (surface.returnTo.kind === "idle") return IDLE_SURFACE;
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

function sameSelectionIdentity(
  a: ActiveSelection,
  b: ActiveSelection,
): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "thread" && b.kind === "thread") {
    return a.threadId === b.threadId;
  }
  return a.kind === "note" && b.kind === "note" && a.noteId === b.noteId;
}

function matchesRestoreGuard(
  surface: OverlaySurface,
  onlyIfIdleOrThreadId: string | undefined,
): boolean {
  if (!onlyIfIdleOrThreadId || surface.kind === "idle") return true;
  return (
    surface.kind === "popover" &&
    surface.selection.kind === "thread" &&
    surface.selection.threadId === onlyIfIdleOrThreadId
  );
}

function applySetSurface(
  surface: OverlaySurface,
  action: Extract<SurfaceAction, { type: "set_surface" }>,
): OverlaySurface {
  if (action.onlyIfKind && surface.kind !== action.onlyIfKind) return surface;
  if (!matchesRestoreGuard(surface, action.onlyIfIdleOrThreadId)) {
    return surface;
  }
  if (
    action.force ||
    action.next.kind !== "popover" ||
    surface.kind !== "popover"
  ) {
    return action.next;
  }
  return sameSelectionIdentity(surface.selection, action.next.selection) &&
    hasDraftContent(surface.draft)
    ? { ...action.next, draft: surface.draft }
    : action.next;
}

function remapSurfaceThreadId(
  surface: OverlaySurface,
  fromId: string,
  toId: string,
): OverlaySurface {
  return surface.kind === "popover" &&
    surface.selection.kind === "thread" &&
    surface.selection.threadId === fromId
    ? { ...surface, selection: { kind: "thread", threadId: toId } }
    : surface;
}

function dismissSurfaceEscape(surface: OverlaySurface): OverlaySurface {
  if (surface.kind === "lightbox") return closeLightboxSurface(surface);
  if (surface.kind === "stage") return cancelStageOrigin(surface.origin);
  return IDLE_SURFACE;
}

export function reduceSurface(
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
      return remapSurfaceThreadId(surface, action.fromId, action.toId);
    case "stage_edit":
      return applyStageEdit(surface, action.edit);
    case "stage_attached":
      return applyStageAttached(surface, action.origin, action.attachment);
    case "close_lightbox":
      return closeLightboxSurface(surface);
    case "dismiss_escape":
      return dismissSurfaceEscape(surface);
    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}

const selectionIds = (selection: ActiveSelection) => ({
  activeId: activeItemId(selection),
  openThreadId: selection.kind === "thread" ? selection.threadId : null,
});

export function selectSurfaceFlags(surface: OverlaySurface): SurfaceFlags {
  const staticFlags = STATIC_SURFACE_FLAGS[surface.kind];
  if (staticFlags) return staticFlags;
  if (surface.kind === "popover") {
    return {
      ...BASE_FLAGS,
      selectionBarAllowed: true,
      dismissOutsideEnabled: true,
      ...selectionIds(surface.selection),
    };
  }
  if (surface.kind === "lightbox") {
    if (
      surface.returnTo.kind === "sheet" ||
      surface.returnTo.kind === "host-modal"
    ) {
      return MODAL_FLAGS;
    }
    return surface.returnTo.kind === "popover"
      ? {
          ...BASE_FLAGS,
          selectionDisabled: true,
          ...selectionIds(surface.returnTo.popover.selection),
        }
      : { ...BASE_FLAGS, selectionDisabled: true };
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
  compare: { kind: "close_compare" },
  comments: { kind: "close_comments" },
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
