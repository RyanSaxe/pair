/**
 * Decides which notes and threads show a mark, groups marks that share a
 * target, and keeps corner triggers from covering each other.
 */
import type {
  Anchor,
  Note,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  buildMarkForItem,
  CORNER_TRIGGER_SIZE_PX,
  CORNER_VIEWPORT_PAD_PX,
  findActiveHostModal,
  type MarkItem,
  type MarkPosition,
  type MarkViewport,
  type PositionedMark,
} from "./markGeometry.ts";
import { matchesRoute, noteVariant } from "./pageComments.ts";

export interface MarkCluster extends MarkPosition {
  readonly items: readonly [MarkItem, ...MarkItem[]];
  readonly variant: MarkItem["variant"];
  readonly isUnread: boolean;
}

interface ComputedMarksLayout {
  /** Marks keyed by the element that scrolls them, or null for the window. */
  readonly docMarks: ReadonlyMap<Element | null, readonly MarkCluster[]>;
  readonly fixedMarks: MarkCluster[];
}

const CORNER_DEOVERLAP_STEP_PX = 26;
const VARIANT_PRIORITY: Record<MarkItem["variant"], number> = {
  ask: 3,
  note: 2,
  draft: 1,
  done: 0,
};

function describeMarkAnchor(anchor: Exclude<Anchor, { kind: "page" }>): string {
  if (anchor.kind === "text") return `Comment on “${anchor.quote.trim()}”`;
  if (anchor.kind === "element") {
    return `Comment on ${anchor.label || "element"}`;
  }
  return `Comment on ${anchor.label || "region"}`;
}

export function collectMarkItems(opts: {
  readonly notes: readonly Note[];
  readonly threads: readonly Thread[];
  readonly unreadThreadIds?: ReadonlySet<string>;
  readonly currentRoute?: string;
  readonly artifactId?: string;
}): MarkItem[] {
  const toMark = (
    source: Note | Thread,
    mark: Pick<MarkItem, "itemType" | "variant" | "isUnread">,
  ): MarkItem[] => {
    const { id, anchor } = source;
    return anchor.kind === "page" || !matchesRoute(anchor, opts)
      ? []
      : [{ ...mark, id, anchor, label: describeMarkAnchor(anchor) }];
  };
  return [
    ...opts.notes.flatMap((note) =>
      toMark(note, {
        itemType: "note",
        variant: noteVariant(note),
        isUnread: false,
      }),
    ),
    ...opts.threads
      .filter((thread) => !thread.resolved)
      .flatMap((thread) =>
        toMark(thread, {
          itemType: "thread",
          variant: "ask",
          isUnread:
            thread.unread || opts.unreadThreadIds?.has(thread.id) === true,
        }),
      ),
  ];
}

function sameRegionTarget(a: PositionedMark, b: PositionedMark): boolean {
  if (
    a.item.anchor.kind !== "region" ||
    b.item.anchor.kind !== "region" ||
    a.targetEl !== b.targetEl
  ) {
    return false;
  }
  const ra = a.item.anchor.relBox;
  const rb = b.item.anchor.relBox;
  return (["x", "y", "w", "h"] as const).every(
    (key) => Math.abs(ra[key] - rb[key]) < 0.02,
  );
}

function sameMarkTarget(a: PositionedMark, b: PositionedMark): boolean {
  if (a.scrollContainer !== b.scrollContainer || a.box.fixed !== b.box.fixed) {
    return false;
  }
  if (a.item.anchor.kind === "element" && b.item.anchor.kind === "element") {
    return a.targetEl && b.targetEl
      ? a.targetEl === b.targetEl
      : a.item.anchor.selector === b.item.anchor.selector;
  }
  return sameRegionTarget(a, b);
}

function pickClusterVariant(items: readonly MarkItem[]): MarkItem["variant"] {
  if (items.some((item) => item.isUnread)) return "ask";
  return items
    .map((item) => item.variant)
    .reduce((a, b) => (VARIANT_PRIORITY[b] > VARIANT_PRIORITY[a] ? b : a));
}

function clusterPositionedMarks(
  marks: readonly PositionedMark[],
): MarkCluster[] {
  const groups: [PositionedMark, ...PositionedMark[]][] = [];
  for (const mark of marks) {
    const group = groups.find(([lead]) => sameMarkTarget(lead, mark));
    if (group) group.push(mark);
    else groups.push([mark]);
  }
  return groups.map(([lead, ...rest]) => {
    const { box, corner, compact, scrollContainer } = lead;
    const items: MarkCluster["items"] = [lead.item, ...rest.map((m) => m.item)];
    return {
      box,
      corner,
      compact,
      scrollContainer,
      items,
      variant: pickClusterVariant(items),
      isUnread: items.some((item) => item.isUnread),
    };
  });
}

function deoverlapClusterGroup(
  clusters: readonly MarkCluster[],
  viewport: MarkViewport,
): MarkCluster[] {
  if (clusters.length <= 1) return [...clusters];
  const placed: MarkCluster[] = [];
  for (const cluster of clusters) {
    let left = cluster.corner.left;
    const { top } = cluster.corner;
    const minLeft = cluster.box.fixed
      ? CORNER_VIEWPORT_PAD_PX
      : viewport.scrollX + CORNER_VIEWPORT_PAD_PX;
    for (let guard = 0; guard < 8; guard += 1) {
      const collides = placed.some(
        (o) =>
          Math.abs(o.corner.left - left) < CORNER_TRIGGER_SIZE_PX &&
          Math.abs(o.corner.top - top) < CORNER_TRIGGER_SIZE_PX,
      );
      if (!collides) break;
      const nextLeft = Math.max(minLeft, left - CORNER_DEOVERLAP_STEP_PX);
      if (nextLeft === left) break;
      left = nextLeft;
    }
    placed.push(
      left === cluster.corner.left
        ? cluster
        : { ...cluster, corner: { left, top } },
    );
  }
  return placed;
}

function groupByScroller(
  clusters: readonly MarkCluster[],
): Map<Element | null, MarkCluster[]> {
  const groups = new Map<Element | null, MarkCluster[]>();
  for (const cluster of clusters) {
    const group = groups.get(cluster.scrollContainer);
    if (group) group.push(cluster);
    else groups.set(cluster.scrollContainer, [cluster]);
  }
  return groups;
}

export function computeMarksLayout(
  items: readonly MarkItem[],
  viewport: MarkViewport,
): ComputedMarksLayout {
  const docMarks: PositionedMark[] = [];
  const fixedMarks: PositionedMark[] = [];
  const activeModal = findActiveHostModal();
  for (const item of items) {
    const mark = buildMarkForItem(item, activeModal, viewport);
    if (mark) (mark.box.fixed ? fixedMarks : docMarks).push(mark);
  }
  const byContainer = groupByScroller(clusterPositionedMarks(docMarks));
  return {
    docMarks: new Map(
      [...byContainer].map(([scroller, group]) => [
        scroller,
        deoverlapClusterGroup(group, viewport),
      ]),
    ),
    fixedMarks: deoverlapClusterGroup(
      clusterPositionedMarks(fixedMarks),
      viewport,
    ),
  };
}
