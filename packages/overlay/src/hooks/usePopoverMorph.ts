import { useRef, useState, type CSSProperties, type RefObject } from "react";
import type { PopoverTarget } from "../store/anchorReveal.ts";
import {
  edgeOfSlot,
  type DockSlot,
  type SafeInsets,
} from "../dock/dockGeometry.ts";
import {
  readTopConsoleClearance,
  resolveLockedPopoverLayout,
  type LockedDesktopLayout,
} from "../popoverLayout.ts";
import {
  useSurfaceInteraction,
  type SurfaceInteraction,
} from "./surfaceInteraction.ts";
import { useBoxMorph } from "./surfaceMotion.ts";

export interface UsePopoverMorphOptions {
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
  return `${opts.targetKind}:${flag(opts.resolved)}:${flag(opts.wide)}:${flag(opts.hasRunError)}`;
}

function buildLiveRectKey(opts: UsePopoverMorphOptions): string {
  const { size } = opts.interaction;
  return [
    opts.draftKey,
    opts.messageCount,
    flag(opts.hasStatus),
    flag(opts.hasErrorBanner),
    flag(opts.hasOfflineNotice),
    size?.width ?? "",
    size?.height ?? "",
  ].join(":");
}

/**
 * Owns discrete width+height box morphs for the Popover dialog (new->thread,
 * resolve/reopen, run error, and wide frame reveal), while keeping typing,
 * Fold banners, dragging, and manual resizing excluded from `morphKey`.
 */
export function usePopoverMorph(opts: UsePopoverMorphOptions): void {
  const { interaction } = opts;
  useBoxMorph(opts.dialogRef, {
    morphKey: buildMorphKey(opts),
    resetKey: opts.idKey,
    liveRectKey: buildLiveRectKey(opts),
    disabled: Boolean(interaction.resizing || interaction.draggingAttr),
    requireOpenPhase: true,
  });
}

function resolveSheetClear(
  dockSlot: DockSlot,
  dockFolded: boolean,
): { readonly topClear: number; readonly bottomClear: number } {
  const side = edgeOfSlot(dockSlot);
  const statusTop = Math.max(0, readTopConsoleClearance() - 12);
  if (side === "top") {
    return { topClear: Math.max(58, statusTop), bottomClear: 0 };
  }
  if (side !== "bottom") return { topClear: statusTop, bottomClear: 0 };
  return { topClear: statusTop, bottomClear: dockFolded ? 56 : 64 };
}

export interface PopoverPlacementInput {
  readonly target: PopoverTarget;
  readonly idKey: string;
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
  const { style, nextLocked } = resolveLockedPopoverLayout(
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
  return { dialogRef, interaction, style, topClear, bottomClear };
}
