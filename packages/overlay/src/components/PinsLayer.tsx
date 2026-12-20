/**
 * Renders direct in-place comment marks (soft element/card frames with quiet
 * edge hit zones and thin rounded region frames), uniform top-right corner
 * unnumbered speech-bubble triggers, and 650ms Shadow DOM focus pulses on jump
 * — with zero text-anchored floating icons and zero host-page DOM mutations.
 */
import type { MouseEvent, PointerEvent, ReactElement } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MessageSquare } from "lucide-react";
import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";
import { useStickyPinSync } from "../hooks/useStickyPinSync.ts";
import { useViewportTick } from "../hooks/useViewportTick.ts";
import {
  collectMarkItems,
  computeMarksLayout,
  readMarkViewport,
  resolvePulseBoxes,
  type MarkItem,
  type PositionedBox,
  type PositionedMark,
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

function handleMarkPointerDown(
  event: PointerEvent<HTMLElement>,
  item: MarkItem,
  onSelect: (itemType: "note" | "thread", id: string) => void,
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
    onSelect(item.itemType, item.id);
  };
  const onCancel = (ev: globalThis.PointerEvent): void => {
    if (ev.pointerId !== pointerId) return;
    cleanup();
  };
  window.addEventListener("pointerup", onUp, true);
  window.addEventListener("pointercancel", onCancel, true);
}

function handleMarkKeyboardClick(
  event: MouseEvent<HTMLButtonElement>,
  item: MarkItem,
  onSelect: (itemType: "note" | "thread", id: string) => void,
): void {
  if (event.detail !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  onSelect(item.itemType, item.id);
}

function CornerTrigger(props: {
  readonly entry: PositionedMark;
  readonly active: boolean;
  readonly hovered: boolean;
  readonly onSelect: (itemType: "note" | "thread", id: string) => void;
  readonly onHoverItem?: (id: string | null) => void;
}): ReactElement {
  const { entry, active, hovered, onSelect, onHoverItem } = props;
  const { item, box, corner } = entry;
  return (
    <button
      type="button"
      className="mark-corner-trigger"
      data-corner-id={item.id}
      data-kind={item.anchor.kind}
      data-variant={item.variant}
      data-unread={item.isUnread ? "true" : undefined}
      data-active={active ? "true" : undefined}
      data-hovered={hovered ? "true" : undefined}
      aria-label={item.label}
      style={{
        left: `${corner.left - box.left}px`,
        top: `${corner.top - box.top}px`,
      }}
      onPointerDown={(e) => handleMarkPointerDown(e, item, onSelect)}
      onClick={(e) => handleMarkKeyboardClick(e, item, onSelect)}
      onMouseEnter={() => onHoverItem?.(item.id)}
      onMouseLeave={() => onHoverItem?.(null)}
    >
      <MessageSquare size={13} aria-hidden="true" />
      {item.isUnread && <span className="mark-dot" aria-hidden="true" />}
    </button>
  );
}

function ElementMark(props: {
  readonly entry: PositionedMark;
  readonly active: boolean;
  readonly hovered: boolean;
  readonly keyId: string;
  readonly onSelect: (itemType: "note" | "thread", id: string) => void;
  readonly onHoverItem?: (id: string | null) => void;
}): ReactElement {
  const { entry, active, hovered, onSelect, onHoverItem } = props;
  const { item, box, compact } = entry;
  const edgeHandlers = {
    onPointerDown: (e: PointerEvent<HTMLButtonElement>): void =>
      handleMarkPointerDown(e, item, onSelect),
    onClick: (e: MouseEvent<HTMLButtonElement>): void =>
      handleMarkKeyboardClick(e, item, onSelect),
    onMouseEnter: (): void => onHoverItem?.(item.id),
    onMouseLeave: (): void => onHoverItem?.(null),
  };

  return (
    <div
      key={props.keyId}
      className="mark-frame mark-element"
      data-mark-id={item.id}
      data-kind="element"
      data-variant={item.variant}
      data-compact={compact ? "true" : undefined}
      data-active={active ? "true" : undefined}
      data-hovered={hovered ? "true" : undefined}
      style={{
        left: `${box.left}px`,
        top: `${box.top}px`,
        width: `${box.width}px`,
        height: `${box.height}px`,
      }}
    >
      <button
        type="button"
        className="mark-edge mark-edge-top"
        aria-label={item.label}
        tabIndex={-1}
        {...edgeHandlers}
      />
      <button
        type="button"
        className="mark-edge mark-edge-right"
        aria-label={item.label}
        tabIndex={-1}
        {...edgeHandlers}
      />
      <button
        type="button"
        className="mark-edge mark-edge-bottom"
        aria-label={item.label}
        tabIndex={-1}
        {...edgeHandlers}
      />
      <button
        type="button"
        className="mark-edge mark-edge-left"
        aria-label={item.label}
        tabIndex={-1}
        {...edgeHandlers}
      />
      <CornerTrigger
        entry={entry}
        active={active}
        hovered={hovered}
        onSelect={onSelect}
        onHoverItem={onHoverItem}
      />
    </div>
  );
}

function RegionMark(props: {
  readonly entry: PositionedMark;
  readonly active: boolean;
  readonly hovered: boolean;
  readonly keyId: string;
  readonly onSelect: (itemType: "note" | "thread", id: string) => void;
  readonly onHoverItem?: (id: string | null) => void;
}): ReactElement {
  const { entry, active, hovered, onSelect, onHoverItem } = props;
  const { item, box } = entry;
  const edgeHandlers = {
    onPointerDown: (e: PointerEvent<HTMLButtonElement>): void =>
      handleMarkPointerDown(e, item, onSelect),
    onClick: (e: MouseEvent<HTMLButtonElement>): void =>
      handleMarkKeyboardClick(e, item, onSelect),
    onMouseEnter: (): void => onHoverItem?.(item.id),
    onMouseLeave: (): void => onHoverItem?.(null),
  };
  return (
    <div
      key={props.keyId}
      className="mark-frame mark-region"
      data-mark-id={item.id}
      data-kind="region"
      data-variant={item.variant}
      data-active={active ? "true" : undefined}
      data-hovered={hovered ? "true" : undefined}
      style={{
        left: `${box.left}px`,
        top: `${box.top}px`,
        width: `${box.width}px`,
        height: `${box.height}px`,
      }}
    >
      <button
        type="button"
        className="mark-edge mark-edge-top"
        aria-label={item.label}
        tabIndex={-1}
        {...edgeHandlers}
      />
      <button
        type="button"
        className="mark-edge mark-edge-right"
        aria-label={item.label}
        tabIndex={-1}
        {...edgeHandlers}
      />
      <button
        type="button"
        className="mark-edge mark-edge-bottom"
        aria-label={item.label}
        tabIndex={-1}
        {...edgeHandlers}
      />
      <button
        type="button"
        className="mark-edge mark-edge-left"
        aria-label={item.label}
        tabIndex={-1}
        {...edgeHandlers}
      />
      <CornerTrigger
        entry={entry}
        active={active}
        hovered={hovered}
        onSelect={onSelect}
        onHoverItem={onHoverItem}
      />
    </div>
  );
}

function PulseBoxes(props: {
  readonly boxes: readonly PositionedBox[];
  readonly pulseKey: string;
  readonly kind: MarkItem["anchor"]["kind"];
  readonly variant: MarkItem["variant"];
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
            left: `${box.left}px`,
            top: `${box.top}px`,
            width: `${box.width}px`,
            height: `${box.height}px`,
          }}
        />
      ))}
    </>
  );
}

function MarksGroup(props: {
  readonly marks: readonly PositionedMark[];
  readonly activeId: string | null;
  readonly hoveredId?: string | null;
  readonly keyForId?: (id: string) => string;
  readonly onSelect: (itemType: "note" | "thread", id: string) => void;
  readonly onHoverItem?: (id: string | null) => void;
}): ReactElement {
  return (
    <>
      {props.marks.map((entry) => {
        const keyId = props.keyForId
          ? props.keyForId(entry.item.id)
          : entry.item.id;
        const active = props.activeId === entry.item.id;
        const hovered = props.hoveredId === entry.item.id;
        if (entry.item.anchor.kind === "region") {
          return (
            <RegionMark
              key={keyId}
              keyId={keyId}
              entry={entry}
              active={active}
              hovered={hovered}
              onSelect={props.onSelect}
              onHoverItem={props.onHoverItem}
            />
          );
        }
        return (
          <ElementMark
            key={keyId}
            keyId={keyId}
            entry={entry}
            active={active}
            hovered={hovered}
            onSelect={props.onSelect}
            onHoverItem={props.onHoverItem}
          />
        );
      })}
    </>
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

function MarksLayerContent(props: {
  readonly marks: readonly PositionedMark[];
  readonly pulseBoxes: readonly PositionedBox[];
  readonly pulseItem: MarkItem | undefined;
  readonly pulseKey: string;
  readonly activeId: string | null;
  readonly hoveredId?: string | null;
  readonly keyForId?: (id: string) => string;
  readonly onSelect: (itemType: "note" | "thread", id: string) => void;
  readonly onHoverItem?: (id: string | null) => void;
}): ReactElement {
  return (
    <>
      <MarksGroup
        marks={props.marks}
        activeId={props.activeId}
        hoveredId={props.hoveredId}
        keyForId={props.keyForId}
        onSelect={props.onSelect}
        onHoverItem={props.onHoverItem}
      />
      {props.pulseItem && (
        <PulseBoxes
          boxes={props.pulseBoxes}
          pulseKey={props.pulseKey}
          kind={props.pulseItem.anchor.kind}
          variant={props.pulseItem.variant}
        />
      )}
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
  readonly marks: PositionedMark[];
  readonly pulseBoxes: PositionedBox[];
}

function partitionDocGroups(
  docMarks: readonly PositionedMark[],
  docPulses: readonly PositionedBox[],
): {
  readonly windowMarks: PositionedMark[];
  readonly windowPulses: PositionedBox[];
  readonly containerGroups: ContainerMarkGroup[];
} {
  const windowMarks: PositionedMark[] = [];
  const windowPulses: PositionedBox[] = [];
  const byContainer = new Map<Element, ContainerMarkGroup>();
  const ensureGroup = (container: Element): ContainerMarkGroup => {
    const existing = byContainer.get(container);
    if (existing) return existing;
    const created: ContainerMarkGroup = {
      container,
      marks: [],
      pulseBoxes: [],
    };
    byContainer.set(container, created);
    return created;
  };
  for (const mark of docMarks) {
    if (mark.scrollContainer) {
      ensureGroup(mark.scrollContainer).marks.push(mark);
    } else {
      windowMarks.push(mark);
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
  readonly marks: readonly PositionedMark[];
  readonly pulseBoxes: readonly PositionedBox[];
  readonly pulseItem: MarkItem | undefined;
  readonly pulseKey: string;
  readonly activeId: string | null;
  readonly hoveredId?: string | null;
  readonly keyForId?: (id: string) => string;
  readonly onSelect: (itemType: "note" | "thread", id: string) => void;
  readonly onHoverItem?: (id: string | null) => void;
}): ReactElement {
  const groupRef = useRef<HTMLDivElement | null>(null);
  const baseRef = useRef({
    left: props.container.scrollLeft,
    top: props.container.scrollTop,
  });

  useLayoutEffect(() => {
    baseRef.current = {
      left: props.container.scrollLeft,
      top: props.container.scrollTop,
    };
    const el = groupRef.current;
    if (el) el.style.transform = "translate3d(0px, 0px, 0)";
  });

  useEffect(() => {
    const container = props.container;
    const sync = (): void => {
      const el = groupRef.current;
      if (!el) return;
      const dx = baseRef.current.left - container.scrollLeft;
      const dy = baseRef.current.top - container.scrollTop;
      el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    };
    container.addEventListener("scroll", sync, { passive: true });
    return (): void => {
      container.removeEventListener("scroll", sync);
    };
  }, [props.container]);

  return (
    <div ref={groupRef} className="pins-scroll-group">
      <MarksLayerContent
        marks={props.marks}
        pulseBoxes={props.pulseBoxes}
        pulseItem={props.pulseItem}
        pulseKey={props.pulseKey}
        activeId={props.activeId}
        hoveredId={props.hoveredId}
        keyForId={props.keyForId}
        onSelect={props.onSelect}
        onHoverItem={props.onHoverItem}
      />
    </div>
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
  });
  useStickyPinSync({
    enabled: active,
    notes: props.notes,
    threads: props.threads,
    safeBottom: props.safeBottom,
  });

  if (!active) return null;

  const viewport = readMarkViewport(props.safeBottom);
  const layout = computeMarksLayout(items, viewport);
  const pulse = resolvePulseLayer(items, props.pulsedMark, viewport);
  const docGroups = partitionDocGroups(layout.docMarks, pulse.docPulses);
  const hasFixed = layout.fixedMarks.length + pulse.fixedPulses.length > 0;

  return (
    <>
      <div className="pins-layer">
        <MarksLayerContent
          marks={docGroups.windowMarks}
          pulseBoxes={docGroups.windowPulses}
          pulseItem={pulse.item}
          pulseKey={pulse.pulseKey}
          activeId={props.activeId}
          hoveredId={props.hoveredId}
          keyForId={props.keyForId}
          onSelect={props.onSelect}
          onHoverItem={props.onHoverItem}
        />
        {docGroups.containerGroups.map((group) => (
          <ScrollSyncedGroup
            key={scrollContainerKey(group.container)}
            container={group.container}
            marks={group.marks}
            pulseBoxes={group.pulseBoxes}
            pulseItem={pulse.item}
            pulseKey={pulse.pulseKey}
            activeId={props.activeId}
            hoveredId={props.hoveredId}
            keyForId={props.keyForId}
            onSelect={props.onSelect}
            onHoverItem={props.onHoverItem}
          />
        ))}
      </div>
      {hasFixed && (
        <div className="pins-fixed-layer">
          <MarksLayerContent
            marks={layout.fixedMarks}
            pulseBoxes={pulse.fixedPulses}
            pulseItem={pulse.item}
            pulseKey={pulse.pulseKey}
            activeId={props.activeId}
            hoveredId={props.hoveredId}
            keyForId={props.keyForId}
            onSelect={props.onSelect}
            onHoverItem={props.onHoverItem}
          />
        </div>
      )}
    </>
  );
}
