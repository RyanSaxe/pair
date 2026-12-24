/**
 * External DOM/browser lifecycle hooks for the Top-Edge Console: exit-presence
 * retention, FLIP box morphing, direct shortcut binding, outside-click/Escape
 * dismissal, `--pair-status-*` clearance var sync, tracked shelf slots, and
 * run-ping confirmation timers.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  shelfItemKey,
  type ConsoleShortcutKind,
  type ConsoleStore,
  type ConsoleViewModel,
} from "../console/consoleMachine.ts";
import type {
  StatusPillModel,
  StatusShelfItem,
} from "../console/statusModel.ts";
import type { StatusSlot } from "../dock/dockGeometry.ts";
import type { PastRevisionConsoleInfo } from "../store/presentation.ts";
import { HttpTransportError } from "../transport.ts";
import { useBoxMorph, usePresencePhase } from "./surfaceMotion.ts";

const PING_CONFIRM_MS = 2500;
const PING_ERROR_MS = 4500;

interface ShownConsoleSnapshot {
  readonly status: StatusPillModel | null;
  readonly past: PastRevisionConsoleInfo | null;
}

const EMPTY_SHOWN: ShownConsoleSnapshot = { status: null, past: null };

export function useShownConsole(opts: {
  readonly status: StatusPillModel | null;
  readonly pastRevision: PastRevisionConsoleInfo | null;
  readonly hidden: boolean;
  readonly consoleRef: RefObject<HTMLOutputElement | null>;
}) {
  const { status, pastRevision, hidden, consoleRef } = opts;
  const visible = (status !== null || pastRevision !== null) && !hidden;
  const [shown, setShown] = useState<ShownConsoleSnapshot>(() =>
    visible ? { status, past: pastRevision } : EMPTY_SHOWN,
  );
  if (visible && (shown.status !== status || shown.past !== pastRevision)) {
    setShown({ status, past: pastRevision });
  }
  const active = visible ? { status, past: pastRevision } : shown;
  const handleExited = useCallback(() => setShown(EMPTY_SHOWN), []);
  usePresencePhase({
    targets: [consoleRef],
    present: active.status !== null || active.past !== null,
    closing: !visible,
    onExited: handleExited,
  });
  return { shownStatus: active.status, shownPast: active.past, visible };
}

function resolveSteadyStatusHeight(opts: {
  readonly el: HTMLElement | null;
  readonly tucked: boolean;
  readonly narrow: boolean;
  readonly coarse: boolean;
}): number {
  const { el, tucked, narrow, coarse } = opts;
  const target = el?.querySelector(tucked ? ".tec-tuck-btn" : ".tec-row");
  if (target instanceof HTMLElement) {
    const measured = Math.round(target.getBoundingClientRect().height);
    if (measured > 0) return measured;
  }
  if (tucked) {
    if (narrow) return 22;
    return coarse ? 28 : 26;
  }
  return narrow || coarse ? 44 : 38;
}

export function useSyncStatusClearanceVars(opts: {
  readonly consoleRef: RefObject<HTMLElement | null>;
  readonly active: boolean;
  readonly edge: "top" | "bottom";
  readonly tucked: boolean;
  readonly narrow: boolean;
  readonly coarse: boolean;
}): void {
  const { consoleRef, active, edge, tucked, narrow, coarse } = opts;
  useLayoutEffect(() => {
    const root = document.documentElement;
    const h = active
      ? resolveSteadyStatusHeight({
          el: consoleRef.current,
          tucked,
          narrow,
          coarse,
        })
      : 0;
    root.style.setProperty(
      "--pair-status-top",
      edge === "top" ? `${h}px` : "0px",
    );
    root.style.setProperty(
      "--pair-status-bottom",
      edge === "bottom" ? `${h}px` : "0px",
    );
  }, [consoleRef, active, edge, tucked, narrow, coarse]);

  useEffect(
    () => (): void => {
      document.documentElement.style.removeProperty("--pair-status-top");
      document.documentElement.style.removeProperty("--pair-status-bottom");
    },
    [],
  );
}

function dispatchConsoleShortcut(opts: {
  readonly kind: ConsoleShortcutKind;
  readonly visible: boolean;
  readonly model: ConsoleViewModel;
  readonly store: ConsoleStore;
  readonly captureRect: () => void;
}): void {
  const { kind, visible, model, store, captureRect } = opts;
  if (!visible) return;
  if (kind === "toggle_tuck") {
    if (model.tucked) {
      captureRect();
      store.dispatch({ type: "expand", attentionKey: model.attentionKey });
    } else if (model.canRetract) {
      captureRect();
      store.dispatch({ type: "tuck", attentionKey: model.attentionKey });
    }
    return;
  }
  if (model.tucked) {
    captureRect();
    store.dispatch({
      type: "untuck_and_open",
      attentionKey: model.attentionKey,
      hasDrawer: model.hasDrawer,
    });
  } else if (model.hasDrawer) {
    captureRect();
    store.dispatch({ type: "toggle_drawer", hasDrawer: true });
  }
}

export function useConsoleLifecycle(opts: {
  readonly store: ConsoleStore;
  readonly model: ConsoleViewModel;
  readonly drawerOpen: boolean;
  readonly visible: boolean;
  readonly statusSlot: StatusSlot;
  readonly consoleRef: RefObject<HTMLOutputElement | null>;
}): { readonly captureRect: () => void } {
  const { store, model, drawerOpen, visible, statusSlot, consoleRef } = opts;
  const { captureRect } = useBoxMorph(consoleRef, {
    morphKey: model.morphKey,
    resetKey: statusSlot,
    observeResize: true,
    disabled: model.morphKey === "hidden",
    requireOpenPhase: true,
  });

  const latestRef = useRef({ visible, model, store, captureRect });
  useLayoutEffect(() => {
    latestRef.current = { visible, model, store, captureRect };
  });

  useEffect(() => {
    if (drawerOpen && !model.hasDrawer) {
      store.dispatch({ type: "close_drawer" });
    }
  }, [drawerOpen, model.hasDrawer, store]);

  useEffect(() => {
    store.bindShortcutHandler((kind) => {
      dispatchConsoleShortcut({ kind, ...latestRef.current });
    });
    return (): void => {
      store.bindShortcutHandler(null);
    };
  }, [store]);

  const dismissActive =
    visible &&
    !model.tucked &&
    (model.showDrawer || model.copyFallbackText !== null);

  useEffect(() => {
    if (!dismissActive) return undefined;
    const collapse = (): void => {
      latestRef.current.captureRect();
      latestRef.current.store.dispatch({ type: "collapse" });
    };
    const onPointerDown = (ev: PointerEvent): void => {
      const node = consoleRef.current;
      if (node && !ev.composedPath().includes(node)) collapse();
    };
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      collapse();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return (): void => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [dismissActive, consoleRef]);

  return { captureRect };
}

export interface TrackedShelfSlot {
  readonly key: string;
  readonly animateOnMount: boolean;
}

function mergeTrackedShelfSlots(
  prev: readonly TrackedShelfSlot[],
  shelves: readonly StatusShelfItem[],
): readonly TrackedShelfSlot[] | null {
  const existing = new Set(prev.map((slot) => slot.key));
  const additions: TrackedShelfSlot[] = [];
  for (const item of shelves) {
    const key = shelfItemKey(item);
    if (!existing.has(key)) {
      existing.add(key);
      additions.push({ key, animateOnMount: true });
    }
  }
  return additions.length === 0 ? null : [...prev, ...additions];
}

export function useTrackedShelfSlots(shelves: readonly StatusShelfItem[]): {
  readonly slots: readonly TrackedShelfSlot[];
  readonly activeByKey: ReadonlyMap<string, StatusShelfItem>;
  readonly prune: (key: string) => void;
} {
  const [slots, setSlots] = useState<readonly TrackedShelfSlot[]>(() =>
    shelves.map((item) => ({ key: shelfItemKey(item), animateOnMount: false })),
  );
  const merged = mergeTrackedShelfSlots(slots, shelves);
  if (merged !== null) setSlots(merged);
  const activeByKey = new Map(
    shelves.map((item) => [shelfItemKey(item), item]),
  );
  const prune = useCallback((key: string): void => {
    setSlots((prev) => prev.filter((slot) => slot.key !== key));
  }, []);
  return { slots: merged ?? slots, activeByKey, prune };
}

function resolvePingErrorMessage(err: unknown): string {
  if (err instanceof HttpTransportError && err.serverError) {
    return `Could not ping agent: ${err.serverError}`;
  }
  if (err instanceof Error) {
    const trimmed = err.message.trim();
    if (trimmed.length > 0 && !trimmed.startsWith("Ping run failed (")) {
      return trimmed;
    }
  }
  return "Could not ping agent.";
}

export function usePingRun(
  runId: string,
  onPingRun: ((runId: string) => Promise<void> | void) | undefined,
): {
  readonly phase: "idle" | "sending" | "pinged" | "error";
  readonly errorMessage: string | null;
  readonly trigger: (event: { stopPropagation: () => void }) => void;
} {
  const [phase, setPhase] = useState<"idle" | "sending" | "pinged" | "error">(
    "idle",
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);
  useEffect(
    () => (): void => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );
  const trigger = (event: { stopPropagation: () => void }): void => {
    event.stopPropagation();
    if (!onPingRun || phase === "sending") return;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setPhase("sending");
    setErrorMessage(null);
    void Promise.resolve(onPingRun(runId)).then(
      () => {
        setPhase("pinged");
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          setPhase("idle");
        }, PING_CONFIRM_MS);
      },
      (err: unknown) => {
        setPhase("error");
        setErrorMessage(resolvePingErrorMessage(err));
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          setPhase("idle");
          setErrorMessage(null);
        }, PING_ERROR_MS);
      },
    );
  };
  return { phase, errorMessage, trigger };
}
