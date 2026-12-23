import type { ReactElement } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  prefersReducedMotion,
  useFoldPresence,
} from "../hooks/usePresencePhase.ts";
import type { StatusPillModel } from "../state/status.ts";

const SHELF_FOLD_MS = 190;

export function FoldShelf<T>(props: {
  readonly value: T | null;
  readonly render: (value: T) => ReactElement;
}): ReactElement | null {
  const { mounted, open, value } = useFoldPresence(props.value, SHELF_FOLD_MS);
  if (!mounted || value === null) return null;
  return (
    <div
      className="tec-fold-shelf"
      data-open={open ? "true" : "false"}
      aria-hidden={!open}
    >
      <div className="tec-fold-shelf-inner">{props.render(value)}</div>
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
