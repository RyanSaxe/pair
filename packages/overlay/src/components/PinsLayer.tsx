/**
 * Renders borderless-at-rest comment marks (outline revealed on direct bubble
 * hover only), speech-bubble corner triggers showing comment counts, and
 * compositor-locked inner-scroll clipping — with zero host-page DOM mutations.
 */
import type { MouseEvent, PointerEvent, ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";
import { useScrollContainerSync } from "../hooks/useScrollContainerSync.ts";
import { useStickyPinSync } from "../hooks/useStickyPinSync.ts";
import { useViewportTick } from "../hooks/useViewportTick.ts";
import {
  collectMarkItems,
  computeMarksLayout,
  computeScrollClipRect,
  readMarkViewport,
  type MarkCluster,
  type MarkItem,
  type MarkViewport,
} from "./markLayout.ts";

export interface PinsLayerProps {
  notes: Note[];
  threads: Thread[];
  unreadThreadIds?: ReadonlySet<string>;
  activeId: string | null;
  hoveredId?: string | null;
  currentRoute?: string;
  artifactId?: string;
  safeBottom?: number;
  keyForId?: (id: string) => string;
  hidden: boolean;
  onSelect: (itemType: "note" | "thread", id: string) => void;
  onOpenGroup?: (filterIds: readonly string[]) => void;
  onHoverItem?: (id: string | null) => void;
}

function readHostDrawerOpenFromDom(): boolean {
  return (
    typeof document !== "undefined" &&
    document.documentElement.dataset.pairHostDrawerOpen === "true"
  );
}

export function useHostDrawerOpen(): boolean {
  const [open, setOpen] = useState(readHostDrawerOpenFromDom);
  useEffect(() => {
    const onDrawer = (event: Event): void => {
      const detail: unknown =
        event instanceof CustomEvent ? event.detail : null;
      const next: unknown =
        typeof detail === "object" && detail !== null
          ? Reflect.get(detail, "open")
          : undefined;
      setOpen(typeof next === "boolean" ? next : readHostDrawerOpenFromDom());
    };
    window.addEventListener("pair:host-drawer", onDrawer);
    const observer =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(() => setOpen(readHostDrawerOpenFromDom()));
    observer?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-pair-host-drawer-open"],
    });
    return (): void => {
      window.removeEventListener("pair:host-drawer", onDrawer);
      observer?.disconnect();
    };
  }, []);
  return open;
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
  const onNextPointerDown = (): void => {
    clear();
  };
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
  const pointerId = event.pointerId;
  const startX = event.clientX;
  const startY = event.clientY;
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
    if (ev.pointerId !== pointerId) return;
    cleanup();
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
  const countLabel = count > 99 ? "99+" : String(count);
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
        {countLabel}
      </span>
      {cluster.isUnread && <span className="mark-dot" aria-hidden="true" />}
    </button>
  );
}

function ClusterMarkFrame(props: {
  readonly cluster: MarkCluster;
  readonly active: boolean;
  readonly hovered: boolean;
  readonly keyId: string;
  readonly offsetLeft: number;
  readonly offsetTop: number;
  readonly onActivate: (cluster: MarkCluster) => void;
  readonly onHoverItem?: (id: string | null) => void;
}): ReactElement {
  const { cluster, active, hovered, offsetLeft, offsetTop } = props;
  const kind =
    cluster.primary.item.anchor.kind === "region" ? "region" : "element";
  const allIds =
    cluster.items.length > 1
      ? cluster.items.map((i) => i.id).join(",")
      : undefined;

  return (
    <div
      key={props.keyId}
      className={`mark-frame mark-${kind}`}
      data-mark-id={cluster.primary.item.id}
      data-mark-ids={allIds}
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
}

function MarksLayerContent(props: {
  readonly clusters: readonly MarkCluster[];
  readonly activeId: string | null;
  readonly hoveredId?: string | null;
  readonly offsetLeft?: number;
  readonly offsetTop?: number;
  readonly keyForId?: (id: string) => string;
  readonly onActivate: (cluster: MarkCluster) => void;
  readonly onHoverItem?: (id: string | null) => void;
}): ReactElement {
  const offsetLeft = props.offsetLeft ?? 0;
  const offsetTop = props.offsetTop ?? 0;
  return (
    <>
      {props.clusters.map((cluster) => {
        const keyId = props.keyForId
          ? props.keyForId(cluster.key)
          : cluster.key;
        const active = cluster.items.some((item) => item.id === props.activeId);
        const hovered = cluster.items.some(
          (item) => item.id === props.hoveredId,
        );
        return (
          <ClusterMarkFrame
            key={keyId}
            keyId={keyId}
            cluster={cluster}
            active={active}
            hovered={hovered}
            offsetLeft={offsetLeft}
            offsetTop={offsetTop}
            onActivate={props.onActivate}
            onHoverItem={props.onHoverItem}
          />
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

interface ContainerMarkGroup {
  readonly container: Element;
  readonly clusters: MarkCluster[];
}

function partitionDocGroups(docMarks: readonly MarkCluster[]): {
  readonly windowMarks: MarkCluster[];
  readonly containerGroups: ContainerMarkGroup[];
} {
  const windowMarks: MarkCluster[] = [];
  const byContainer = new Map<Element, ContainerMarkGroup>();
  const ensureGroup = (container: Element): ContainerMarkGroup => {
    const existing = byContainer.get(container);
    if (existing) return existing;
    const created: ContainerMarkGroup = {
      container,
      clusters: [],
    };
    byContainer.set(container, created);
    return created;
  };
  for (const cluster of docMarks) {
    if (cluster.scrollContainer) {
      ensureGroup(cluster.scrollContainer).clusters.push(cluster);
    } else {
      windowMarks.push(cluster);
    }
  }
  return {
    windowMarks,
    containerGroups: Array.from(byContainer.values()),
  };
}

function ScrollSyncedGroup(props: {
  readonly container: Element;
  readonly viewport: MarkViewport;
  readonly clusters: readonly MarkCluster[];
  readonly activeId: string | null;
  readonly hoveredId?: string | null;
  readonly keyForId?: (id: string) => string;
  readonly onActivate: (cluster: MarkCluster) => void;
  readonly onHoverItem?: (id: string | null) => void;
}): ReactElement {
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
  const originDocLeft = clipDocLeft - props.container.scrollLeft;
  const originDocTop = clipDocTop - props.container.scrollTop;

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
            clusters={props.clusters}
            activeId={props.activeId}
            hoveredId={props.hoveredId}
            offsetLeft={originDocLeft}
            offsetTop={originDocTop}
            keyForId={props.keyForId}
            onActivate={props.onActivate}
            onHoverItem={props.onHoverItem}
          />
        </div>
      </div>
    </div>
  );
}

function WindowStickyClipGroup(props: {
  readonly stickyTop: number;
  readonly clusters: readonly MarkCluster[];
  readonly activeId: string | null;
  readonly hoveredId?: string | null;
  readonly keyForId?: (id: string) => string;
  readonly onActivate: (cluster: MarkCluster) => void;
  readonly onHoverItem?: (id: string | null) => void;
}): ReactElement {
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
            clusters={props.clusters}
            activeId={props.activeId}
            hoveredId={props.hoveredId}
            offsetLeft={0}
            offsetTop={props.stickyTop}
            keyForId={props.keyForId}
            onActivate={props.onActivate}
            onHoverItem={props.onHoverItem}
          />
        </div>
      </div>
    </div>
  );
}

function readWindowStickyTop(viewport: MarkViewport): number {
  let maxBottom = 0;
  for (const bar of viewport.stickyBars) {
    maxBottom = Math.max(maxBottom, bar.bottom);
  }
  return maxBottom;
}

function ActivePinsLayer(props: {
  readonly layerProps: PinsLayerProps;
  readonly items: readonly MarkItem[];
}): ReactElement {
  const { layerProps, items } = props;
  const viewport = readMarkViewport(layerProps.safeBottom);
  const layout = computeMarksLayout(items, viewport);
  const docGroups = partitionDocGroups(layout.docMarks);
  const hasFixed = layout.fixedMarks.length > 0;
  const windowStickyTop = readWindowStickyTop(viewport);
  const useWindowStickyClip =
    windowStickyTop > 0 && docGroups.windowMarks.length > 0;

  const handleActivate = (cluster: MarkCluster): void => {
    if (cluster.items.length <= 1 || !layerProps.onOpenGroup) {
      layerProps.onSelect(
        cluster.primary.item.itemType,
        cluster.primary.item.id,
      );
      return;
    }
    const ids = cluster.items.map((item) => item.id);
    layerProps.onOpenGroup(ids);
  };

  const shared = {
    activeId: layerProps.activeId,
    hoveredId: layerProps.hoveredId,
    keyForId: layerProps.keyForId,
    onActivate: handleActivate,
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
      {hasFixed && (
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
  const active = !props.hidden && !hostDrawerOpen && items.length > 0;
  useViewportTick(active, {
    trackPageScroll: false,
    trackInnerScroll: false,
    trackMotion: true,
  });
  useStickyPinSync({
    enabled: active,
    notes: props.notes,
    threads: props.threads,
    safeBottom: props.safeBottom,
  });

  if (!active) return null;
  return <ActivePinsLayer layerProps={props} items={items} />;
}
