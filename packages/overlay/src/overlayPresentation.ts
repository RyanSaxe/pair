import type {
  OverlayConfig,
  OverlayOutlineConfig,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { OverlaySyncState } from "./hooks/useOverlayState.ts";
import type {
  OverlaySurface,
  PopoverSurface,
  selectSurfaceFlags,
} from "./state/surface.ts";
import { isCompactViewport } from "./viewport.ts";

const STAGE_LOAD_ERROR =
  "Could not load drawing tool — reload the page to retry";
const LIGHTBOX_LOAD_ERROR =
  "Could not load image preview — reload the page to retry";

const DOCK_TOOLTIP_SUPPRESSED_SURFACES = new Set<OverlaySurface["kind"]>([
  "send",
  "outline",
  "sheet",
  "settings",
]);

const PICK_STATUS_PILL: OverlaySyncState["statusPill"] = {
  tone: "accent",
  text: "Tap anything to comment",
  actionLabel: "Cancel",
  action: { kind: "cancel_pick" },
};

const CAPTURE_STATUS_PILL: OverlaySyncState["statusPill"] = {
  tone: "accent",
  text: "Drag to capture region",
  actionLabel: "Cancel",
  action: { kind: "cancel_capture" },
};

export const MODAL_BLOCKED_SURFACES = new Set<OverlaySurface["kind"]>([
  "stage",
  "lightbox",
  "sheet",
  "settings",
]);

function shouldHideDockPill(surface: OverlaySurface): boolean {
  if (surface.kind === "send" || surface.kind === "outline") return true;
  return (
    surface.kind === "popover" && !surface.minimized && isCompactViewport()
  );
}

function resolveLiveStatusText(
  pillText: string | undefined,
  pickMode: boolean,
  captureMode: boolean,
): string {
  if (pillText) return pillText;
  if (captureMode) return "Screenshot capture mode active";
  return pickMode ? "Pick element to comment" : "";
}

function deriveInteractionFlags(input: {
  surface: OverlaySurface;
  flags: ReturnType<typeof selectSurfaceFlags>;
  pickMode: boolean;
  captureMode: boolean;
}): {
  activeMinimized: PopoverSurface | undefined;
  commentActive: boolean;
  allowShiftCapture: boolean;
  selectionDisabled: boolean;
  allowSelectionBar: boolean;
} {
  const { surface, flags, pickMode, captureMode } = input;
  const activeMinimized =
    surface.kind === "popover" && surface.minimized ? surface : undefined;
  const canComment = surface.kind === "idle" || activeMinimized !== undefined;
  const shieldActive = pickMode || captureMode;
  return {
    activeMinimized,
    commentActive: canComment,
    allowShiftCapture: !MODAL_BLOCKED_SURFACES.has(surface.kind) && !pickMode,
    selectionDisabled: flags.selectionDisabled || shieldActive,
    allowSelectionBar: flags.selectionBarAllowed && !shieldActive,
  };
}

export function shouldShowOutlineTrigger(config: OverlayConfig): boolean {
  if (config.hostOwnsNavigation === true) return false;
  const outline = config.outline;
  if (!outline) return false;
  return outline.pages.length > 1 || outline.latestRevision > 1;
}

function buildPastRevisionStatusPill(
  outline: OverlayOutlineConfig | undefined,
): OverlaySyncState["statusPill"] {
  if (!outline || outline.currentRevision >= outline.latestRevision) {
    return null;
  }
  const cur = outline.currentRevision;
  return {
    tone: "warn",
    text: `Viewing v${cur} of ${outline.latestRevision} · Read only`,
    actionLabel: "Latest",
    actionTone: "accent",
    action: {
      kind: "navigate_href",
      href: outline.latestHref,
    },
    bypassSuppress: true,
  };
}

function isPassiveOfflinePill(pill: OverlaySyncState["statusPill"]): boolean {
  return Boolean(pill?.dismissKey?.startsWith("state:offline:"));
}

function resolveDockStatusPill(input: {
  pill: OverlaySyncState["statusPill"];
  pickMode: boolean;
  captureMode: boolean;
  outline?: OverlayOutlineConfig;
}): OverlaySyncState["statusPill"] {
  if (input.captureMode) return CAPTURE_STATUS_PILL;
  if (input.pickMode) return PICK_STATUS_PILL;
  const pastPill = buildPastRevisionStatusPill(input.outline);
  if (pastPill && (!input.pill || isPassiveOfflinePill(input.pill))) {
    return pastPill;
  }
  return input.pill;
}

export function deriveOverlayPresentation(input: {
  surface: OverlaySurface;
  sync: OverlaySyncState;
  flags: ReturnType<typeof selectSurfaceFlags>;
  pickMode: boolean;
  captureMode: boolean;
  suppressStatusPill: boolean;
  outline?: OverlayOutlineConfig;
}): {
  dockStatusPill: OverlaySyncState["statusPill"];
  hideDockPill: boolean;
  hideDockTooltips: boolean;
  dockHasStatusPill: boolean;
  activeMinimized: PopoverSurface | undefined;
  commentActive: boolean;
  allowShiftCapture: boolean;
  selectionDisabled: boolean;
  allowSelectionBar: boolean;
  liveStatusText: string;
  chunkErrMsg: string;
} {
  const {
    surface,
    sync,
    flags,
    pickMode,
    captureMode,
    suppressStatusPill,
    outline,
  } = input;
  const pill = sync.statusPill;
  const dockStatusPill = resolveDockStatusPill({
    pill,
    pickMode,
    captureMode,
    outline,
  });
  const hideDockPill =
    shouldHideDockPill(surface) ||
    (suppressStatusPill && !dockStatusPill?.bypassSuppress);
  return {
    ...deriveInteractionFlags({ surface, flags, pickMode, captureMode }),
    dockStatusPill,
    hideDockPill,
    hideDockTooltips: DOCK_TOOLTIP_SUPPRESSED_SURFACES.has(surface.kind),
    dockHasStatusPill: !hideDockPill && dockStatusPill !== null,
    liveStatusText: resolveLiveStatusText(
      dockStatusPill?.text,
      pickMode,
      captureMode,
    ),
    chunkErrMsg:
      surface.kind === "lightbox" ? LIGHTBOX_LOAD_ERROR : STAGE_LOAD_ERROR,
  };
}
