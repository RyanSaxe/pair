/**
 * Perimeter edge-slot model for Pair Bezel: keeps the flush dock snapped
 * cleanly to all 12 perimeter viewport edge slots (top, right, left, bottom),
 * with automatic vertical/horizontal orientation and nearest-slot drag targeting.
 */
import type {
  OverlayCompactSlot,
  OverlayDockSlot,
  OverlayStatusSlot,
} from "@ryansaxe/pair-protocol/overlay-types";
import type {
  DockCoord,
  DockOrientation,
  DockPlace,
  SafeInsets,
} from "../hooks/useDockPosition.ts";
import {
  dockEdgeMargin,
  isCoarseOrNarrowHorizontalOnly,
  ZERO_INSETS,
} from "../hooks/useDockPosition.ts";

export type DockSlot = OverlayDockSlot;
export type StatusSlot = OverlayStatusSlot;
export type CompactSlot = OverlayCompactSlot;

export type DockEdgeFlush = "top" | "right" | "left" | "bottom" | "none";

export interface DockSlotMeta {
  readonly id: DockSlot;
  readonly edge: "top" | "right" | "left" | "bottom";
  readonly label: string;
  readonly shortLabel: string;
  readonly orientation: DockOrientation;
}

export const DOCK_SLOTS: readonly DockSlot[] = [
  "tl",
  "tc",
  "tr",
  "lt",
  "lm",
  "lb",
  "rt",
  "rm",
  "rb",
  "bl",
  "bc",
  "br",
];

export const STATUS_SLOTS: readonly StatusSlot[] = [
  "tl",
  "tc",
  "tr",
  "bl",
  "bc",
  "br",
];

export const DOCK_SLOT_META: Readonly<Record<DockSlot, DockSlotMeta>> = {
  tl: {
    id: "tl",
    edge: "top",
    label: "Top · Left",
    shortLabel: "Top left",
    orientation: "horizontal",
  },
  tc: {
    id: "tc",
    edge: "top",
    label: "Top · Center",
    shortLabel: "Top center",
    orientation: "horizontal",
  },
  tr: {
    id: "tr",
    edge: "top",
    label: "Top · Right",
    shortLabel: "Top right",
    orientation: "horizontal",
  },
  lt: {
    id: "lt",
    edge: "left",
    label: "Left · Top",
    shortLabel: "Left top",
    orientation: "vertical",
  },
  lm: {
    id: "lm",
    edge: "left",
    label: "Left · Middle",
    shortLabel: "Left middle",
    orientation: "vertical",
  },
  lb: {
    id: "lb",
    edge: "left",
    label: "Left · Bottom",
    shortLabel: "Left bottom",
    orientation: "vertical",
  },
  rt: {
    id: "rt",
    edge: "right",
    label: "Right · Top",
    shortLabel: "Right top",
    orientation: "vertical",
  },
  rm: {
    id: "rm",
    edge: "right",
    label: "Right · Middle",
    shortLabel: "Right middle",
    orientation: "vertical",
  },
  rb: {
    id: "rb",
    edge: "right",
    label: "Right · Bottom",
    shortLabel: "Right bottom",
    orientation: "vertical",
  },
  bl: {
    id: "bl",
    edge: "bottom",
    label: "Bottom · Left",
    shortLabel: "Bottom left",
    orientation: "horizontal",
  },
  bc: {
    id: "bc",
    edge: "bottom",
    label: "Bottom · Center",
    shortLabel: "Bottom center",
    orientation: "horizontal",
  },
  br: {
    id: "br",
    edge: "bottom",
    label: "Bottom · Right",
    shortLabel: "Bottom right",
    orientation: "horizontal",
  },
};

const TOP_SLOT_CLEARANCE_PX = 56;
const BOTTOM_SLOT_RAIL_PAD_PX = 20;

export function isDockSlot(raw: unknown): raw is DockSlot {
  return typeof raw === "string" && raw in DOCK_SLOT_META;
}

export function isStatusSlot(raw: unknown): raw is StatusSlot {
  return (
    raw === "tl" ||
    raw === "tc" ||
    raw === "tr" ||
    raw === "bl" ||
    raw === "bc" ||
    raw === "br"
  );
}

export function isCompactSlot(raw: unknown): raw is CompactSlot {
  return raw === "tc" || raw === "bc";
}

export function slotToOrientation(slot: DockSlot): DockOrientation {
  return DOCK_SLOT_META[slot].orientation;
}

export function slotToEdgeFlush(slot: DockSlot): DockEdgeFlush {
  return DOCK_SLOT_META[slot].edge;
}

export function slotToDockPlace(slot: DockSlot): DockPlace {
  if (
    slot === "tl" ||
    slot === "tc" ||
    slot === "tr" ||
    slot === "bl" ||
    slot === "bc" ||
    slot === "br"
  ) {
    return slot;
  }
  return DOCK_SLOT_META[slot].edge === "left" ? "ml" : "mr";
}

export function placeToDefaultSlot(place: DockPlace): DockSlot {
  if (place === "ml") return "lm";
  if (place === "mr") return "rm";
  if (place === "tl" || place === "tc" || place === "tr") return place;
  if (place === "bl" || place === "br") return place;
  return "bc";
}

export function defaultDockSlot(
  viewportWidth?: number,
  viewportHeight?: number,
): DockSlot {
  return isCoarseOrNarrowHorizontalOnly(viewportWidth, viewportHeight)
    ? "bc"
    : "bc";
}

export function resolveEffectiveDockSlot(
  slot: DockSlot,
  viewportWidth?: number,
  viewportHeight?: number,
): DockSlot {
  if (!isCoarseOrNarrowHorizontalOnly(viewportWidth, viewportHeight)) {
    return slot;
  }
  const edge = DOCK_SLOT_META[slot].edge;
  return edge === "top" ? "tc" : "bc";
}

function resolveBottomFlushOffset(safe: SafeInsets): number {
  return Math.max(0, safe.domBottom ?? 0);
}

function computeHorizontalSlotCoord(input: {
  readonly slot: DockSlot;
  readonly edge: "top" | "bottom";
  readonly size: { readonly w: number; readonly h: number };
  readonly viewport: { readonly w: number; readonly h: number };
  readonly safe: SafeInsets;
}): DockCoord {
  const { slot, edge, size, viewport, safe } = input;
  const fullBleed = size.w >= viewport.w - safe.left - safe.right - 2;
  const margin = fullBleed ? 0 : dockEdgeMargin(viewport.w);
  const minX = margin + safe.left;
  const maxX = Math.max(minX, viewport.w - size.w - margin - safe.right);
  let x = fullBleed ? safe.left : Math.round((viewport.w - size.w) / 2);
  if (!fullBleed && (slot === "bl" || slot === "tl")) x = minX;
  if (!fullBleed && (slot === "br" || slot === "tr")) x = maxX;
  const y =
    edge === "top"
      ? Math.max(0, safe.top)
      : Math.max(
          margin + safe.top,
          viewport.h - size.h - resolveBottomFlushOffset(safe),
        );
  return {
    x: Math.round(Math.max(minX, Math.min(maxX, x))),
    y: Math.round(y),
  };
}

export function computeSlotCoord(input: {
  readonly slot: DockSlot;
  readonly size: { readonly w: number; readonly h: number };
  readonly viewport: { readonly w: number; readonly h: number };
  readonly safe?: SafeInsets;
}): DockCoord {
  const safe = input.safe ?? ZERO_INSETS;
  const { w: vw, h: vh } = input.viewport;
  const { w, h } = input.size;
  const edge = dockEdgeMargin(vw);
  const bottomFlush = resolveBottomFlushOffset(safe);
  const meta = DOCK_SLOT_META[input.slot];

  if (meta.edge === "bottom" || meta.edge === "top") {
    return computeHorizontalSlotCoord({
      slot: input.slot,
      edge: meta.edge,
      size: input.size,
      viewport: input.viewport,
      safe,
    });
  }

  const x = meta.edge === "right" ? vw - w - safe.right : safe.left;
  const minY = Math.max(edge + safe.top, safe.top + 14);
  const maxY = Math.max(minY, vh - h - Math.max(edge, bottomFlush + 12));
  let y = Math.round((vh - h) / 2);
  if (input.slot === "rt" || input.slot === "lt") {
    y = safe.top + TOP_SLOT_CLEARANCE_PX;
  } else if (input.slot === "rb" || input.slot === "lb") {
    y = vh - h - Math.max(BOTTOM_SLOT_RAIL_PAD_PX, bottomFlush + 16);
  }
  return {
    x: Math.round(Math.max(0, x)),
    y: Math.round(Math.max(minY, Math.min(maxY, y))),
  };
}

const SLOT_ANCHOR_FACTORS: Readonly<
  Record<DockSlot, { readonly fx: number; readonly fy: number }>
> = {
  tl: { fx: 0.2, fy: 0 },
  tc: { fx: 0.5, fy: 0 },
  tr: { fx: 0.8, fy: 0 },
  lt: { fx: 0, fy: 0.2 },
  lm: { fx: 0, fy: 0.5 },
  lb: { fx: 0, fy: 0.8 },
  rt: { fx: 1, fy: 0.2 },
  rm: { fx: 1, fy: 0.5 },
  rb: { fx: 1, fy: 0.8 },
  bl: { fx: 0.2, fy: 1 },
  bc: { fx: 0.5, fy: 1 },
  br: { fx: 0.8, fy: 1 },
};

function slotAnchorPoint(
  slot: DockSlot,
  vw: number,
  vh: number,
): { readonly x: number; readonly y: number } {
  const { fx, fy } = SLOT_ANCHOR_FACTORS[slot];
  return { x: vw * fx, y: vh * fy };
}

export function resolveNearestDockSlot(input: {
  readonly pointerX: number;
  readonly pointerY: number;
  readonly viewport: { readonly w: number; readonly h: number };
  readonly allowVertical: boolean;
}): DockSlot {
  const { pointerX, pointerY, viewport, allowVertical } = input;
  if (!allowVertical) {
    return pointerY < viewport.h * 0.45 ? "tc" : "bc";
  }

  let best: DockSlot = "rm";
  let bestDist = Number.POSITIVE_INFINITY;
  for (const slot of DOCK_SLOTS) {
    const pt = slotAnchorPoint(slot, viewport.w, viewport.h);
    const dx = pointerX - pt.x;
    const dy = pointerY - pt.y;
    const dist = Math.hypot(dx, dy);
    if (dist < bestDist) {
      bestDist = dist;
      best = slot;
    }
  }
  return best;
}
