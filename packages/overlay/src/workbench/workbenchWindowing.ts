import { useState, type RefObject } from "react";
import { useElementEvent } from "../hooks/useDomPrimitives.ts";
import type { WorkbenchListSection } from "./workbenchModel.ts";

const INITIAL_VISIBLE_ROWS = 40;
const ROW_CHUNK_SIZE = 40;
const LOAD_MORE_THRESHOLD_PX = 900;

export function sliceSectionsToLimit(
  sections: readonly WorkbenchListSection[],
  limit: number,
): readonly WorkbenchListSection[] {
  let remaining = Math.max(0, limit);
  const out: WorkbenchListSection[] = [];
  for (const section of sections) {
    if (remaining <= 0) break;
    if (section.items.length <= remaining) {
      out.push(section);
      remaining -= section.items.length;
      continue;
    }
    out.push({ ...section, items: section.items.slice(0, remaining) });
    remaining = 0;
  }
  return out;
}

export function useProgressiveRowWindow(opts: {
  readonly scrollRef: RefObject<HTMLElement | null>;
  readonly resetKey: string;
  readonly totalCount: number;
  readonly selectedIndex: number;
}): number {
  const { scrollRef, resetKey, totalCount, selectedIndex } = opts;
  const [windowState, setWindowState] = useState(() => ({
    key: resetKey,
    limit: INITIAL_VISIBLE_ROWS,
  }));
  const baseLimit =
    windowState.key === resetKey ? windowState.limit : INITIAL_VISIBLE_ROWS;
  const requiredLimit =
    selectedIndex >= 0 ? Math.max(baseLimit, selectedIndex + 20) : baseLimit;
  const visibleLimit = Math.min(totalCount, requiredLimit);
  const hasMore = visibleLimit < totalCount;

  useElementEvent({
    ref: scrollRef,
    type: "scroll",
    enabled: hasMore,
    handler: () => {
      const el = scrollRef.current;
      if (!el) return;
      const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (distFromBottom > LOAD_MORE_THRESHOLD_PX) return;
      setWindowState((prev) => {
        const current =
          prev.key === resetKey ? prev.limit : INITIAL_VISIBLE_ROWS;
        const next = Math.min(
          totalCount,
          Math.max(current, visibleLimit) + ROW_CHUNK_SIZE,
        );
        return prev.key === resetKey && prev.limit === next
          ? prev
          : { key: resetKey, limit: next };
      });
    },
  });

  return visibleLimit;
}
