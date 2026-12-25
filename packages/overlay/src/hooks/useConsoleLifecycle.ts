/**
 * External DOM/browser lifecycle hooks for the Top-Edge Console: exit-presence
 * retention, FLIP box morphing, direct shortcut binding, outside-click/Escape
 * dismissal, `--pair-status-*` clearance var sync, tracked shelf slots, and
 * run-ping confirmation timers.
 */
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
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
import { useBoxMorph } from "./motion/boxMorph.ts";
import { usePresencePhase } from "./motion/presence.ts";
import { useSingleTimer } from "./scheduling.ts";
import { useDismissOnOutsideOrEscape } from "./useDismiss.ts";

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

function runConsoleShortcut(
  kind: ConsoleShortcutKind,
  ctx: {
    readonly model: ConsoleViewModel;
    readonly store: ConsoleStore;
    readonly captureRect: () => void;
  },
): void {
  const { attentionKey, hasDrawer, tucked, canRetract } = ctx.model;
  const morphTo = (action: Parameters<ConsoleStore["dispatch"]>[0]): void => {
    ctx.captureRect();
    ctx.store.dispatch(action);
  };
  if (kind === "toggle_tuck") {
    if (tucked) morphTo({ type: "expand", attentionKey });
    else if (canRetract) morphTo({ type: "tuck", attentionKey });
    return;
  }
  if (tucked) morphTo({ type: "untuck_and_open", attentionKey, hasDrawer });
  else if (hasDrawer) morphTo({ type: "toggle_drawer", hasDrawer: true });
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

  const onShortcut = useEffectEvent((kind: ConsoleShortcutKind): void => {
    if (visible) runConsoleShortcut(kind, { model, store, captureRect });
  });

  useEffect(() => {
    if (drawerOpen && !model.hasDrawer) {
      store.dispatch({ type: "close_drawer" });
    }
  }, [drawerOpen, model.hasDrawer, store]);

  useEffect(() => {
    store.bindShortcutHandler((kind) => onShortcut(kind));
    return (): void => store.bindShortcutHandler(null);
  }, [store]);

  useDismissOnOutsideOrEscape({
    active:
      visible &&
      !model.tucked &&
      (model.showDrawer || model.copyFallbackText !== null),
    container: consoleRef,
    onDismiss: () => {
      captureRect();
      store.dispatch({ type: "collapse" });
    },
  });

  return { captureRect };
}

interface TrackedShelfSlot {
  readonly key: string;
  readonly animateOnMount: boolean;
}

function mergeTrackedShelfSlots(
  prev: readonly TrackedShelfSlot[],
  shelves: readonly StatusShelfItem[],
): readonly TrackedShelfSlot[] | null {
  const known = new Set(prev.map((slot) => slot.key));
  const added = new Set(
    shelves.map(shelfItemKey).filter((key) => !known.has(key)),
  );
  return added.size === 0
    ? null
    : [...prev, ...Array.from(added, (key) => ({ key, animateOnMount: true }))];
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
  const timer = useSingleTimer();
  const trigger = (event: { stopPropagation: () => void }): void => {
    event.stopPropagation();
    if (!onPingRun || phase === "sending") return;
    timer.clear();
    setPhase("sending");
    setErrorMessage(null);
    void Promise.resolve(onPingRun(runId)).then(
      () => {
        setPhase("pinged");
        timer.start(() => setPhase("idle"), PING_CONFIRM_MS);
      },
      (err: unknown) => {
        setPhase("error");
        setErrorMessage(resolvePingErrorMessage(err));
        timer.start(() => {
          setPhase("idle");
          setErrorMessage(null);
        }, PING_ERROR_MS);
      },
    );
  };
  return { phase, errorMessage, trigger };
}
