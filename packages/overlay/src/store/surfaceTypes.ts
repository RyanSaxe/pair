/** Shapes of every overlay surface and the actions that move between them. */
import type { Anchor, Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import type { ExcalidrawScene } from "../drawing/scene.ts";
import type { HostModalSpec } from "../hostModalSpec.ts";
import type { BoxRect } from "../targeting/domTarget.ts";

export type ActiveSelection =
  | { kind: "new"; mode: "note" | "ask"; anchor: Anchor; rect: BoxRect }
  | { kind: "note"; noteId: string }
  | { kind: "thread"; threadId: string };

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
