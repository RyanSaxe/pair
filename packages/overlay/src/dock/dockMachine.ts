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
import {
  createReducerStore,
  useReducerStore,
  type ActionHandlers,
  type ActionOf,
  type ReducerStore,
  readStorageJson,
  writeStorageJson,
} from "../state/storeUtils.ts";
import { readVisualViewport, subscribeVisualViewport } from "../viewport.ts";
import {
  nextSettledExpandedSizes,
  sameSize,
  type SettledExpandedSizes,
} from "./dockGeometry.ts";
import {
  resolveEffectiveDockSlot,
  type DockCoord,
  type DockOrientation,
  type DockSize,
  type DockSlot,
  frameSeamEdgeToSlot,
  type FrameSeamEdge,
  type FrameSeamSnapshot,
} from "./dockSlots.ts";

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

interface DockMode {
  readonly orientation: DockOrientation;
  readonly compact: boolean;
}

interface DockActions {
  readonly toggle_folded: object;
  readonly finish_fold_anim: DockMode & { readonly foldSeq: number };
  readonly clear_tip_suppress: object;
  readonly mount_settled: object;
  readonly drag_move: Omit<DockDragSession, "active">;
  readonly drag_end: object;
  readonly toggle_overflow: object;
  readonly close_overflow: object;
  readonly set_peeking: { readonly peeking: boolean };
  readonly set_popup_overlap: { readonly overlap: boolean };
  readonly seam_snapshot: {
    readonly snapshot: FrameSeamSnapshot | null;
    readonly attachedEdge: FrameSeamEdge | null;
  };
  readonly dock_measured: DockMode & { readonly size: DockSize };
}

export type DockStore = ReducerStore<DockState, ActionOf<DockActions>>;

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

function sameFrameSeamSnapshot(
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

/** Sets one field, keeping the same state object when nothing changes. */
function setField<K extends keyof DockState>(
  state: DockState,
  key: K,
  value: DockState[K],
): DockState {
  return state[key] === value ? state : { ...state, [key]: value };
}

function settleSizes(
  state: DockState,
  mode: DockMode,
  measured: DockSize,
): SettledExpandedSizes {
  const { folded, animatingFold, settledSizes } = state;
  return nextSettledExpandedSizes(
    settledSizes,
    { ...mode, folded, animatingFold },
    measured,
  );
}

const HANDLERS: ActionHandlers<DockState, DockActions> = {
  toggle_folded: (state) => ({
    ...state,
    folded: !state.folded,
    animatingFold: true,
    suppressTips: true,
    overflowOpen: false,
    foldSeq: state.foldSeq + 1,
  }),
  finish_fold_anim: (state, { foldSeq, orientation, compact }) => {
    if (!state.animatingFold || state.foldSeq !== foldSeq) return state;
    const next = { ...state, animatingFold: false };
    return next.measuredSize
      ? {
          ...next,
          settledSizes: settleSizes(
            next,
            { orientation, compact },
            next.measuredSize,
          ),
        }
      : next;
  },
  clear_tip_suppress: (state) => setField(state, "suppressTips", false),
  mount_settled: (state) => setField(state, "still", false),
  drag_move: (state, { offset, previewSlot, previewSeamEdge }) => ({
    ...state,
    overflowOpen: false,
    drag: { active: true, offset, previewSlot, previewSeamEdge },
  }),
  drag_end: (state) => setField(state, "drag", IDLE_DRAG),
  toggle_overflow: (state) =>
    setField(
      state,
      "overflowOpen",
      !state.folded && !state.drag.active && !state.overflowOpen,
    ),
  close_overflow: (state) => setField(state, "overflowOpen", false),
  set_peeking: (state, { peeking }) => setField(state, "peeking", peeking),
  set_popup_overlap: (state, { overlap }) =>
    setField(state, "popupOverlap", overlap),
  seam_snapshot: (state, { snapshot, attachedEdge }) => {
    const sameEdge = state.attachedSeamEdge === attachedEdge;
    if (sameEdge && sameFrameSeamSnapshot(state.seamSnapshot, snapshot)) {
      return state;
    }
    return {
      ...state,
      seamSnapshot: snapshot,
      attachedSeamEdge: attachedEdge,
      overflowOpen: sameEdge && state.overflowOpen,
    };
  },
  dock_measured: (state, { size, orientation, compact }) => {
    const settledSizes = settleSizes(state, { orientation, compact }, size);
    return sameSize(state.measuredSize, size) &&
      settledSizes === state.settledSizes
      ? state
      : { ...state, measuredSize: size, settledSizes };
  },
};

export const reduceDockState = <K extends keyof DockActions>(
  state: DockState,
  action: ActionOf<DockActions, K>,
): DockState => HANDLERS[action.type](state, action);

function readStoredFolded(artifactId: string): boolean {
  const parsed = readStorageJson("local", `pair-mcp:dock:${artifactId}`);
  return typeof parsed === "object" && parsed !== null
    ? Reflect.get(parsed, "folded") === true
    : false;
}

export const createDockStore = (artifactId: string): DockStore =>
  createReducerStore(
    createInitialDockState({ folded: readStoredFolded(artifactId) }),
    reduceDockState,
    (next, prev) => {
      if (next.folded === prev.folded) return;
      writeStorageJson("local", `pair-mcp:dock:${artifactId}`, {
        folded: next.folded,
      });
    },
  );

export const useDockStore: (store: DockStore) => DockState = useReducerStore;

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
  if (!readOverlayPrefs().desktop.attachToFrame) {
    setAttachToFrame(true);
  }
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
