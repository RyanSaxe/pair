/** Dock DOM reads and writes: anchored translate, frame seam, popup overlap. */
import type { RefObject } from "react";
import {
  resolveDockAnchorOffsets,
  type DockCoord,
  type DockEdgeFlush,
  type DockPlacement,
  type DockSize,
  type DockSlot,
  type DockTranslateOptions,
  type FrameSeamEdge,
  type FrameSeamSnapshot,
  type FrameSeamSnapTarget,
  type SafeInsets,
} from "../dock/dockGeometry.ts";
import type { DockState, DockStore } from "../dock/dockMachine.ts";
import {
  subscribeDocumentAttributes,
  subscribeHostMutations,
} from "../lib/hostObserver.ts";
import { isVisibleHostPopup } from "../overlayShortcuts.ts";
import type { LayoutBucket } from "../state/overlayPrefs.ts";
import { readLayoutViewportSize } from "../viewport.ts";
import { createFrameTask } from "./scheduling.ts";

const OVERLAP_POPUP_SELECTOR =
  '[role="listbox"], [role="menu"], [data-radix-popper-content-wrapper]';

export interface DockRuntimeContext {
  readonly dockRef: RefObject<HTMLDivElement | null>;
  readonly dockStore: DockStore;
  readonly state: DockState;
  readonly frameSelector?: string;
  readonly viewport: DockSize;
  readonly compact: boolean;
  readonly bucket: LayoutBucket;
  readonly allowVertical: boolean;
  readonly effectiveSlot: DockSlot;
  readonly placement: DockPlacement;
  readonly seamSnapshot: FrameSeamSnapshot | null;
  readonly seamTarget: FrameSeamSnapTarget | null;
  readonly attachedSeamEdge: FrameSeamEdge | null;
  readonly safe: SafeInsets;
  readonly size: DockSize;
  readonly coord: DockCoord;
  readonly edgeFlush: DockEdgeFlush;
  readonly morphKey: string;
  readonly hidden: boolean;
  readonly shieldActive: boolean;
  readonly onGuardPageClick?: (ms: number) => void;
}

export function writeAnchoredTranslate(
  el: HTMLDivElement,
  pos: {
    readonly x: number;
    readonly y: number;
    readonly rightOffset?: number;
    readonly bottomOffset?: number;
  },
): void {
  const { rightOffset, bottomOffset } = pos;
  el.style.left = rightOffset === undefined ? "0px" : "auto";
  el.style.right = rightOffset === undefined ? "auto" : `${rightOffset}px`;
  el.style.top = bottomOffset === undefined ? "0px" : "auto";
  el.style.bottom = bottomOffset === undefined ? "auto" : `${bottomOffset}px`;
  el.style.translate = `${rightOffset === undefined ? pos.x : 0}px ${bottomOffset === undefined ? pos.y : 0}px`;
}

export function applyDockTranslate(
  el: HTMLDivElement,
  opts: DockTranslateOptions,
): void {
  const { rightOffset, bottomOffset } = resolveDockAnchorOffsets(opts);
  writeAnchoredTranslate(el, {
    x: opts.coord.x,
    y: opts.coord.y,
    rightOffset,
    bottomOffset,
  });
}

const readVisibleColor = (val: string): string | null =>
  !val || val === "transparent" || val === "rgba(0, 0, 0, 0)" ? null : val;

const readBorderColor = (cs: CSSStyleDeclaration): string | null =>
  [
    [cs.borderRightWidth, cs.borderRightColor],
    [cs.borderLeftWidth, cs.borderLeftColor],
    [cs.borderTopWidth, cs.borderTopColor],
    [cs.borderBottomWidth, cs.borderBottomColor],
  ]
    .map(([width = "", color = ""]) =>
      parseFloat(width) > 0 ? readVisibleColor(color) : null,
    )
    .find(Boolean) ?? null;

function measureFrameElement(el: HTMLElement | null): FrameSeamSnapshot | null {
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const vp = readLayoutViewportSize();
  const cs = window.getComputedStyle(el);
  const left = Math.round(rect.left);
  const right = Math.round(rect.right);
  const top = Math.round(rect.top);
  const bottom = Math.round(rect.bottom);
  return {
    left,
    right,
    top,
    bottom,
    width: Math.round(rect.width),
    height: Math.round(rect.height),
    leftSpace: Math.max(0, left),
    rightSpace: Math.max(0, Math.round(vp.width - right)),
    topSpace: Math.max(0, top),
    bottomSpace: Math.max(0, Math.round(vp.height - bottom)),
    surfaceBg: readVisibleColor(cs.backgroundColor),
    surfaceBorder: readBorderColor(cs),
  };
}

function queryFrameElement(selector: string): HTMLElement | null {
  try {
    const el = document.querySelector(selector);
    return el instanceof HTMLElement ? el : null;
  } catch {
    return null;
  }
}

export function subscribeFrameSeam(
  frameSelector: string,
  onSnapshot: (snap: FrameSeamSnapshot | null) => void,
): () => void {
  let observedEl: HTMLElement | null = null;
  const { schedule, cancel } = createFrameTask(() => {
    const el = queryFrameElement(frameSelector);
    if (el !== observedEl) {
      resizeObserver.disconnect();
      observedEl = el;
      if (el) resizeObserver.observe(el);
    }
    onSnapshot(measureFrameElement(el));
  });
  const resizeObserver = new ResizeObserver(schedule);
  const unsubRoot = subscribeDocumentAttributes(
    ["style", "data-page-full", "data-edge-drag", "data-theme", "class"],
    schedule,
  );
  const unsubBody = subscribeHostMutations(schedule, {
    scope: "body",
    types: ["childList"],
    directTargetOnly: true,
  });
  schedule();
  window.addEventListener("resize", schedule, { passive: true });
  return (): void => {
    cancel();
    resizeObserver.disconnect();
    unsubRoot();
    unsubBody();
    window.removeEventListener("resize", schedule);
  };
}

const rectsIntersect = (a: DOMRect, b: DOMRect): boolean =>
  a.width > 0 &&
  a.height > 0 &&
  b.width > 0 &&
  b.height > 0 &&
  a.left < b.right &&
  a.right > b.left &&
  a.top < b.bottom &&
  a.bottom > b.top;

export function hasOverlappingHostPopup(dockEl: HTMLElement | null): boolean {
  if (!dockEl) return false;
  const dockRect = dockEl.getBoundingClientRect();
  const root = dockEl.getRootNode();
  const host = root instanceof ShadowRoot ? root.host : null;
  return Array.from(document.querySelectorAll(OVERLAP_POPUP_SELECTOR)).some(
    (popup) =>
      isVisibleHostPopup(
        popup,
        host instanceof HTMLElement ? host : undefined,
      ) && rectsIntersect(dockRect, popup.getBoundingClientRect()),
  );
}
