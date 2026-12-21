/**
 * Perimeter edge-slot model for Pair Bezel: keeps the flush dock snapped
 * cleanly to left, right, or bottom viewport edges (avoiding Top Center where
 * the Top-Edge Console lives), with automatic vertical/horizontal orientation,
 * nearest-slot drag targeting, and synchronized global/per-artifact storage.
 */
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

export type DockSlot =
  | "rt"
  | "rm"
  | "rb"
  | "lt"
  | "lm"
  | "lb"
  | "bl"
  | "bc"
  | "br";

export type DockEdgeFlush = "right" | "left" | "bottom" | "none";

export interface DockSlotMeta {
  readonly id: DockSlot;
  readonly edge: "right" | "left" | "bottom";
  readonly label: string;
  readonly shortLabel: string;
  readonly orientation: DockOrientation;
}

export const DOCK_SLOTS: readonly DockSlot[] = [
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

export const DOCK_SLOT_META: Readonly<Record<DockSlot, DockSlotMeta>> = {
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

const GLOBAL_DOCK_SLOT_KEY = "pair-mcp:dock:slot";
const DOCK_SLOT_EVENT = "pair-overlay:dock-slot-changed";
const TOP_SLOT_CLEARANCE_PX = 56;
const BOTTOM_SLOT_RAIL_PAD_PX = 20;

export function isDockSlot(raw: unknown): raw is DockSlot {
  return typeof raw === "string" && raw in DOCK_SLOT_META;
}

export function slotToOrientation(slot: DockSlot): DockOrientation {
  return DOCK_SLOT_META[slot].orientation;
}

export function slotToEdgeFlush(slot: DockSlot): DockEdgeFlush {
  return DOCK_SLOT_META[slot].edge;
}

export function slotToDockPlace(slot: DockSlot): DockPlace {
  if (slot === "bl" || slot === "bc" || slot === "br") return slot;
  return DOCK_SLOT_META[slot].edge === "left" ? "ml" : "mr";
}

export function placeToDefaultSlot(place: DockPlace): DockSlot {
  if (place === "ml" || place === "tl") return "lm";
  if (place === "mr" || place === "tr") return "rm";
  if (place === "bl") return "bl";
  if (place === "br") return "br";
  return "bc";
}

export function defaultDockSlot(
  viewportWidth?: number,
  viewportHeight?: number,
): DockSlot {
  return isCoarseOrNarrowHorizontalOnly(viewportWidth, viewportHeight)
    ? "bc"
    : "rm";
}

export function resolveEffectiveDockSlot(
  slot: DockSlot,
  viewportWidth?: number,
  viewportHeight?: number,
): DockSlot {
  if (!isCoarseOrNarrowHorizontalOnly(viewportWidth, viewportHeight)) {
    return slot;
  }
  const vw =
    viewportWidth ?? (typeof window === "undefined" ? 1280 : window.innerWidth);
  if (vw <= 640) return "bc";
  return DOCK_SLOT_META[slot].edge === "bottom" ? slot : "bc";
}

function resolveBottomFlushOffset(safe: SafeInsets): number {
  return Math.max(0, safe.domBottom ?? 0);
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

  if (meta.edge === "bottom") {
    const minX = edge + safe.left;
    const maxX = Math.max(minX, vw - w - edge - safe.right);
    let x = Math.round((vw - w) / 2);
    if (input.slot === "bl") x = minX;
    if (input.slot === "br") x = maxX;
    const y = Math.max(edge + safe.top, vh - h - bottomFlush);
    return {
      x: Math.round(Math.max(minX, Math.min(maxX, x))),
      y: Math.round(y),
    };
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
    if (viewport.w <= 640) return "bc";
    if (pointerX < viewport.w * 0.33) return "bl";
    if (pointerX > viewport.w * 0.67) return "br";
    return "bc";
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

export function readDockSlot(): DockSlot {
  try {
    const raw = window.localStorage.getItem(GLOBAL_DOCK_SLOT_KEY);
    if (isDockSlot(raw)) return raw;
  } catch {
    // Ignore restricted storage frames
  }
  return defaultDockSlot();
}

export function writeDockSlot(slot: DockSlot): void {
  try {
    window.localStorage.setItem(GLOBAL_DOCK_SLOT_KEY, slot);
  } catch {
    // Ignore restricted storage frames
  }
}

export function setDockSlot(next: DockSlot): void {
  writeDockSlot(next);
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent(DOCK_SLOT_EVENT, { detail: { slot: next } }),
    );
  }
}

export function toggleDockSlotEdge(): DockSlot {
  const cur = readDockSlot();
  const next: DockSlot = DOCK_SLOT_META[cur].edge === "bottom" ? "rm" : "bc";
  setDockSlot(next);
  return next;
}

export function subscribeDockSlot(
  onChange: (next: DockSlot) => void,
): () => void {
  if (typeof window === "undefined") return () => undefined;
  const handler = (event: Event): void => {
    const detail: unknown = event instanceof CustomEvent ? event.detail : null;
    const raw: unknown =
      typeof detail === "object" && detail !== null
        ? Reflect.get(detail, "slot")
        : undefined;
    if (isDockSlot(raw)) onChange(raw);
  };
  window.addEventListener(DOCK_SLOT_EVENT, handler);
  return (): void => {
    window.removeEventListener(DOCK_SLOT_EVENT, handler);
  };
}
