import type { ReactElement } from "react";
import { useEffect, useState } from "react";
import type { StatusPillModel } from "../state/status.ts";

const SHELF_FOLD_MS = 190;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function FoldShelf<T>(props: {
  readonly value: T | null;
  readonly render: (value: T) => ReactElement;
}): ReactElement | null {
  const { value, render } = props;
  const [cached, setCached] = useState<T | null>(value);
  const [entered, setEntered] = useState<boolean>(value !== null);

  if (value !== null && value !== cached) {
    const wasHidden = cached === null;
    setCached(value);
    if (wasHidden) setEntered(prefersReducedMotion());
  }

  const isEntering = value !== null && !entered;
  const isExiting = value === null && cached !== null;

  useEffect(() => {
    if (isEntering) {
      const raf = window.requestAnimationFrame(() => setEntered(true));
      return (): void => window.cancelAnimationFrame(raf);
    }
    if (!isExiting) return undefined;
    const delay = prefersReducedMotion() ? 0 : SHELF_FOLD_MS;
    const timer = window.setTimeout(() => {
      setCached(null);
      setEntered(false);
    }, delay);
    return (): void => window.clearTimeout(timer);
  }, [isEntering, isExiting]);

  if (cached === null) return null;
  const open = value !== null && entered;
  return (
    <div
      className="tec-fold-shelf"
      data-open={open ? "true" : "false"}
      aria-hidden={!open}
    >
      <div className="tec-fold-shelf-inner">{render(cached)}</div>
    </div>
  );
}

interface AnimatedShelfEntry {
  readonly key: string;
  readonly item: StatusPillModel;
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
        item: updated,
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
      item,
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
  const [entries, setEntries] = useState<AnimatedShelfEntry[]>(() =>
    props.items.map((item) => ({
      key: shelfItemKey(item),
      item,
      state: "open",
    })),
  );
  const [prevItems, setPrevItems] = useState<readonly StatusPillModel[]>(
    props.items,
  );

  if (props.items !== prevItems) {
    setPrevItems(props.items);
    setEntries((prev) =>
      reconcileAnimatedShelves(prev, props.items, prefersReducedMotion()),
    );
  }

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
        return (
          <div
            key={entry.key}
            className="tec-fold-shelf"
            data-open={open ? "true" : "false"}
            aria-hidden={!open}
          >
            <div className="tec-fold-shelf-inner">
              {props.renderItem(entry.item)}
            </div>
          </div>
        );
      })}
    </>
  );
}
