/**
 * Renders borderless-at-rest comment marks (outline revealed on hover or active
 * selection), speech-bubble corner triggers showing comment counts, a floating
 * inline picker for grouped comments, compositor-locked inner-scroll clipping,
 * and 650ms Shadow DOM focus pulses — with zero host-page DOM mutations.
 */
import type { MouseEvent, PointerEvent, ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";
import {
  supportsScrollTimeline,
  useScrollContainerSync,
} from "../hooks/useScrollContainerSync.ts";
import { useStickyPinSync } from "../hooks/useStickyPinSync.ts";
import { useViewportTick } from "../hooks/useViewportTick.ts";
import {
  collectMarkItems,
  computeMarksLayout,
  computeScrollClipRect,
  readMarkViewport,
  resolvePulseBoxes,
  type MarkCluster,
  type MarkItem,
  type MarkViewport,
  type PositionedBox,
} from "./markLayout.ts";

export interface PulsedMarkState {
  readonly id: string;
  readonly seq: number;
}

export interface PinsLayerProps {
  notes: Note[];
  threads: Thread[];
  unreadThreadIds?: ReadonlySet<string>;
  activeId: string | null;
  hoveredId?: string | null;
  pulsedMark?: PulsedMarkState | null;
  currentRoute?: string;
  artifactId?: string;
  safeBottom?: number;
  keyForId?: (id: string) => string;
  hidden: boolean;
  onSelect: (itemType: "note" | "thread", id: string) => void;
  onHoverItem?: (id: string | null) => void;
}

interface OpenPickerState {
  readonly clusterKey: string;
  readonly anchorRect: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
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
  onActivate: (btn: HTMLButtonElement) => void,
): void {
  if (event.button !== 0) return;
  event.stopPropagation();
  const button = event.currentTarget;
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
    onActivate(button);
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
  onActivate: (btn: HTMLButtonElement) => void,
): void {
  if (event.detail !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  onActivate(event.currentTarget);
}

function CornerTrigger(props: {
  readonly cluster: MarkCluster;
  readonly active: boolean;
  readonly hovered: boolean;
  readonly pickerOpen: boolean;
  readonly onActivate: (cluster: MarkCluster, btn: HTMLButtonElement) => void;
  readonly onHoverItem?: (id: string | null) => void;
}): ReactElement {
  const { cluster, active, hovered, pickerOpen, onActivate, onHoverItem } =
    props;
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
      data-active={active || pickerOpen ? "true" : undefined}
      data-hovered={hovered ? "true" : undefined}
      aria-label={ariaLabel}
      aria-haspopup={count > 1 ? "menu" : undefined}
      aria-expanded={count > 1 ? pickerOpen : undefined}
      style={{
        left: `${cluster.corner.left - cluster.box.left}px`,
        top: `${cluster.corner.top - cluster.box.top}px`,
      }}
      onPointerDown={(e) =>
        handleTriggerPointerDown(e, (btn) => onActivate(cluster, btn))
      }
      onClick={(e) =>
        handleTriggerKeyboardClick(e, (btn) => onActivate(cluster, btn))
      }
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
  readonly pickerOpen: boolean;
  readonly keyId: string;
  readonly offsetLeft: number;
  readonly offsetTop: number;
  readonly onActivate: (cluster: MarkCluster, btn: HTMLButtonElement) => void;
  readonly onHoverItem?: (id: string | null) => void;
}): ReactElement {
  const { cluster, active, hovered, pickerOpen, offsetLeft, offsetTop } = props;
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
      data-active={active || pickerOpen ? "true" : undefined}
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
        pickerOpen={pickerOpen}
        onActivate={props.onActivate}
        onHoverItem={props.onHoverItem}
      />
    </div>
  );
}

function PulseBoxes(props: {
  readonly boxes: readonly PositionedBox[];
  readonly pulseKey: string;
  readonly kind: MarkItem["anchor"]["kind"];
  readonly variant: MarkItem["variant"];
  readonly offsetLeft: number;
  readonly offsetTop: number;
}): ReactElement | null {
  if (props.boxes.length === 0) return null;
  return (
    <>
      {props.boxes.map((box) => (
        <div
          key={`${props.pulseKey}:${Math.round(box.left)}:${Math.round(box.top)}:${Math.round(box.width)}:${Math.round(box.height)}`}
          className="mark-pulse"
          data-kind={props.kind}
          data-variant={props.variant}
          aria-hidden="true"
          style={{
            left: `${box.left - props.offsetLeft}px`,
            top: `${box.top - props.offsetTop}px`,
            width: `${box.width}px`,
            height: `${box.height}px`,
          }}
        />
      ))}
    </>
  );
}

function MarksLayerContent(props: {
  readonly clusters: readonly MarkCluster[];
  readonly pulseBoxes: readonly PositionedBox[];
  readonly pulseItem: MarkItem | undefined;
  readonly pulseKey: string;
  readonly activeId: string | null;
  readonly hoveredId?: string | null;
  readonly openPickerKey: string | null;
  readonly offsetLeft?: number;
  readonly offsetTop?: number;
  readonly keyForId?: (id: string) => string;
  readonly onActivate: (cluster: MarkCluster, btn: HTMLButtonElement) => void;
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
        const pickerOpen = props.openPickerKey === cluster.key;
        return (
          <ClusterMarkFrame
            key={keyId}
            keyId={keyId}
            cluster={cluster}
            active={active}
            hovered={hovered}
            pickerOpen={pickerOpen}
            offsetLeft={offsetLeft}
            offsetTop={offsetTop}
            onActivate={props.onActivate}
            onHoverItem={props.onHoverItem}
          />
        );
      })}
      {props.pulseItem && (
        <PulseBoxes
          boxes={props.pulseBoxes}
          pulseKey={props.pulseKey}
          kind={props.pulseItem.anchor.kind}
          variant={props.pulseItem.variant}
          offsetLeft={offsetLeft}
          offsetTop={offsetTop}
        />
      )}
    </>
  );
}

function computePickerPosition(
  anchorRect: OpenPickerState["anchorRect"],
  itemCount: number,
): { readonly left: number; readonly top: number } {
  const pickerWidth = 264;
  const estimatedHeight = Math.min(300, 34 + itemCount * 42);
  const vw = typeof window === "undefined" ? 1280 : window.innerWidth;
  const vh = typeof window === "undefined" ? 800 : window.innerHeight;
  const pad = 8;
  const left = Math.round(
    Math.max(
      pad,
      Math.min(vw - pickerWidth - pad, anchorRect.right - pickerWidth),
    ),
  );
  const below = anchorRect.bottom + 6;
  const fitsBelow = below + estimatedHeight <= vh - pad;
  const top = Math.round(
    fitsBelow ? below : Math.max(pad, anchorRect.top - estimatedHeight - 6),
  );
  return { left, top };
}

function ClusterPicker(props: {
  readonly cluster: MarkCluster;
  readonly anchorRect: OpenPickerState["anchorRect"];
  readonly onSelect: (itemType: "note" | "thread", id: string) => void;
  readonly onHoverItem?: (id: string | null) => void;
  readonly onClose: () => void;
}): ReactElement {
  const { cluster, anchorRect, onSelect, onHoverItem, onClose } = props;
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const pos = computePickerPosition(anchorRect, cluster.items.length);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (ev: globalThis.PointerEvent): void => {
      const path = ev.composedPath();
      if (pickerRef.current && path.includes(pickerRef.current)) return;
      onClose();
    };
    const onScroll = (): void => onClose();
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onScroll, {
      passive: true,
      capture: true,
    });
    return (): void => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [onClose]);

  return (
    <div
      ref={pickerRef}
      className="mark-group-picker"
      role="menu"
      aria-label={`${cluster.items.length} comments`}
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="mark-group-picker-hd">
        {cluster.items.length} comments
      </div>
      <div className="mark-group-picker-list">
        {cluster.items.map((item) => (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            className="mark-group-picker-row"
            data-variant={item.variant}
            data-unread={item.isUnread ? "true" : undefined}
            onMouseEnter={() => onHoverItem?.(item.id)}
            onMouseLeave={() => onHoverItem?.(null)}
            onClick={(e) => {
              e.stopPropagation();
              onClose();
              onSelect(item.itemType, item.id);
            }}
          >
            <span className="mark-picker-dot" aria-hidden="true" />
            <span className="mark-picker-text">{item.preview}</span>
            <span className="mark-picker-tag">{item.statusTag}</span>
          </button>
        ))}
      </div>
    </div>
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
  readonly pulseBoxes: PositionedBox[];
}

function partitionDocGroups(
  docMarks: readonly MarkCluster[],
  docPulses: readonly PositionedBox[],
): {
  readonly windowMarks: MarkCluster[];
  readonly windowPulses: PositionedBox[];
  readonly containerGroups: ContainerMarkGroup[];
} {
  const windowMarks: MarkCluster[] = [];
  const windowPulses: PositionedBox[] = [];
  const byContainer = new Map<Element, ContainerMarkGroup>();
  const ensureGroup = (container: Element): ContainerMarkGroup => {
    const existing = byContainer.get(container);
    if (existing) return existing;
    const created: ContainerMarkGroup = {
      container,
      clusters: [],
      pulseBoxes: [],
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
  for (const box of docPulses) {
    if (box.scrollContainer) {
      ensureGroup(box.scrollContainer).pulseBoxes.push(box);
    } else {
      windowPulses.push(box);
    }
  }
  return {
    windowMarks,
    windowPulses,
    containerGroups: Array.from(byContainer.values()),
  };
}

function ScrollSyncedGroup(props: {
  readonly container: Element;
  readonly viewport: MarkViewport;
  readonly clusters: readonly MarkCluster[];
  readonly pulseBoxes: readonly PositionedBox[];
  readonly pulseItem: MarkItem | undefined;
  readonly pulseKey: string;
  readonly activeId: string | null;
  readonly hoveredId?: string | null;
  readonly openPickerKey: string | null;
  readonly keyForId?: (id: string) => string;
  readonly onActivate: (cluster: MarkCluster, btn: HTMLButtonElement) => void;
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
            pulseBoxes={props.pulseBoxes}
            pulseItem={props.pulseItem}
            pulseKey={props.pulseKey}
            activeId={props.activeId}
            hoveredId={props.hoveredId}
            openPickerKey={props.openPickerKey}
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
  readonly pulseBoxes: readonly PositionedBox[];
  readonly pulseItem: MarkItem | undefined;
  readonly pulseKey: string;
  readonly activeId: string | null;
  readonly hoveredId?: string | null;
  readonly openPickerKey: string | null;
  readonly keyForId?: (id: string) => string;
  readonly onActivate: (cluster: MarkCluster, btn: HTMLButtonElement) => void;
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
            pulseBoxes={props.pulseBoxes}
            pulseItem={props.pulseItem}
            pulseKey={props.pulseKey}
            activeId={props.activeId}
            hoveredId={props.hoveredId}
            openPickerKey={props.openPickerKey}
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

function resolvePulseLayer(
  items: readonly MarkItem[],
  pulsedMark: PulsedMarkState | null | undefined,
  viewport: { readonly scrollX: number; readonly scrollY: number },
): {
  readonly item: MarkItem | undefined;
  readonly pulseKey: string;
  readonly docPulses: PositionedBox[];
  readonly fixedPulses: PositionedBox[];
} {
  if (!pulsedMark) {
    return { item: undefined, pulseKey: "", docPulses: [], fixedPulses: [] };
  }
  const item = items.find((entry) => entry.id === pulsedMark.id);
  const boxes = resolvePulseBoxes(item, viewport);
  return {
    item,
    pulseKey: `pulse:${pulsedMark.id}:${pulsedMark.seq}`,
    docPulses: boxes.filter((b) => !b.fixed),
    fixedPulses: boxes.filter((b) => b.fixed),
  };
}

function readWindowStickyTop(viewport: MarkViewport): number {
  let maxBottom = 0;
  for (const bar of viewport.stickyBars) {
    maxBottom = Math.max(maxBottom, bar.bottom);
  }
  return maxBottom;
}

function resolveActivePickerCluster(
  layout: ReturnType<typeof computeMarksLayout>,
  openPicker: OpenPickerState | null,
): MarkCluster | undefined {
  if (!openPicker) return undefined;
  return [...layout.docMarks, ...layout.fixedMarks].find(
    (c) => c.key === openPicker.clusterKey && c.items.length > 1,
  );
}

function toggleClusterPicker(
  prev: OpenPickerState | null,
  cluster: MarkCluster,
  btn: HTMLButtonElement,
): OpenPickerState | null {
  if (prev?.clusterKey === cluster.key) return null;
  const rect = btn.getBoundingClientRect();
  return {
    clusterKey: cluster.key,
    anchorRect: {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
    },
  };
}

function ActivePinsLayer(props: {
  readonly layerProps: PinsLayerProps;
  readonly items: readonly MarkItem[];
  readonly openPicker: OpenPickerState | null;
  readonly setOpenPicker: (
    next:
      | OpenPickerState
      | null
      | ((prev: OpenPickerState | null) => OpenPickerState | null),
  ) => void;
}): ReactElement {
  const { layerProps, items, openPicker, setOpenPicker } = props;
  const viewport = readMarkViewport(layerProps.safeBottom);
  const layout = computeMarksLayout(items, viewport);
  const pulse = resolvePulseLayer(items, layerProps.pulsedMark, viewport);
  const docGroups = partitionDocGroups(layout.docMarks, pulse.docPulses);
  const hasFixed = layout.fixedMarks.length + pulse.fixedPulses.length > 0;
  const windowStickyTop = readWindowStickyTop(viewport);
  const useWindowStickyClip =
    windowStickyTop > 0 &&
    supportsScrollTimeline() &&
    docGroups.windowMarks.length + docGroups.windowPulses.length > 0;

  const handleActivate = (
    cluster: MarkCluster,
    btn: HTMLButtonElement,
  ): void => {
    if (cluster.items.length <= 1) {
      setOpenPicker(null);
      layerProps.onSelect(
        cluster.primary.item.itemType,
        cluster.primary.item.id,
      );
      return;
    }
    setOpenPicker((prev) => toggleClusterPicker(prev, cluster, btn));
  };

  const activePickerCluster = resolveActivePickerCluster(layout, openPicker);
  const openPickerKey = activePickerCluster?.key ?? null;
  const shared = {
    pulseItem: pulse.item,
    pulseKey: pulse.pulseKey,
    activeId: layerProps.activeId,
    hoveredId: layerProps.hoveredId,
    openPickerKey,
    keyForId: layerProps.keyForId,
    onActivate: handleActivate,
    onHoverItem: layerProps.onHoverItem,
  };

  return (
    <>
      <div className="pins-layer">
        {!useWindowStickyClip && (
          <MarksLayerContent
            {...shared}
            clusters={docGroups.windowMarks}
            pulseBoxes={docGroups.windowPulses}
          />
        )}
        {docGroups.containerGroups.map((group) => (
          <ScrollSyncedGroup
            {...shared}
            key={scrollContainerKey(group.container)}
            container={group.container}
            viewport={viewport}
            clusters={group.clusters}
            pulseBoxes={group.pulseBoxes}
          />
        ))}
      </div>
      {useWindowStickyClip && (
        <WindowStickyClipGroup
          {...shared}
          stickyTop={windowStickyTop}
          clusters={docGroups.windowMarks}
          pulseBoxes={docGroups.windowPulses}
        />
      )}
      {hasFixed && (
        <div className="pins-fixed-layer">
          <MarksLayerContent
            {...shared}
            clusters={layout.fixedMarks}
            pulseBoxes={pulse.fixedPulses}
          />
        </div>
      )}
      {activePickerCluster && openPicker && (
        <ClusterPicker
          cluster={activePickerCluster}
          anchorRect={openPicker.anchorRect}
          onSelect={layerProps.onSelect}
          onHoverItem={layerProps.onHoverItem}
          onClose={() => setOpenPicker(null)}
        />
      )}
    </>
  );
}

export function PinsLayer(props: PinsLayerProps): ReactElement | null {
  const hostDrawerOpen = useHostDrawerOpen();
  const [openPicker, setOpenPicker] = useState<OpenPickerState | null>(null);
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
  });
  useStickyPinSync({
    enabled: active,
    notes: props.notes,
    threads: props.threads,
    safeBottom: props.safeBottom,
  });

  if (!active) return null;
  return (
    <ActivePinsLayer
      layerProps={props}
      items={items}
      openPicker={openPicker}
      setOpenPicker={setOpenPicker}
    />
  );
}
