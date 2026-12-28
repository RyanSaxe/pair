/**
 * Single-owner SurfaceStackMachine for the overlay:
 *  - Ordered layer stack for overlay popups, menus, drawers, and host layers
 *    (`pushSurfaceLayer` / `pushHostLayer`)
 *  - Single Escape key & outside-pointer dismissal dispatcher
 *  - Single document scroll-lock delegation for host layers
 *  - Explicit surface exit-transition & chrome-return choreography state
 */
import { useSyncExternalStore } from "react";
import { createListenerSet } from "./storeUtils.ts";

export type SurfaceSlideEdge = "left" | "right";

interface SurfaceLayerRegistration {
  readonly id: string;
  readonly kind?: "popup" | "host";
  readonly onClose: (viaKeyboard: boolean) => boolean | void;
  readonly lockScroll?: boolean;
  readonly getContainer?: () => HTMLElement | null;
  readonly getTrigger?: () => HTMLElement | null;
}

interface HostLayerOptions {
  readonly id: string;
  readonly onClose: () => void;
  readonly lockScroll?: boolean;
}

interface ActiveLayer {
  readonly token: number;
  readonly id: string;
  readonly kind: "popup" | "host";
  readonly onClose: (viaKeyboard: boolean) => boolean | void;
  readonly getContainer?: () => HTMLElement | null;
  readonly getTrigger?: () => HTMLElement | null;
  readonly releaseScrollLock?: () => void;
}

let rootScrollLockProvider: (() => () => void) | null = null;

/** Registers the low-level document overflow lock provider (wired at mount). */
export function registerRootScrollLockProvider(
  acquire: () => () => void,
): void {
  rootScrollLockProvider = acquire;
}

// ── Single-owner Layer Stack (Escape & outside-pointer) ──

let layerSeq = 0;
let activeLayers: ActiveLayer[] = [];
let pointerAbort: AbortController | null = null;
const stackListeners = createListenerSet();

function handleStackPointerDown(event: PointerEvent): void {
  if (activeLayers.length === 0) return;
  const path = event.composedPath();
  for (let i = activeLayers.length - 1; i >= 0; i -= 1) {
    const layer = activeLayers[i];
    if (!layer?.getContainer) continue;
    const el = layer.getContainer();
    if (!el || path.includes(el)) return;
    const triggerEl = layer.getTrigger?.();
    if (triggerEl && path.includes(triggerEl)) return;
    layer.onClose(false);
    return;
  }
}

function syncPointerListener(): void {
  const needsPointer = activeLayers.some((layer) =>
    Boolean(layer.getContainer),
  );
  if (!needsPointer) {
    pointerAbort?.abort();
    pointerAbort = null;
    return;
  }
  if (pointerAbort || typeof window === "undefined") return;
  pointerAbort = new AbortController();
  window.addEventListener("pointerdown", handleStackPointerDown, {
    capture: true,
    signal: pointerAbort.signal,
  });
}

export function pushSurfaceLayer(reg: SurfaceLayerRegistration): () => void {
  const token = ++layerSeq;
  const releaseScrollLock = reg.lockScroll
    ? rootScrollLockProvider?.()
    : undefined;
  const entry: ActiveLayer = {
    token,
    id: reg.id,
    kind: reg.kind ?? "popup",
    onClose: reg.onClose,
    getContainer: reg.getContainer,
    getTrigger: reg.getTrigger,
    releaseScrollLock,
  };
  activeLayers = [...activeLayers.filter((l) => l.id !== reg.id), entry];
  syncPointerListener();
  stackListeners.emit();
  let removed = false;
  return (): void => {
    if (removed) return;
    removed = true;
    entry.releaseScrollLock?.();
    const before = activeLayers.length;
    activeLayers = activeLayers.filter((l) => l.token !== token);
    if (activeLayers.length !== before) {
      syncPointerListener();
      stackListeners.emit();
    }
  };
}

/** Public host-shell hook: registers a host modal/drawer on the shared layer stack. */
export function pushHostLayer(opts: HostLayerOptions): () => void {
  return pushSurfaceLayer({
    id: `host:${opts.id}`,
    kind: "host",
    onClose: () => {
      opts.onClose();
      return true;
    },
    lockScroll: opts.lockScroll,
  });
}

/** Dispatches Escape to the topmost registered popup or host layer, if any. */
export function dispatchStackEscape(): boolean {
  for (let i = activeLayers.length - 1; i >= 0; i -= 1) {
    const layer = activeLayers[i];
    if (!layer) continue;
    const handled = layer.onClose(true);
    if (handled !== false) return true;
  }
  return false;
}

export function readStackDepth(): number {
  return activeLayers.length;
}

// ── Single-owner Surface Transition & Chrome Return Choreography ──

type SurfaceTransitionKind =
  | "idle"
  | "popover"
  | "sheet"
  | "send"
  | "outline"
  | "compare"
  | "comments"
  | "settings"
  | "host-modal"
  | "stage"
  | "lightbox";

const EXIT_ANIMATED_KINDS = new Set<SurfaceTransitionKind>([
  "sheet",
  "send",
  "outline",
  "compare",
  "comments",
  "settings",
  "host-modal",
  "popover",
  "stage",
  "lightbox",
]);

const CHROME_HIDING_KINDS = new Set<SurfaceTransitionKind>([
  "sheet",
  "compare",
  "settings",
  "host-modal",
  "stage",
  "lightbox",
]);

interface SurfaceTransitionSnapshot {
  readonly currentKind: SurfaceTransitionKind;
  readonly exitingKind: SurfaceTransitionKind | null;
  readonly exitEdge?: SurfaceSlideEdge;
  readonly enterEdge?: SurfaceSlideEdge;
  readonly chromeReturning: boolean;
}

/**
 * Full-bleed horizontal iOS push-slide handoffs apply strictly on narrow
 * full-bleed phone sheets (`isNarrow === true`). On unfolded foldables
 * (`820x840`) and tablets (`1024x768`) where `coarse: true, narrow: false`,
 * centered card surfaces use clean fade/scale handoffs instead.
 */
export function resolveSurfaceHandoff(
  from: SurfaceTransitionKind,
  to: SurfaceTransitionKind,
  isNarrow: boolean,
): {
  readonly exitEdge?: SurfaceSlideEdge;
  readonly enterEdge?: SurfaceSlideEdge;
} {
  if (!isNarrow) return {};
  if (from === "popover" && to === "sheet") {
    return { exitEdge: "right", enterEdge: "left" };
  }
  if (from === "sheet" && to === "popover") {
    return { exitEdge: "left", enterEdge: "right" };
  }
  return {};
}

const hidesChromeKind = (
  kind: SurfaceTransitionKind,
  isSheetMode: boolean,
): boolean =>
  CHROME_HIDING_KINDS.has(kind) || (isSheetMode && kind === "popover");

function finishExitTransition(
  prev: SurfaceTransitionSnapshot,
): SurfaceTransitionSnapshot {
  if (
    prev.exitingKind === null &&
    prev.exitEdge === undefined &&
    prev.enterEdge === undefined
  ) {
    return prev;
  }
  return {
    currentKind: prev.currentKind,
    exitingKind: null,
    chromeReturning: prev.chromeReturning,
  };
}

function transitionSurfaceKind(
  prev: SurfaceTransitionSnapshot,
  next: {
    readonly nextKind: SurfaceTransitionKind;
    readonly isNarrow: boolean;
    readonly isSheetMode: boolean;
  },
): SurfaceTransitionSnapshot {
  const { nextKind, isNarrow, isSheetMode } = next;
  if (prev.currentKind === nextKind) return prev;
  const handoff = resolveSurfaceHandoff(prev.currentKind, nextKind, isNarrow);
  let nextExiting: SurfaceTransitionKind | null =
    prev.exitingKind === nextKind ? null : prev.exitingKind;
  if (EXIT_ANIMATED_KINDS.has(prev.currentKind)) {
    nextExiting = prev.currentKind;
  }
  const chromeReturning =
    hidesChromeKind(prev.currentKind, isSheetMode) &&
    !hidesChromeKind(nextKind, isSheetMode);
  return {
    currentKind: nextKind,
    exitingKind: nextExiting,
    exitEdge: nextExiting === prev.currentKind ? handoff.exitEdge : undefined,
    enterEdge: handoff.enterEdge,
    chromeReturning,
  };
}

export function reduceSurfaceTransition(
  prev: SurfaceTransitionSnapshot,
  action:
    | {
        readonly type: "sync_kind";
        readonly nextKind: SurfaceTransitionKind;
        readonly isNarrow: boolean;
        readonly isSheetMode: boolean;
      }
    | { readonly type: "exit_finished" }
    | { readonly type: "chrome_return_settled" },
): SurfaceTransitionSnapshot {
  if (action.type === "chrome_return_settled") {
    return prev.chromeReturning ? { ...prev, chromeReturning: false } : prev;
  }
  if (action.type === "exit_finished") return finishExitTransition(prev);
  return transitionSurfaceKind(prev, action);
}

const CHROME_RETURN_SETTLE_MS = 520;

export function createSurfaceTransitionStore(
  initialKind: SurfaceTransitionKind = "idle",
) {
  let state: SurfaceTransitionSnapshot = {
    currentKind: initialKind,
    exitingKind: null,
    chromeReturning: false,
  };
  let chromeTimer: ReturnType<typeof setTimeout> | null = null;
  const listeners = createListenerSet();

  const clearChromeTimer = (): void => {
    if (chromeTimer !== null) {
      clearTimeout(chromeTimer);
      chromeTimer = null;
    }
  };
  const commit = (next: SurfaceTransitionSnapshot): void => {
    if (next === state) return;
    const startedReturn = !state.chromeReturning && next.chromeReturning;
    state = next;
    if (startedReturn) {
      clearChromeTimer();
      chromeTimer = setTimeout(() => {
        chromeTimer = null;
        commit(
          reduceSurfaceTransition(state, { type: "chrome_return_settled" }),
        );
      }, CHROME_RETURN_SETTLE_MS);
    } else if (!next.chromeReturning) {
      clearChromeTimer();
    }
    listeners.emit();
  };

  return {
    getSnapshot: (): SurfaceTransitionSnapshot => state,
    subscribe: listeners.subscribe,
    syncKind: (
      nextKind: SurfaceTransitionKind,
      opts: { readonly isNarrow: boolean; readonly isSheetMode: boolean },
    ): void => {
      commit(
        reduceSurfaceTransition(state, {
          type: "sync_kind",
          nextKind,
          isNarrow: opts.isNarrow,
          isSheetMode: opts.isSheetMode,
        }),
      );
    },
    markExited: (): void => {
      commit(reduceSurfaceTransition(state, { type: "exit_finished" }));
    },
    dispose: (): void => {
      clearChromeTimer();
    },
  };
}

export type SurfaceTransitionStore = ReturnType<
  typeof createSurfaceTransitionStore
>;

export function useSurfaceTransition(
  store: SurfaceTransitionStore,
): SurfaceTransitionSnapshot {
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
}
