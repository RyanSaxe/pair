import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import type { PopoverTarget } from "../store/anchorReveal.ts";
import {
  edgeOfSlot,
  type DockSlot,
  type SafeInsets,
} from "../dock/dockGeometry.ts";
import {
  readTopConsoleClearance,
  resolveLockedPopoverLayout,
  resolveTargetLineRects,
  type LockedDesktopLayout,
} from "../popoverLayout.ts";
import { readVisualViewport } from "../viewport.ts";
import {
  useSurfaceInteraction,
  type SurfaceInteraction,
} from "./surfaceInteraction.ts";
import { useBoxMorph } from "./surfaceMotion.ts";

interface UsePopoverMorphOptions {
  readonly dialogRef: RefObject<HTMLDialogElement | null>;
  readonly idKey: string;
  readonly targetKind: "new" | "note" | "thread";
  readonly resolved: boolean;
  readonly wide: boolean;
  readonly hasRunError: boolean;
  readonly hasErrorBanner: boolean;
  readonly hasOfflineNotice: boolean;
  readonly draftKey: string;
  readonly messageCount: number;
  readonly hasStatus: boolean;
  readonly interaction: SurfaceInteraction;
}

const flag = (value: boolean): number => (value ? 1 : 0);

function buildMorphKey(opts: UsePopoverMorphOptions): string {
  return `${opts.targetKind}:${flag(opts.wide)}:${flag(opts.hasRunError)}`;
}

function buildLiveRectKey(opts: UsePopoverMorphOptions): string {
  const { size } = opts.interaction;
  return [
    opts.draftKey,
    opts.messageCount,
    flag(opts.resolved),
    flag(opts.hasStatus),
    flag(opts.hasErrorBanner),
    flag(opts.hasOfflineNotice),
    size?.width ?? "",
    size?.height ?? "",
  ].join(":");
}

/**
 * Owns discrete width+height box morphs for the Popover dialog (new->thread,
 * run error, and wide frame reveal), while keeping typing, Fold banners,
 * resolve/reopen composer fold, dragging, and manual resizing excluded from
 * `morphKey`.
 */
function usePopoverMorph(opts: UsePopoverMorphOptions): void {
  const { interaction } = opts;
  useBoxMorph(opts.dialogRef, {
    morphKey: buildMorphKey(opts),
    resetKey: opts.idKey,
    liveRectKey: buildLiveRectKey(opts),
    disabled: Boolean(interaction.resizing || interaction.draggingAttr),
    requireOpenPhase: true,
  });
}

function syncModePillIndicator(
  dialog: HTMLElement,
  mode: "note" | "ask",
): HTMLElement | null {
  const list = dialog.querySelector<HTMLElement>(".mode-inline");
  const active =
    list?.querySelector<HTMLElement>(`.mode-pill.${mode}`) ??
    list?.querySelector<HTMLElement>(".mode-pill.on");
  if (!list || !active) return null;
  list.style.setProperty("--mode-pill-x", `${active.offsetLeft}px`);
  list.style.setProperty("--mode-pill-w", `${active.offsetWidth}px`);
  return list;
}

/** Drives the sliding pill indicator behind the Note / Ask mode toggle. */
function useModePillIndicator(
  dialogRef: RefObject<HTMLDialogElement | null>,
  mode: "note" | "ask",
  active: boolean,
): void {
  const readyRef = useRef(false);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !active) {
      readyRef.current = false;
      return undefined;
    }
    const list = syncModePillIndicator(dialog, mode);
    if (!list) return undefined;
    let rafId = 0;
    if (!readyRef.current) {
      readyRef.current = true;
      rafId = requestAnimationFrame(() => {
        if (list.isConnected) list.dataset.indicatorReady = "true";
      });
    }
    if (typeof ResizeObserver === "undefined") {
      return (): void => cancelAnimationFrame(rafId);
    }
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        if (dialog.isConnected) syncModePillIndicator(dialog, mode);
      });
    });
    ro.observe(list);
    return (): void => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [dialogRef, mode, active]);
}

function resolvePinOriginVars(opts: {
  readonly target: PopoverTarget;
  readonly locked: LockedDesktopLayout | null;
  readonly currentRoute: string;
  readonly artifactId: string;
}): Record<string, string> {
  const { target, locked, currentRoute, artifactId } = opts;
  if (!locked || locked.style.position !== "absolute") return {};
  const originY = locked.side === "above" ? "100%" : "0px";
  const popLeft = Number.parseFloat(String(locked.style.left ?? ""));
  const popW = Number.parseFloat(String(locked.style.width ?? ""));
  const rects = resolveTargetLineRects(target, currentRoute, artifactId);
  const firstRect = rects[0];
  if (!firstRect || !Number.isFinite(popLeft) || !Number.isFinite(popW)) {
    return { "--pop-origin-x": "50%", "--pop-origin-y": originY };
  }
  const anchorDocX =
    target.kind === "new"
      ? firstRect.left + firstRect.width / 2 + window.scrollX
      : firstRect.left + firstRect.width + window.scrollX;
  const clamped = Math.max(
    16,
    Math.min(Math.max(16, popW - 16), anchorDocX - popLeft),
  );
  return {
    "--pop-origin-x": `${Math.round(clamped)}px`,
    "--pop-origin-y": originY,
  };
}

const TIGHT_SHEET_MAX_HEIGHT_PX = 260;

function resolveSheetClear(
  dockSlot: DockSlot,
  dockFolded: boolean,
): { readonly topClear: number; readonly bottomClear: number } {
  const side = edgeOfSlot(dockSlot);
  const tight = readVisualViewport().height <= TIGHT_SHEET_MAX_HEIGHT_PX;
  const statusTop = tight ? 0 : Math.max(0, readTopConsoleClearance() - 12);
  if (side === "top") {
    return { topClear: tight ? 48 : Math.max(58, statusTop), bottomClear: 0 };
  }
  if (side !== "bottom") return { topClear: statusTop, bottomClear: 0 };
  const normalBottom = dockFolded ? 56 : 64;
  return { topClear: statusTop, bottomClear: tight ? 48 : normalBottom };
}

interface PopoverPlacementInput {
  readonly target: PopoverTarget;
  readonly idKey: string;
  readonly mode?: "note" | "ask";
  readonly canSwitchMode?: boolean;
  readonly hasThread: boolean;
  readonly resolved: boolean;
  readonly wide: boolean;
  readonly hasRunError: boolean;
  readonly hasErrorBanner: boolean;
  readonly hasOfflineNotice: boolean;
  readonly draftKey: string;
  readonly messageCount: number;
  readonly hasStatus: boolean;
  readonly dockSlot: DockSlot;
  readonly dockFolded: boolean;
  readonly dockSafe: SafeInsets;
  readonly currentRoute: string;
  readonly artifactId: string;
}

/** Drag, resize, locked desktop placement, and discrete box morphs for Popover. */
export function usePopoverPlacement(input: PopoverPlacementInput): {
  readonly dialogRef: RefObject<HTMLDialogElement | null>;
  readonly interaction: SurfaceInteraction;
  readonly style: CSSProperties;
  readonly side?: "above" | "below";
  readonly topClear: number;
  readonly bottomClear: number;
} {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const { topClear, bottomClear } = resolveSheetClear(
    input.dockSlot,
    input.dockFolded,
  );
  const interaction = useSurfaceInteraction({
    key: input.hasThread ? "thread" : "popover",
    surfaceRef: dialogRef,
    resetKey: input.idKey,
  });
  const layoutInput = {
    target: input.target,
    idKey: input.idKey,
    wide: input.wide,
    dockSlot: input.dockSlot,
    dockFolded: input.dockFolded,
    dockSafe: input.dockSafe,
    currentRoute: input.currentRoute,
    artifactId: input.artifactId,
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
  usePopoverMorph({
    dialogRef,
    idKey: input.idKey,
    targetKind: input.target.kind,
    resolved: input.resolved,
    wide: input.wide,
    hasRunError: input.hasRunError,
    hasErrorBanner: input.hasErrorBanner,
    hasOfflineNotice: input.hasOfflineNotice,
    draftKey: input.draftKey,
    messageCount: input.messageCount,
    hasStatus: input.hasStatus,
    interaction,
  });
  useModePillIndicator(
    dialogRef,
    input.mode ?? "note",
    Boolean(input.canSwitchMode),
  );
  const originVars = resolvePinOriginVars({
    target: input.target,
    locked: nextLocked,
    currentRoute: input.currentRoute,
    artifactId: input.artifactId,
  });
  const style: CSSProperties = { ...rawStyle, ...originVars };
  return {
    dialogRef,
    interaction,
    style,
    side: nextLocked?.side,
    topClear,
    bottomClear,
  };
}
