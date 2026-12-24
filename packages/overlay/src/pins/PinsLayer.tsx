/**
 * Pure zero-effect UI renderer for borderless-at-rest comment marks,
 * speech-bubble corner triggers showing comment counts, and compositor-locked
 * inner-scroll clipping — with zero host-page DOM mutations.
 */
import type { MouseEvent, PointerEvent, ReactElement } from "react";
import { useRef } from "react";
import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";
import {
  useHostDrawerOpen,
  usePinEngineTick,
  useScrollContainerSync,
} from "../hooks/usePinLifecycle.ts";
import {
  collectMarkItems,
  computeMarksLayout,
  computeScrollClipRect,
  readMarkViewport,
  type MarkCluster,
  type MarkItem,
  type MarkViewport,
  type PinEngine,
} from "./pinEngine.ts";

export interface PinsLayerProps {
  readonly engine: PinEngine;
  readonly notes: Note[];
  readonly threads: Thread[];
  readonly unreadThreadIds?: ReadonlySet<string>;
  readonly activeId: string | null;
  readonly hoveredId?: string | null;
  readonly currentRoute?: string;
  readonly artifactId?: string;
  readonly safeBottom?: number;
  readonly keyForId?: (id: string) => string;
  readonly hidden: boolean;
  readonly onSelect: (itemType: "note" | "thread", id: string) => void;
  readonly onOpenGroup?: (filterIds: readonly string[]) => void;
  readonly onHoverItem?: (id: string | null) => void;
}

export function swallowTrailingPinClick(): void {
  const clear = (): void => {
    window.clearTimeout(timerId);
    window.removeEventListener("click", onClick, true);
    window.removeEventListener("pointerdown", onNextPointerDown, true);
  };
  const onClick = (ev: globalThis.MouseEvent): void => {
    clear();
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation();
  };
  const onNextPointerDown = (): void => clear();
  const timerId = window.setTimeout(clear, 400);
  window.addEventListener("click", onClick, true);
  window.addEventListener("pointerdown", onNextPointerDown, true);
}

function handleTriggerPointerDown(
  event: PointerEvent<HTMLButtonElement>,
  onActivate: () => void,
): void {
  if (event.button !== 0) return;
  event.stopPropagation();
  const { pointerId, clientX: startX, clientY: startY } = event;
  const cleanup = (): void => {
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("pointercancel", onCancel, true);
  };
  const onUp = (ev: globalThis.PointerEvent): void => {
    if (ev.pointerId !== pointerId) return;
    cleanup();
    if (Math.hypot(ev.clientX - startX, ev.clientY - startY) >= 8) return;
    ev.stopPropagation();
    swallowTrailingPinClick();
    onActivate();
  };
  const onCancel = (ev: globalThis.PointerEvent): void => {
    if (ev.pointerId === pointerId) cleanup();
  };
  window.addEventListener("pointerup", onUp, true);
  window.addEventListener("pointercancel", onCancel, true);
}

function handleTriggerKeyboardClick(
  event: MouseEvent<HTMLButtonElement>,
  onActivate: () => void,
): void {
  if (event.detail !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  onActivate();
}

interface MarksSharedProps {
  readonly activeId: string | null;
  readonly hoveredId?: string | null;
  readonly keyForId?: (id: string) => string;
  readonly onActivate: (cluster: MarkCluster) => void;
  readonly onHoverItem?: (id: string | null) => void;
}

function CornerTrigger(props: {
  readonly cluster: MarkCluster;
  readonly active: boolean;
  readonly hovered: boolean;
  readonly onActivate: (cluster: MarkCluster) => void;
  readonly onHoverItem?: (id: string | null) => void;
}): ReactElement {
  const { cluster, active, hovered, onActivate, onHoverItem } = props;
  const primary = cluster.primary.item;
  const count = cluster.items.length;
  const ariaLabel =
    count > 1
      ? `${count} comments on ${primary.label.replace(/^Comment on /, "")}`
      : primary.label;
  return (
    <button
      type="button"
      className="mark-corner-trigger"
      data-corner-id={primary.id}
      data-count={count}
      data-kind={primary.anchor.kind}
      data-variant={cluster.variant}
      data-unread={cluster.isUnread ? "true" : undefined}
      data-active={active ? "true" : undefined}
      data-hovered={hovered ? "true" : undefined}
      aria-label={ariaLabel}
      aria-haspopup={count > 1 ? "dialog" : undefined}
      style={{
        left: `${cluster.corner.left - cluster.box.left}px`,
        top: `${cluster.corner.top - cluster.box.top}px`,
      }}
      onPointerDown={(e) =>
        handleTriggerPointerDown(e, () => onActivate(cluster))
      }
      onClick={(e) => handleTriggerKeyboardClick(e, () => onActivate(cluster))}
      onMouseEnter={() => onHoverItem?.(primary.id)}
      onMouseLeave={() => onHoverItem?.(null)}
    >
      <svg viewBox="0 0 24 24" className="mark-bubble-svg" aria-hidden="true">
        <path d="M21 11.5a8.5 8.5 0 0 1-12.5 7.5L3 20.5l1.6-4.7A8.5 8.5 0 1 1 21 11.5Z" />
      </svg>
      <span className="mark-bubble-count" aria-hidden="true">
        {count > 99 ? "99+" : String(count)}
      </span>
      {cluster.isUnread && <span className="mark-dot" aria-hidden="true" />}
    </button>
  );
}

function MarksLayerContent(
  props: MarksSharedProps & {
    readonly clusters: readonly MarkCluster[];
    readonly offsetLeft?: number;
    readonly offsetTop?: number;
  },
): ReactElement {
  const offsetLeft = props.offsetLeft ?? 0;
  const offsetTop = props.offsetTop ?? 0;
  return (
    <>
      {props.clusters.map((cluster) => {
        const primary = cluster.primary.item;
        const keyId = props.keyForId
          ? props.keyForId(cluster.key)
          : cluster.key;
        const active = cluster.items.some((item) => item.id === props.activeId);
        const hovered = cluster.items.some(
          (item) => item.id === props.hoveredId,
        );
        const kind = primary.anchor.kind === "region" ? "region" : "element";
        return (
          <div
            key={keyId}
            className={`mark-frame mark-${kind}`}
            data-mark-id={primary.id}
            data-mark-ids={
              cluster.items.length > 1
                ? cluster.items.map((i) => i.id).join(",")
                : undefined
            }
            data-kind={kind}
            data-variant={cluster.variant}
            data-compact={cluster.compact ? "true" : undefined}
            data-active={active ? "true" : undefined}
            data-hovered={hovered ? "true" : undefined}
            style={{
              left: `${cluster.box.left - offsetLeft}px`,
              top: `${cluster.box.top - offsetTop}px`,
              width: `${cluster.box.width}px`,
              height: `${cluster.box.height}px`,
            }}
          >
            <CornerTrigger
              cluster={cluster}
              active={active}
              hovered={hovered}
              onActivate={props.onActivate}
              onHoverItem={props.onHoverItem}
            />
          </div>
        );
      })}
    </>
  );
}

const containerIds = new WeakMap<Element, number>();
let nextContainerId = 1;

function scrollContainerKey(container: Element): string {
  const existing = containerIds.get(container);
  if (existing !== undefined) return `sc-${existing}`;
  const id = nextContainerId;
  nextContainerId += 1;
  containerIds.set(container, id);
  return `sc-${id}`;
}

function partitionDocGroups(docMarks: readonly MarkCluster[]): {
  readonly windowMarks: MarkCluster[];
  readonly containerGroups: Array<{
    readonly container: Element;
    readonly clusters: MarkCluster[];
  }>;
} {
  const windowMarks: MarkCluster[] = [];
  const byContainer = new Map<
    Element,
    { readonly container: Element; readonly clusters: MarkCluster[] }
  >();
  for (const cluster of docMarks) {
    if (!cluster.scrollContainer) {
      windowMarks.push(cluster);
      continue;
    }
    const group = byContainer.get(cluster.scrollContainer) ?? {
      container: cluster.scrollContainer,
      clusters: [],
    };
    group.clusters.push(cluster);
    byContainer.set(cluster.scrollContainer, group);
  }
  return { windowMarks, containerGroups: Array.from(byContainer.values()) };
}

function ScrollSyncedGroup(
  props: MarksSharedProps & {
    readonly container: Element;
    readonly viewport: MarkViewport;
    readonly clusters: readonly MarkCluster[];
  },
): ReactElement {
  const clipRef = useRef<HTMLDivElement | null>(null);
  const groupYRef = useRef<HTMLDivElement | null>(null);
  const groupXRef = useRef<HTMLDivElement | null>(null);
  useScrollContainerSync({
    source: props.container,
    clipRef,
    groupYRef,
    groupXRef,
    fadeOnFallback: true,
  });
  const clip = computeScrollClipRect(
    props.container,
    props.viewport.stickyBars,
  );
  const clipDocLeft = clip.left + props.viewport.scrollX;
  const clipDocTop = clip.top + props.viewport.scrollY;
  return (
    <div
      ref={clipRef}
      className="pins-scroll-clip"
      style={{
        left: `${clipDocLeft}px`,
        top: `${clipDocTop}px`,
        width: `${clip.width}px`,
        height: `${clip.height}px`,
      }}
    >
      <div ref={groupYRef} className="pins-scroll-group">
        <div ref={groupXRef} className="pins-scroll-group-x">
          <MarksLayerContent
            activeId={props.activeId}
            hoveredId={props.hoveredId}
            keyForId={props.keyForId}
            onActivate={props.onActivate}
            onHoverItem={props.onHoverItem}
            clusters={props.clusters}
            offsetLeft={clipDocLeft - props.container.scrollLeft}
            offsetTop={clipDocTop - props.container.scrollTop}
          />
        </div>
      </div>
    </div>
  );
}

function WindowStickyClipGroup(
  props: MarksSharedProps & {
    readonly stickyTop: number;
    readonly clusters: readonly MarkCluster[];
  },
): ReactElement {
  const clipRef = useRef<HTMLDivElement | null>(null);
  const groupYRef = useRef<HTMLDivElement | null>(null);
  const groupXRef = useRef<HTMLDivElement | null>(null);
  const scroller =
    typeof document === "undefined"
      ? null
      : (document.scrollingElement ?? document.documentElement);
  useScrollContainerSync({
    source: scroller,
    clipRef,
    groupYRef,
    groupXRef,
    fadeOnFallback: false,
  });
  return (
    <div
      ref={clipRef}
      className="pins-window-clip"
      style={{ top: `${props.stickyTop}px` }}
    >
      <div ref={groupYRef} className="pins-scroll-group">
        <div ref={groupXRef} className="pins-scroll-group-x">
          <MarksLayerContent
            activeId={props.activeId}
            hoveredId={props.hoveredId}
            keyForId={props.keyForId}
            onActivate={props.onActivate}
            onHoverItem={props.onHoverItem}
            clusters={props.clusters}
            offsetLeft={0}
            offsetTop={props.stickyTop}
          />
        </div>
      </div>
    </div>
  );
}

function ActivePinsLayer(props: {
  readonly layerProps: PinsLayerProps;
  readonly items: readonly MarkItem[];
}): ReactElement {
  const { layerProps, items } = props;
  usePinEngineTick(layerProps.engine);
  const viewport = readMarkViewport(layerProps.safeBottom);
  const layout = computeMarksLayout(items, viewport);
  const docGroups = partitionDocGroups(layout.docMarks);
  let windowStickyTop = 0;
  for (const bar of viewport.stickyBars) {
    windowStickyTop = Math.max(windowStickyTop, bar.bottom);
  }
  const useWindowStickyClip =
    windowStickyTop > 0 && docGroups.windowMarks.length > 0;
  const onActivate = (cluster: MarkCluster): void => {
    if (cluster.items.length <= 1 || !layerProps.onOpenGroup) {
      layerProps.onSelect(
        cluster.primary.item.itemType,
        cluster.primary.item.id,
      );
      return;
    }
    layerProps.onOpenGroup(cluster.items.map((item) => item.id));
  };
  const shared: MarksSharedProps = {
    activeId: layerProps.activeId,
    hoveredId: layerProps.hoveredId,
    keyForId: layerProps.keyForId,
    onActivate,
    onHoverItem: layerProps.onHoverItem,
  };
  return (
    <>
      <div className="pins-layer">
        {!useWindowStickyClip && (
          <MarksLayerContent {...shared} clusters={docGroups.windowMarks} />
        )}
        {docGroups.containerGroups.map((group) => (
          <ScrollSyncedGroup
            {...shared}
            key={scrollContainerKey(group.container)}
            container={group.container}
            viewport={viewport}
            clusters={group.clusters}
          />
        ))}
      </div>
      {useWindowStickyClip && (
        <WindowStickyClipGroup
          {...shared}
          stickyTop={windowStickyTop}
          clusters={docGroups.windowMarks}
        />
      )}
      {layout.fixedMarks.length > 0 && (
        <div className="pins-fixed-layer">
          <MarksLayerContent {...shared} clusters={layout.fixedMarks} />
        </div>
      )}
    </>
  );
}

export function PinsLayer(props: PinsLayerProps): ReactElement | null {
  const hostDrawerOpen = useHostDrawerOpen();
  const items = collectMarkItems({
    notes: props.notes,
    threads: props.threads,
    unreadThreadIds: props.unreadThreadIds,
    currentRoute: props.currentRoute,
    artifactId: props.artifactId,
  });
  if (props.hidden || hostDrawerOpen || items.length === 0) return null;
  return <ActivePinsLayer layerProps={props} items={items} />;
}
