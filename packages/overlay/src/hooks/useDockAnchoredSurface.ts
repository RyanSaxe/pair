/** Placement and interaction for panels that open beside the dock. */
import type { RefObject } from "react";
import { computeDesktopDockPanelStyle } from "../dock/dockAnchor.ts";
import { edgeOfSlot, type DockSlot } from "../dock/dockGeometry.ts";
import { readSafeInsets } from "../viewport.ts";
import {
  useSurfaceInteraction,
  type SurfaceKey,
} from "./surfaceInteraction.ts";

export function useDockAnchoredSurface(opts: {
  readonly surfaceKey: SurfaceKey;
  readonly dialogRef: RefObject<HTMLElement | null>;
  readonly dockSlot: DockSlot;
  readonly dockFolded: boolean;
  readonly defaultWidth: number;
  readonly maxHeightCap?: number;
  readonly openBottomClearPx?: number;
  readonly clampTag: string;
  readonly onClose: () => void;
}) {
  const safe = readSafeInsets();
  let bottomClear = 0;
  if (edgeOfSlot(opts.dockSlot) === "bottom") {
    bottomClear = opts.dockFolded ? 56 : (opts.openBottomClearPx ?? 68);
  }
  const interaction = useSurfaceInteraction({
    key: opts.surfaceKey,
    surfaceRef: opts.dialogRef,
    clampTag: opts.clampTag,
    bottomPad: bottomClear + safe.bottom + 12,
    onCollapse: opts.onClose,
  });
  const { translate, ...floatingStyle } = computeDesktopDockPanelStyle({
    dockSlot: opts.dockSlot,
    dockFolded: opts.dockFolded,
    defaultWidth: opts.defaultWidth,
    maxHeightCap: opts.maxHeightCap,
    size: interaction.size,
  });
  return {
    interaction,
    floatingStyle,
    floatingBaseTranslate:
      typeof translate === "string" ? translate : undefined,
    bottomClear,
  };
}
