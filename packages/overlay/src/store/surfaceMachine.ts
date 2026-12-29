import type { Anchor, Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import type { ExcalidrawScene } from "../drawing/scene.ts";
import type { HostModalSpec } from "../overlayConfig.ts";
import type { BoxRect } from "../targeting/domTarget.ts";
import { readDefaultCommentMode } from "../state/overlayPrefs.ts";
import { parseInboxLocationParams } from "../workbench/workbenchModel.ts";

export type ActiveSelection =
  | { kind: "new"; mode: "note" | "ask"; anchor: Anchor; rect: BoxRect }
  | { kind: "note"; noteId: string }
  | { kind: "thread"; threadId: string };

export interface PopoverDraft {
  text: string;
  attachments: Attachment[];
  clientRequestId?: string;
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
      returnToPopover?: {
        readonly popover: PopoverSurface;
        readonly label: string;
        readonly isThread: boolean;
      };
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
  | { kind: "clear_draft" };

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

/** What Escape does: most surfaces just close, three need work first. */
export type EscapeAction =
  | { kind: "none" }
  | { kind: "dismiss" }
  | { kind: "attach_stage"; stage: StageSurface }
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

function activeItemId(active: ActiveSelection): string | null {
  if (active.kind === "note") return active.noteId;
  return active.kind === "thread" ? active.threadId : null;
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

/** A new-comment popover nobody has typed in or attached to yet. */
export const isUntouchedNewPopover = (surface: OverlaySurface): boolean =>
  surface.kind === "popover" &&
  surface.selection.kind === "new" &&
  !hasDraftContent(surface.draft);

const removeAttachment = (
  list: readonly Attachment[],
  id: string,
): Attachment[] => list.filter((a) => a.id !== id);

function reducePopoverDraft(
  draft: PopoverDraft,
  edit: Exclude<PopoverEdit, { kind: "set_mode" }>,
): PopoverDraft {
  switch (edit.kind) {
    case "set_text":
      return { text: edit.text, attachments: draft.attachments };
    case "add_attachment":
      return {
        text: draft.text,
        attachments: [...draft.attachments, edit.attachment],
      };
    case "remove_attachment":
      return {
        text: draft.text,
        attachments: removeAttachment(draft.attachments, edit.id),
      };
    case "clear_draft":
      return EMPTY_DRAFT;
    default:
      return draft;
  }
}

function applyPopoverEdit(
  surface: OverlaySurface,
  edit: PopoverEdit,
): OverlaySurface {
  if (surface.kind !== "popover") return surface;
  if (edit.kind !== "set_mode") {
    const draft = reducePopoverDraft(surface.draft, edit);
    return draft === surface.draft ? surface : { ...surface, draft };
  }
  return surface.selection.kind === "new"
    ? { ...surface, selection: { ...surface.selection, mode: edit.mode } }
    : surface;
}

function applyHostModalEdit(
  surface: OverlaySurface,
  edit: HostModalEdit,
): OverlaySurface {
  if (surface.kind !== "host-modal") return surface;
  const { values, attachments } = surface;
  if (edit.kind === "set_value") {
    return { ...surface, values: { ...values, [edit.fieldId]: edit.value } };
  }
  return {
    ...surface,
    attachments:
      edit.kind === "add_attachment"
        ? [...attachments, edit.attachment]
        : removeAttachment(attachments, edit.id),
  };
}

const sheetWithReplyDraft = (
  origin: Extract<StageOrigin, { kind: "sheet" }>,
  attachments: Attachment[],
): OverlaySurface => ({
  kind: "sheet",
  initialTab: origin.initialTab,
  initialThreadId: origin.threadId,
  pendingReplyDraft: {
    threadKey: origin.threadKey,
    text: origin.draftText,
    attachments,
  },
});

function cancelStageOrigin(origin: StageOrigin): OverlaySurface {
  if (origin.kind === "popover") return origin.popover;
  if (origin.kind === "send") return SEND_SURFACE;
  if (origin.kind === "host-modal") return origin.modal;
  if (origin.kind === "sheet") {
    return sheetWithReplyDraft(origin, origin.attachments);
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
  const attachTo = (list: Attachment[]): Attachment[] =>
    upsertAttachment(list, attachment, origin.replaceAttachmentId);
  if (origin.kind === "host-modal") {
    const { modal } = origin;
    return { ...modal, attachments: attachTo(modal.attachments) };
  }
  if (origin.kind === "sheet") {
    return sheetWithReplyDraft(origin, attachTo(origin.attachments));
  }
  const base = surface.kind === "popover" ? surface : origin.popover;
  return {
    ...base,
    draft: { ...base.draft, attachments: attachTo(base.draft.attachments) },
  };
}

function closeLightboxSurface(surface: OverlaySurface): OverlaySurface {
  if (surface.kind !== "lightbox") return surface;
  const { returnTo } = surface;
  if (returnTo.kind === "idle") return IDLE_SURFACE;
  if (returnTo.kind === "popover") return returnTo.popover;
  if (returnTo.kind === "host-modal") return returnTo.modal;
  return {
    kind: "sheet",
    initialTab: returnTo.initialTab ?? "all",
    initialThreadId: returnTo.initialThreadId,
    pendingReplyDraft: returnTo.pendingReplyDraft,
  };
}

const sameSelectionIdentity = (
  a: ActiveSelection,
  b: ActiveSelection,
): boolean =>
  a.kind !== "new" && a.kind === b.kind && activeItemId(a) === activeItemId(b);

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
    default:
      return surface;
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
  if (surface.kind !== "lightbox") return BASE_FLAGS;
  const { returnTo } = surface;
  if (returnTo.kind === "sheet" || returnTo.kind === "host-modal") {
    return MODAL_FLAGS;
  }
  return {
    ...BASE_FLAGS,
    selectionDisabled: true,
    ...(returnTo.kind === "popover"
      ? selectionIds(returnTo.popover.selection)
      : {}),
  };
}

function askDraftKeyForAnchor(anchor: Anchor): string {
  const sel = "selector" in anchor ? (anchor.selector ?? "") : "";
  const extra = anchor.kind === "text" ? `|${anchor.quote}` : "";
  return `new-ask:${anchor.route ?? ""}|${anchor.kind}|${sel}${extra}`;
}

export const draftKeyForSelection = (sel: ActiveSelection): string | null => {
  if (sel.kind === "thread") return sel.threadId;
  return sel.kind === "new" && sel.mode === "ask"
    ? askDraftKeyForAnchor(sel.anchor)
    : null;
};

const samePopoverDraft = (a: PopoverDraft | undefined, b: PopoverDraft) =>
  a?.text === b.text &&
  (a.attachments === b.attachments ||
    (a.attachments.length === b.attachments.length &&
      a.attachments.every((att, i) => att.id === b.attachments[i]?.id)));

export function updatePopoverDraftMap(
  prev: ReadonlyMap<string, PopoverDraft>,
  key: string,
  draft: PopoverDraft | null,
): ReadonlyMap<string, PopoverDraft> {
  if (!draft || !hasDraftContent(draft)) {
    if (!prev.has(key)) return prev;
    const next = new Map(prev);
    next.delete(key);
    return next;
  }
  return samePopoverDraft(prev.get(key), draft)
    ? prev
    : new Map(prev).set(key, draft);
}

function hydratePopoverDraft(
  surface: OverlaySurface,
  drafts: ReadonlyMap<string, PopoverDraft>,
  force?: boolean,
): OverlaySurface {
  if (force || surface.kind !== "popover" || hasDraftContent(surface.draft)) {
    return surface;
  }
  const directKey = draftKeyForSelection(surface.selection);
  const directSaved = directKey ? drafts.get(directKey) : undefined;
  if (directSaved) return { ...surface, draft: directSaved };
  if (surface.selection.kind !== "new" || surface.selection.mode === "ask") {
    return surface;
  }
  const savedAsk = drafts.get(askDraftKeyForAnchor(surface.selection.anchor));
  if (!savedAsk) return surface;
  return {
    ...surface,
    selection: { ...surface.selection, mode: "ask" },
    draft: savedAsk,
  };
}

function remapDraftMapKey(
  drafts: ReadonlyMap<string, PopoverDraft>,
  fromId: string,
  toId: string,
): ReadonlyMap<string, PopoverDraft> {
  const moved = drafts.get(fromId);
  if (!moved) return drafts;
  const next = new Map(drafts);
  next.delete(fromId);
  next.set(toId, moved);
  return next;
}

type SyncedDrafts = {
  readonly surface: OverlaySurface;
  readonly popoverDrafts: ReadonlyMap<string, PopoverDraft>;
};

function syncPopoverEditDraft(
  drafts: ReadonlyMap<string, PopoverDraft>,
  surface: PopoverSurface,
  edit: PopoverEdit,
): SyncedDrafts {
  const key = draftKeyForSelection(surface.selection);
  if (!key) return { surface, popoverDrafts: drafts };
  if (edit.kind === "set_mode") {
    return {
      surface: hydratePopoverDraft(surface, drafts),
      popoverDrafts: drafts,
    };
  }
  const nextDraft = edit.kind === "clear_draft" ? null : surface.draft;
  return {
    surface,
    popoverDrafts: updatePopoverDraftMap(drafts, key, nextDraft),
  };
}

export function syncSurfacePopoverDrafts(
  drafts: ReadonlyMap<string, PopoverDraft>,
  action: SurfaceAction,
  rawNext: OverlaySurface,
): SyncedDrafts {
  if (action.type === "remap_thread_id") {
    return {
      surface: rawNext,
      popoverDrafts: remapDraftMapKey(drafts, action.fromId, action.toId),
    };
  }
  if (action.type === "set_surface") {
    return {
      surface: hydratePopoverDraft(rawNext, drafts, action.force),
      popoverDrafts: drafts,
    };
  }
  if (action.type === "popover_edit" && rawNext.kind === "popover") {
    return syncPopoverEditDraft(drafts, rawNext, action.edit);
  }
  if (action.type === "stage_attached" && rawNext.kind === "popover") {
    const key = draftKeyForSelection(rawNext.selection);
    const popoverDrafts = key
      ? updatePopoverDraftMap(drafts, key, rawNext.draft)
      : drafts;
    return { surface: rawNext, popoverDrafts };
  }
  return { surface: rawNext, popoverDrafts: drafts };
}

export function selectEscapeAction(surface: OverlaySurface): EscapeAction {
  if (surface.kind === "idle") return { kind: "none" };
  if (surface.kind === "popover") {
    return { kind: "close_popover", popover: surface };
  }
  if (surface.kind === "host-modal") {
    return { kind: "close_host_modal", modal: surface };
  }
  return surface.kind === "stage" && surface.scene.elements.length > 0
    ? { kind: "attach_stage", stage: surface }
    : { kind: "dismiss" };
}
