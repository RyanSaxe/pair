import type { ReactElement } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { StatusPillModel } from "../state/status.ts";

const SHELF_FOLD_MS = 190;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

type ShelfPhase = "hidden" | "entering" | "open" | "exiting";

function nextFoldPhase(
  prev: ShelfPhase,
  hasValue: boolean,
  reducedMotion: boolean,
): ShelfPhase {
  if (hasValue) {
    if (prev === "hidden" || prev === "exiting") {
      return reducedMotion ? "open" : "entering";
    }
    return prev;
  }
  if (prev === "entering" || prev === "open") {
    return reducedMotion ? "hidden" : "exiting";
  }
  return prev;
}

interface FoldState<T> {
  readonly phase: ShelfPhase;
  readonly exitValue: T | null;
}

function nextExitValue<T>(
  value: T | null,
  nextPhase: ShelfPhase,
  prevExitValue: T | null,
): T | null {
  if (value !== null) return value;
  return nextPhase === "hidden" ? null : prevExitValue;
}

function syncFoldState<T>(
  state: FoldState<T>,
  value: T | null,
): FoldState<T> | null {
  const nextPhase = nextFoldPhase(
    state.phase,
    value !== null,
    prefersReducedMotion(),
  );
  const nextExit = nextExitValue(value, nextPhase, state.exitValue);
  if (nextPhase === state.phase && nextExit === state.exitValue) return null;
  return { phase: nextPhase, exitValue: nextExit };
}

export function FoldShelf<T>(props: {
  readonly value: T | null;
  readonly render: (value: T) => ReactElement;
}): ReactElement | null {
  const { value, render } = props;
  const [state, setState] = useState<FoldState<T>>(() => ({
    phase: value === null ? "hidden" : "open",
    exitValue: value,
  }));

  const synced = syncFoldState(state, value);
  if (synced !== null) {
    setState(synced);
  }
  const current = synced ?? state;

  useEffect(() => {
    if (current.phase === "entering") {
      const raf = window.requestAnimationFrame(() =>
        setState((prev) =>
          prev.phase === "entering" ? { ...prev, phase: "open" } : prev,
        ),
      );
      return (): void => window.cancelAnimationFrame(raf);
    }
    if (current.phase === "exiting") {
      const timer = window.setTimeout(
        () => setState({ phase: "hidden", exitValue: null }),
        SHELF_FOLD_MS,
      );
      return (): void => window.clearTimeout(timer);
    }
    return undefined;
  }, [current.phase]);

  const activeValue = value ?? current.exitValue;
  if (current.phase === "hidden" || activeValue === null) return null;
  const open = value !== null && current.phase === "open";
  return (
    <div
      className="tec-fold-shelf"
      data-open={open ? "true" : "false"}
      aria-hidden={!open}
    >
      <div className="tec-fold-shelf-inner">{render(activeValue)}</div>
    </div>
  );
}

interface AnimatedShelfEntry {
  readonly key: string;
  readonly fallbackItem: StatusPillModel;
  readonly state: "entering" | "open" | "exiting";
}

function shelfItemKey(item: StatusPillModel): string {
  return item.dismissKey ?? `${item.tone}:${item.text}`;
}

function resolveReenteredState(
  prevState: AnimatedShelfEntry["state"],
  reducedMotion: boolean,
): AnimatedShelfEntry["state"] {
  if (prevState !== "exiting") return prevState;
  return reducedMotion ? "open" : "entering";
}

function reconcileAnimatedShelves(
  prev: readonly AnimatedShelfEntry[],
  nextItems: readonly StatusPillModel[],
  reducedMotion: boolean,
): AnimatedShelfEntry[] {
  const nextByKey = new Map<string, StatusPillModel>();
  for (const item of nextItems) nextByKey.set(shelfItemKey(item), item);
  const result: AnimatedShelfEntry[] = [];
  const seen = new Set<string>();
  for (const entry of prev) {
    const updated = nextByKey.get(entry.key);
    if (updated) {
      seen.add(entry.key);
      result.push({
        key: entry.key,
        fallbackItem: updated,
        state: resolveReenteredState(entry.state, reducedMotion),
      });
    } else if (!reducedMotion) {
      result.push({ ...entry, state: "exiting" });
    }
  }
  for (const item of nextItems) {
    const key = shelfItemKey(item);
    if (seen.has(key)) continue;
    result.push({
      key,
      fallbackItem: item,
      state: reducedMotion ? "open" : "entering",
    });
  }
  return result;
}

function markEnteringOpen(
  prev: readonly AnimatedShelfEntry[],
): AnimatedShelfEntry[] {
  return prev.map((e) =>
    e.state === "entering" ? { ...e, state: "open" } : e,
  );
}

function dropExitingEntries(
  prev: readonly AnimatedShelfEntry[],
): AnimatedShelfEntry[] {
  return prev.filter((e) => e.state !== "exiting");
}

export function FoldShelfList(props: {
  readonly items: readonly StatusPillModel[];
  readonly renderItem: (item: StatusPillModel) => ReactElement;
}): ReactElement | null {
  const { items, renderItem } = props;
  const keysSig = items.map(shelfItemKey).join("\0");
  const liveByKey = new Map<string, StatusPillModel>();
  for (const item of items) liveByKey.set(shelfItemKey(item), item);

  const [entries, setEntries] = useState<AnimatedShelfEntry[]>(() =>
    items.map((item) => ({
      key: shelfItemKey(item),
      fallbackItem: item,
      state: "open",
    })),
  );
  const latestItemsRef = useRef(items);
  const prevKeysSigRef = useRef(keysSig);

  useLayoutEffect(() => {
    latestItemsRef.current = items;
  });

  useLayoutEffect(() => {
    if (prevKeysSigRef.current === keysSig) return;
    prevKeysSigRef.current = keysSig;
    setEntries((prev) =>
      reconcileAnimatedShelves(
        prev,
        latestItemsRef.current,
        prefersReducedMotion(),
      ),
    );
  }, [keysSig]);

  const hasEntering = entries.some((e) => e.state === "entering");
  const hasExiting = entries.some((e) => e.state === "exiting");

  useEffect(() => {
    if (!hasEntering) return undefined;
    const raf = window.requestAnimationFrame(() =>
      setEntries(markEnteringOpen),
    );
    return (): void => window.cancelAnimationFrame(raf);
  }, [hasEntering]);

  useEffect(() => {
    if (!hasExiting) return undefined;
    const delay = prefersReducedMotion() ? 0 : SHELF_FOLD_MS;
    const timer = window.setTimeout(
      () => setEntries(dropExitingEntries),
      delay,
    );
    return (): void => window.clearTimeout(timer);
  }, [hasExiting]);

  if (entries.length === 0) return null;
  return (
    <>
      {entries.map((entry) => {
        const open = entry.state === "open";
        const item = liveByKey.get(entry.key) ?? entry.fallbackItem;
        return (
          <div
            key={entry.key}
            className="tec-fold-shelf"
            data-open={open ? "true" : "false"}
            aria-hidden={!open}
          >
            <div className="tec-fold-shelf-inner">{renderItem(item)}</div>
          </div>
        );
      })}
    </>
  );
}
