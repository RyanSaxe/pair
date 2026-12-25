/** Shared inputs and geometry checks for the pointer listener pipelines. */
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import type { PaintedRange } from "../../highlights.ts";
import { findScrollContainer } from "../../store/reviewHelpers.ts";
import {
  buildElementAnchor,
  buildRegionAnchor,
  computeDragBox,
  type BoxRect,
} from "../../targeting/domTarget.ts";
import type {
  PointerPoint,
  PointerStore,
} from "../../targeting/pointerMachine.ts";

/** Shorter drags are treated as a slipped click, not a region. */
const MIN_REGION_DRAG_PX = 10;
const SCROLL_SLOP_PX = 4;

export interface PointerLifecycleOptions {
  readonly store: PointerStore;
  readonly hostElement: HTMLElement;
  readonly ignoreSelectors?: readonly string[];
  readonly commentEnabled: boolean;
  readonly pickMode: boolean;
  readonly captureMode: boolean;
  readonly allowShiftCapture: boolean;
  readonly selectionDisabled: boolean;
  readonly dismissOutsideEnabled: boolean;
  readonly guardClickUntilRef: { readonly current: number };
  readonly hitTestHighlight: (
    clientX: number,
    clientY: number,
  ) => PaintedRange | null;
  readonly onHitHighlight: (kind: "note" | "thread", id: string) => void;
  readonly onDismissOutside: () => void;
  readonly onSelectionCaptured: () => void;
  readonly onPickElement: (
    anchor: Anchor,
    rect: BoxRect,
    meta: { readonly captureCrop: boolean },
  ) => void;
  readonly onPickRegion: (info: {
    readonly anchor: Anchor;
    readonly rect: BoxRect;
    readonly mermaidSource?: string;
  }) => void;
  readonly onExitPick: () => void;
  readonly onExitCapture: () => void;
}

export interface PointerContext {
  readonly readOptions: () => PointerLifecycleOptions;
  readonly store: PointerStore;
  readonly hostElement: HTMLElement;
  /** Elements the page itself reacted to, which then keep their own clicks. */
  readonly reacted: WeakSet<Element>;
}

export const pointOf = (event: {
  readonly clientX: number;
  readonly clientY: number;
}): PointerPoint => ({ x: event.clientX, y: event.clientY });

export const distanceBetween = (a: PointerPoint, b: PointerPoint): number =>
  Math.hypot(a.x - b.x, a.y - b.y);

export const isHoverCapable = (pointerType: string): boolean =>
  pointerType !== "touch" && !window.matchMedia("(hover: none)").matches;

/** Where a press started, to tell a tap from the start of a scroll. */
export interface PressOrigin extends PointerPoint {
  readonly scrollY: number;
  readonly scrollContainer: HTMLElement | null;
  readonly containerScrollTop: number;
  scrolled: boolean;
}

export function capturePressOrigin(event: PointerEvent): PressOrigin {
  const el = event.target instanceof Element ? event.target : null;
  const scrollContainer = findScrollContainer(el);
  return {
    ...pointOf(event),
    scrollY: window.scrollY,
    scrollContainer,
    containerScrollTop: scrollContainer?.scrollTop ?? 0,
    scrolled: false,
  };
}

export function didScrollSince(origin: PressOrigin): boolean {
  const containerTop = origin.scrollContainer?.scrollTop ?? 0;
  return (
    origin.scrolled ||
    Math.abs(window.scrollY - origin.scrollY) >= SCROLL_SLOP_PX ||
    Math.abs(containerTop - origin.containerScrollTop) >= SCROLL_SLOP_PX
  );
}

export function pickElement(
  target: Element,
  opts: PointerLifecycleOptions,
): void {
  const { anchor, rect, captureCrop } = buildElementAnchor(target);
  opts.onPickElement(anchor, rect, { captureCrop });
}

export function pickRegion(
  origin: PointerPoint,
  end: PointerPoint,
  opts: PointerLifecycleOptions,
): void {
  const rect = computeDragBox(origin, end);
  const { anchor, mermaidSource } = buildRegionAnchor(
    rect,
    opts.hostElement,
    opts.ignoreSelectors,
  );
  opts.onPickRegion({ anchor, rect, mermaidSource });
}

export const isRegionDrag = (origin: PointerPoint, end: PointerPoint) =>
  distanceBetween(origin, end) >= MIN_REGION_DRAG_PX;
