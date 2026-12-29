/**
 * Pure zero-effect UI renderer for borderless-at-rest comment marks,
 * speech-bubble corner triggers showing comment counts, and compositor-locked
 * inner-scroll clipping — with zero host-page DOM mutations.
 */
import {
  useRef,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
} from "react";
import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";
import {
  MOTION_FOLD_EXIT_MS,
  useFoldPresence,
} from "../hooks/surfaceMotion.ts";
import { useScrollContainerSync } from "../hooks/useDomPrimitives.ts";
import { usePinClusterPresence } from "../hooks/usePinLifecycle.ts";
import { useHostDrawerOpen } from "../hostBridge.ts";
import { usePinEngineTick } from "./pinEngine.ts";
import {
  computeScrollClipRect,
  readMarkViewport,
  type MarkItem,
  type MarkViewport,
  collectMarkItems,
  computeMarksLayout,
  type MarkCluster,
} from "./markGeometry.ts";
import type { PinEngine } from "./pinEngine.ts";

interface PinsLayerProps {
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

function swallowTrailingPinClick(): void {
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
  readonly routeKey: string;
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
  const [primary] = cluster.items;
  const count = cluster.items.length;
  const ariaLabel =
    count > 1
      ? `${count} comments on ${primary.label.replace(/^Comment on /, "")}`
      : primary.label;
  return (
    <button
      type="button"
      className="mark-corner-trigger ov-glyph"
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
      <span className="mark-bubble-count ov-num" aria-hidden="true">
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
  const entries = usePinClusterPresence({
    clusters: props.clusters,
    routeKey: props.routeKey,
    keyForId: props.keyForId,
  });
  return (
    <>
      {entries.map(({ key, cluster, phase }) => {
        const [primary] = cluster.items;
        const exiting = phase === "exiting";
        const active =
          !exiting && cluster.items.some((item) => item.id === props.activeId);
        const hovered =
          !exiting && cluster.items.some((item) => item.id === props.hoveredId);
        const kind = primary.anchor.kind === "region" ? "region" : "element";
        return (
          <div
            key={key}
            className={`mark-frame mark-${kind}`}
            data-mark-id={primary.id}
            data-mark-ids={
              cluster.items.length > 1
                ? cluster.items.map((i) => i.id).join(",")
                : undefined
            }
            data-kind={kind}
            data-variant={cluster.variant}
            data-pin-phase={phase}
            data-compact={cluster.compact ? "true" : undefined}
            data-active={active ? "true" : undefined}
            data-hovered={hovered ? "true" : undefined}
            aria-hidden={exiting || undefined}
            inert={exiting || undefined}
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

/** Clips marks to a scroller and moves them with it on the compositor. */
function ScrollClip(
  props: MarksSharedProps & {
    readonly source: Element | null;
    readonly className: string;
    readonly style: CSSProperties;
    readonly fadeOnFallback: boolean;
    readonly clusters: readonly MarkCluster[];
    readonly offsetLeft: number;
    readonly offsetTop: number;
  },
): ReactElement {
  const { source, className, style, fadeOnFallback, ...marks } = props;
  const clipRef = useRef<HTMLDivElement | null>(null);
  const groupYRef = useRef<HTMLDivElement | null>(null);
  const groupXRef = useRef<HTMLDivElement | null>(null);
  useScrollContainerSync({
    source,
    clipRef,
    groupYRef,
    groupXRef,
    fadeOnFallback,
  });
  return (
    <div ref={clipRef} className={className} style={style}>
      <div ref={groupYRef} className="pins-scroll-group">
        <div ref={groupXRef} className="pins-scroll-group-x">
          <MarksLayerContent {...marks} />
        </div>
      </div>
    </div>
  );
}

function ContainerMarks(
  props: MarksSharedProps & {
    readonly container: Element;
    readonly viewport: MarkViewport;
    readonly clusters: readonly MarkCluster[];
  },
): ReactElement {
  const { container, viewport, ...marks } = props;
  const clip = computeScrollClipRect(container, viewport.stickyBars);
  const left = clip.left + viewport.scrollX;
  const top = clip.top + viewport.scrollY;
  return (
    <ScrollClip
      {...marks}
      source={container}
      className="pins-scroll-clip"
      style={{ left, top, width: clip.width, height: clip.height }}
      fadeOnFallback
      offsetLeft={left - container.scrollLeft}
      offsetTop={top - container.scrollTop}
    />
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
  const windowMarks = layout.docMarks.get(null) ?? [];
  const stickyTop = Math.max(0, ...viewport.stickyBars.map((b) => b.bottom));
  const clipUnderSticky = stickyTop > 0 && windowMarks.length > 0;
  const onActivate = (cluster: MarkCluster): void => {
    const { items: marked } = cluster;
    if (marked.length > 1 && layerProps.onOpenGroup) {
      layerProps.onOpenGroup(marked.map((item) => item.id));
    } else {
      layerProps.onSelect(marked[0].itemType, marked[0].id);
    }
  };
  const shared: MarksSharedProps = {
    activeId: layerProps.activeId,
    hoveredId: layerProps.hoveredId,
    routeKey: `${layerProps.currentRoute ?? ""}\0${layerProps.artifactId ?? ""}`,
    keyForId: layerProps.keyForId,
    onActivate,
    onHoverItem: layerProps.onHoverItem,
  };
  return (
    <>
      <div className="pins-layer">
        {!clipUnderSticky && (
          <MarksLayerContent {...shared} clusters={windowMarks} />
        )}
        {[...layout.docMarks].map(
          ([container, clusters]) =>
            container && (
              <ContainerMarks
                {...shared}
                key={scrollContainerKey(container)}
                container={container}
                viewport={viewport}
                clusters={clusters}
              />
            ),
        )}
      </div>
      {clipUnderSticky && (
        <ScrollClip
          {...shared}
          source={document.scrollingElement ?? document.documentElement}
          className="pins-window-clip"
          style={{ top: stickyTop }}
          fadeOnFallback={false}
          clusters={windowMarks}
          offsetLeft={0}
          offsetTop={stickyTop}
        />
      )}
      <div className="pins-fixed-layer">
        <MarksLayerContent {...shared} clusters={layout.fixedMarks} />
      </div>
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
  const visible = !props.hidden && !hostDrawerOpen;
  const presence = useFoldPresence(
    visible && items.length > 0 ? true : null,
    MOTION_FOLD_EXIT_MS,
  );
  if (!visible || !presence.mounted) return null;
  return <ActivePinsLayer layerProps={props} items={items} />;
}
