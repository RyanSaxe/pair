/**
 * Single-owner Dock state machine (`reduceDockState`) and `useSyncExternalStore`
 * store (`createDockStore`). Owns folded/tucked state, fold transition timers,
 * drag session, overflow menu open state, peek/hover state, popup overlap,
 * frame-seam snapshot/hysteresis, and settled expanded size tracking with
 * ZERO render-time `setState`.
 */
import { useSyncExternalStore } from "react";
import {
  clearDesktopDockOverride,
  readActiveDockSlot,
  readOverlayPrefs,
  setAttachToFrame,
  setBarPlacementSlot,
  subscribeOverlayPrefs,
  toggleDockSlotEdge,
  type LayoutBucket,
} from "../state/overlayPrefs.ts";
import { readStorageJson, writeStorageJson } from "../state/storage.ts";
import { readVisualViewport, subscribeVisualViewport } from "../viewport.ts";
import {
  frameSeamEdgeToSlot,
  nextSettledExpandedSizes,
  resolveEffectiveDockSlot,
  type DockCoord,
  type DockOrientation,
  type DockSize,
  type DockSlot,
  type FrameSeamEdge,
  type FrameSeamSnapshot,
  type SettledExpandedSizes,
} from "./dockGeometry.ts";

export interface DockDragSession {
  readonly active: boolean;
  readonly offset: DockCoord | null;
  readonly previewSlot: DockSlot | null;
  readonly previewSeamEdge: FrameSeamEdge | null;
}

export interface DockState {
  readonly folded: boolean;
  readonly animatingFold: boolean;
  readonly suppressTips: boolean;
  readonly foldSeq: number;
  readonly still: boolean;
  readonly drag: DockDragSession;
  readonly overflowOpen: boolean;
  readonly peeking: boolean;
  readonly popupOverlap: boolean;
  readonly seamSnapshot: FrameSeamSnapshot | null;
  readonly attachedSeamEdge: FrameSeamEdge | null;
  readonly measuredSize: DockSize | null;
  readonly settledSizes: SettledExpandedSizes;
}

export type DockAction =
  | { readonly type: "toggle_folded" }
  | { readonly type: "set_folded"; readonly folded: boolean }
  | {
      readonly type: "finish_fold_anim";
      readonly orientation: DockOrientation;
      readonly compact: boolean;
    }
  | { readonly type: "clear_tip_suppress" }
  | { readonly type: "mount_settled" }
  | {
      readonly type: "drag_move";
      readonly offset: DockCoord;
      readonly previewSlot: DockSlot | null;
      readonly previewSeamEdge: FrameSeamEdge | null;
    }
  | { readonly type: "drag_end" }
  | { readonly type: "toggle_overflow" }
  | { readonly type: "close_overflow" }
  | { readonly type: "set_peeking"; readonly peeking: boolean }
  | { readonly type: "set_popup_overlap"; readonly overlap: boolean }
  | {
      readonly type: "seam_snapshot";
      readonly snapshot: FrameSeamSnapshot | null;
      readonly attachedEdge: FrameSeamEdge | null;
    }
  | {
      readonly type: "dock_measured";
      readonly size: DockSize;
      readonly orientation: DockOrientation;
      readonly compact: boolean;
    };

export interface DockStore {
  readonly getState: () => DockState;
  readonly dispatch: (action: DockAction) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

const IDLE_DRAG: DockDragSession = {
  active: false,
  offset: null,
  previewSlot: null,
  previewSeamEdge: null,
};

const SNAPSHOT_KEYS = [
  "left",
  "right",
  "top",
  "bottom",
  "width",
  "height",
  "rightSpace",
  "bottomSpace",
  "surfaceBg",
  "surfaceBorder",
] as const;

export function sameFrameSeamSnapshot(
  a: FrameSeamSnapshot | null,
  b: FrameSeamSnapshot | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return SNAPSHOT_KEYS.every((key) => a[key] === b[key]);
}

export function createInitialDockState(
  opts: {
    readonly folded?: boolean;
    readonly compact?: boolean;
  } = {},
): DockState {
  return {
    folded: opts.folded === true,
    animatingFold: false,
    suppressTips: false,
    foldSeq: 0,
    still: true,
    drag: IDLE_DRAG,
    overflowOpen: false,
    peeking: false,
    popupOverlap: false,
    seamSnapshot: null,
    attachedSeamEdge: null,
    measuredSize: null,
    settledSizes: { compact: opts.compact === true, bar: null, railH: null },
  };
}

function reduceFolded(state: DockState, folded: boolean): DockState {
  if (state.folded === folded) return state;
  return {
    ...state,
    folded,
    animatingFold: true,
    suppressTips: true,
    overflowOpen: false,
    foldSeq: state.foldSeq + 1,
  };
}

function reduceMeasured(
  state: DockState,
  action: Extract<DockAction, { readonly type: "dock_measured" }>,
): DockState {
  const nextSettled = nextSettledExpandedSizes(
    state.settledSizes,
    {
      orientation: action.orientation,
      folded: state.folded,
      animatingFold: state.animatingFold,
      compact: action.compact,
    },
    action.size,
  );
  const sameSize =
    state.measuredSize?.w === action.size.w &&
    state.measuredSize.h === action.size.h;
  if (sameSize && nextSettled === null) return state;
  return {
    ...state,
    measuredSize: action.size,
    settledSizes: nextSettled ?? state.settledSizes,
  };
}

function finishFoldAnim(
  state: DockState,
  action: Extract<DockAction, { readonly type: "finish_fold_anim" }>,
): DockState {
  if (!state.animatingFold) return state;
  const nextSettled = state.measuredSize
    ? nextSettledExpandedSizes(
        state.settledSizes,
        {
          orientation: action.orientation,
          folded: state.folded,
          animatingFold: false,
          compact: action.compact,
        },
        state.measuredSize,
      )
    : null;
  return {
    ...state,
    animatingFold: false,
    settledSizes: nextSettled ?? state.settledSizes,
  };
}

function reduceMotionAction(
  state: DockState,
  action: DockAction,
): DockState | null {
  if (action.type === "toggle_folded") {
    return reduceFolded(state, !state.folded);
  }
  if (action.type === "set_folded") return reduceFolded(state, action.folded);
  if (action.type === "finish_fold_anim") return finishFoldAnim(state, action);
  if (action.type === "clear_tip_suppress") {
    return state.suppressTips ? { ...state, suppressTips: false } : state;
  }
  if (action.type === "mount_settled") {
    return state.still ? { ...state, still: false } : state;
  }
  return null;
}

function reduceSessionAction(
  state: DockState,
  action: DockAction,
): DockState | null {
  if (action.type === "drag_move") {
    return {
      ...state,
      overflowOpen: false,
      drag: {
        active: true,
        offset: action.offset,
        previewSlot: action.previewSlot,
        previewSeamEdge: action.previewSeamEdge,
      },
    };
  }
  if (action.type === "drag_end") {
    return state.drag === IDLE_DRAG ? state : { ...state, drag: IDLE_DRAG };
  }
  if (action.type === "seam_snapshot") {
    if (
      sameFrameSeamSnapshot(state.seamSnapshot, action.snapshot) &&
      state.attachedSeamEdge === action.attachedEdge
    ) {
      return state;
    }
    return {
      ...state,
      seamSnapshot: action.snapshot,
      attachedSeamEdge: action.attachedEdge,
      overflowOpen:
        state.attachedSeamEdge === action.attachedEdge
          ? state.overflowOpen
          : false,
    };
  }
  if (action.type === "dock_measured") return reduceMeasured(state, action);
  return null;
}

function reduceOverflowAction(
  state: DockState,
  action: DockAction,
): DockState | null {
  if (action.type === "toggle_overflow") {
    const nextOpen = !state.folded && !state.drag.active && !state.overflowOpen;
    return state.overflowOpen === nextOpen
      ? state
      : { ...state, overflowOpen: nextOpen };
  }
  if (action.type === "close_overflow") {
    return state.overflowOpen ? { ...state, overflowOpen: false } : state;
  }
  return null;
}

function reduceUiAction(state: DockState, action: DockAction): DockState {
  if (action.type === "set_peeking") {
    return state.peeking === action.peeking
      ? state
      : { ...state, peeking: action.peeking };
  }
  if (action.type === "set_popup_overlap") {
    return state.popupOverlap === action.overlap
      ? state
      : { ...state, popupOverlap: action.overlap };
  }
  return state;
}

export function reduceDockState(
  state: DockState,
  action: DockAction,
): DockState {
  return (
    reduceMotionAction(state, action) ??
    reduceSessionAction(state, action) ??
    reduceOverflowAction(state, action) ??
    reduceUiAction(state, action)
  );
}

function readStoredFolded(artifactId: string): boolean {
  const parsed = readStorageJson("local", `pair-mcp:dock:${artifactId}`);
  return typeof parsed === "object" && parsed !== null
    ? Reflect.get(parsed, "folded") === true
    : false;
}

export function createDockStore(artifactId: string): DockStore {
  let state = createInitialDockState({ folded: readStoredFolded(artifactId) });
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    dispatch(action: DockAction): void {
      const next = reduceDockState(state, action);
      if (next === state) return;
      if (next.folded !== state.folded) {
        writeStorageJson("local", `pair-mcp:dock:${artifactId}`, {
          folded: next.folded,
        });
      }
      state = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
  };
}

export const useDockStore = (store: DockStore): DockState =>
  useSyncExternalStore(store.subscribe, store.getState, store.getState);

export const useOverlayPrefsLive = () =>
  useSyncExternalStore(
    subscribeOverlayPrefs,
    readOverlayPrefs,
    readOverlayPrefs,
  );

const computeActiveDockSlot = (): DockSlot => {
  const vp = readVisualViewport();
  return resolveEffectiveDockSlot(
    readActiveDockSlot(vp.width, vp.height),
    vp.width,
    vp.height,
  );
};

const subscribeActiveDockSlot = (listener: () => void): (() => void) => {
  const unsubPrefs = subscribeOverlayPrefs(listener);
  const unsubVp = subscribeVisualViewport(listener);
  return (): void => {
    unsubPrefs();
    unsubVp();
  };
};

export const useActiveDockSlot = (): DockSlot =>
  useSyncExternalStore(
    subscribeActiveDockSlot,
    computeActiveDockSlot,
    computeActiveDockSlot,
  );

export function commitFrameSeamEdge(edge: FrameSeamEdge): void {
  setAttachToFrame(true);
  if (edge === "right") {
    clearDesktopDockOverride();
    return;
  }
  setBarPlacementSlot({
    bucket: "desktop",
    target: "dock",
    slot: frameSeamEdgeToSlot(edge),
  });
}

export function toggleDockPlacementWithSeam(opts: {
  readonly bucket: LayoutBucket;
  readonly seamAttached: boolean;
  readonly seamAvailableEdges: readonly FrameSeamEdge[];
  readonly attachToFrame: boolean;
  readonly orientation: DockOrientation;
  readonly viewport: DockSize;
}): void {
  if (opts.seamAttached) {
    setBarPlacementSlot({ bucket: "desktop", target: "dock", slot: "bc" });
    return;
  }
  if (
    opts.bucket === "desktop" &&
    opts.attachToFrame &&
    opts.orientation === "horizontal" &&
    opts.seamAvailableEdges.includes("right")
  ) {
    clearDesktopDockOverride();
    return;
  }
  toggleDockSlotEdge(opts.viewport.w, opts.viewport.h);
}
