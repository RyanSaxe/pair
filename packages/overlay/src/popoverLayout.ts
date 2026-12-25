/** Popover placement across desktop and mobile. */
import type { CSSProperties } from "react";
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import {
  computeDesktopDockPanelStyle,
  fitFixedPanelSize,
} from "./dock/dockAnchor.ts";
import {
  edgeOfSlot,
  type DockSlot,
  type SafeInsets,
} from "./dock/dockGeometry.ts";
import type { SurfaceSize } from "./hooks/surfaceInteraction.ts";
import { anchorOfTarget, resolveTargetRect } from "./popoverAnchor.ts";
import type { PopoverTarget } from "./store/reviewHelpers.ts";
import type { BoxRect } from "./targeting/domTarget.ts";
import { readViewportSize, readVisualViewport } from "./viewport.ts";

type DesktopPlacementSide = "above" | "below";

interface PopoverPlacement {
  desktopSide?: DesktopPlacementSide;
  dockSlot?: DockSlot;
  dockFolded?: boolean;
  dockSafe?: SafeInsets;
  currentRoute?: string;
  artifactId?: string;
  wide?: boolean;
  size?: SurfaceSize;
}

interface PopoverMeta {
  mode: "note" | "ask";
  anchor: Anchor;
  title: string;
  placeholder: string;
  submitLabel: string;
}

export interface LockedDesktopLayout {
  idKey: string;
  fingerprint: string;
  anchorDocLeft: number;
  anchorDocTop: number;
  anchorHeight: number;
  side: DesktopPlacementSide;
  style: CSSProperties;
}

interface LockedLayoutInput extends PopoverPlacement {
  target: PopoverTarget;
  idKey: string;
  wide: boolean;
}

const HIDDEN_SAFE_BOTTOM = 112;

const VIEWPORT_PAD = 12;

function minCardHeight(target: PopoverTarget, size?: SurfaceSize): number {
  if (size?.height) return size.height;
  return Math.min(
    target.kind === "thread" ? 380 : 220,
    Math.max(180, readViewportSize().height - 96),
  );
}

function sideDockClearance(
  dockSlot: DockSlot,
  side: "left" | "right",
  dockFolded: boolean,
): number {
  if (edgeOfSlot(dockSlot) !== side) return 12;
  return dockFolded ? 56 : 68;
}

export function popoverMeta(target: PopoverTarget): PopoverMeta {
  if (target.kind === "new") {
    const isAsk = target.mode === "ask";
    return {
      mode: target.mode,
      anchor: target.anchor,
      title: isAsk ? "Ask" : "Note",
      placeholder: isAsk ? "Ask the agent…" : "Write a note…",
      submitLabel: isAsk ? "Ask" : "Add note",
    };
  }
  if (target.kind === "thread") {
    return {
      mode: "ask",
      anchor: target.thread.anchor,
      title: `Thread ${target.number}`,
      placeholder: "Reply…",
      submitLabel: "Reply",
    };
  }
  return {
    mode: "note",
    anchor: target.note.anchor,
    title: target.note.draft
      ? `Draft ${target.number}`
      : `Note ${target.number}`,
    placeholder: "Edit note…",
    submitLabel: "Save",
  };
}

function verticalSpaceAround(rect: BoxRect): { above: number; below: number } {
  const maxBottom = Math.max(220, readViewportSize().height - 76);
  return {
    above: Math.max(0, rect.top - 22),
    below: Math.max(0, maxBottom - (rect.top + rect.height + 10)),
  };
}

function pickDesktopSide(
  target: PopoverTarget,
  rawRect: BoxRect,
  size?: SurfaceSize,
): DesktopPlacementSide {
  const estHeight =
    size?.height ??
    (target.kind === "thread"
      ? Math.min(460, 220 + target.thread.messages.length * 76)
      : 220);
  const { above, below } = verticalSpaceAround(rawRect);
  return below >= estHeight ||
    below >= above ||
    above < minCardHeight(target, size)
    ? "below"
    : "above";
}

function desktopPopoverWidth(
  target: PopoverTarget,
  placement: PopoverPlacement,
): number {
  if (placement.size?.width) return placement.size.width;
  const maxW = Math.max(260, readViewportSize().width - 24);
  if (target.kind === "thread") {
    return Math.min(placement.wide ? 540 : 460, maxW);
  }
  return Math.min(376, maxW);
}

function resolveBelowTop(
  target: PopoverTarget,
  rawRect: BoxRect,
  limits: { maxBottom: number; minH: number },
): number {
  const preferred = rawRect.top + rawRect.height + 10;
  if (preferred + limits.minH <= limits.maxBottom) {
    return Math.max(12, preferred);
  }
  const pinBelow = Math.max(12, rawRect.top + 36);
  if (
    anchorOfTarget(target).kind !== "text" &&
    rawRect.height > 120 &&
    pinBelow + limits.minH <= limits.maxBottom
  ) {
    return pinBelow;
  }
  return Math.max(12, limits.maxBottom - limits.minH);
}

function desktopAnchoredStyle(
  target: PopoverTarget,
  rawRect: BoxRect,
  placement: PopoverPlacement & { side: DesktopPlacementSide },
): CSSProperties {
  const dockSlot = placement.dockSlot ?? "rm";
  const dockFolded = placement.dockFolded ?? false;
  const leftMargin = sideDockClearance(dockSlot, "left", dockFolded);
  const rightMargin = sideDockClearance(dockSlot, "right", dockFolded);
  const vp = readViewportSize();
  const width = desktopPopoverWidth(target, placement);
  const clampedLeft = Math.min(
    Math.max(leftMargin, rawRect.left),
    Math.max(leftMargin, vp.width - width - rightMargin),
    Math.max(VIEWPORT_PAD, vp.width - width - VIEWPORT_PAD),
  );
  const height = placement.size?.height;
  const minH = minCardHeight(target, placement.size);
  const maxHCap = height ?? Math.max(180, vp.height - 96);
  const base: CSSProperties = {
    position: "absolute",
    left: `${Math.round(clampedLeft + window.scrollX)}px`,
    width: `${width}px`,
    ...(height === undefined ? {} : { height: `${height}px` }),
  };
  if (placement.side === "above") {
    const maxHeight = Math.min(
      maxHCap,
      Math.max(minH, Math.round(rawRect.top - 22)),
    );
    const minBottomVp = Math.min(
      vp.height - (height === undefined ? 76 : VIEWPORT_PAD),
      12 + maxHeight,
    );
    const docBottomY = Math.round(
      Math.max(minBottomVp, rawRect.top - 10) + window.scrollY,
    );
    return {
      ...base,
      top: "auto",
      bottom: `${-docBottomY}px`,
      maxHeight: `${maxHeight}px`,
    };
  }
  const maxBottom = Math.max(220, vp.height - 76);
  const vpTop = resolveBelowTop(target, rawRect, { maxBottom, minH });
  return {
    ...base,
    top: `${Math.round(vpTop + window.scrollY)}px`,
    bottom: "auto",
    maxHeight: `${Math.min(maxHCap, Math.max(minH, Math.round(maxBottom - vpTop)))}px`,
  };
}

function buildPopoverStyle(
  target: PopoverTarget,
  placement: PopoverPlacement,
  rawRect: BoxRect | null,
): CSSProperties {
  if (readVisualViewport().surfaceMode === "sheet") return {};
  if (anchorOfTarget(target).kind === "page") {
    return computeDesktopDockPanelStyle({
      dockSlot: placement.dockSlot ?? "rm",
      dockFolded: placement.dockFolded ?? false,
      dockSafe: placement.dockSafe,
      defaultWidth: desktopPopoverWidth(target, {
        ...placement,
        size: undefined,
      }),
      maxHeightCap: target.kind === "thread" ? 640 : 520,
      size: placement.size,
    });
  }
  if (!rawRect) {
    const vp = readViewportSize();
    const width = desktopPopoverWidth(target, placement);
    return fitFixedPanelSize(
      {
        position: "fixed",
        left: `${Math.round(Math.max(12, (vp.width - width) / 2))}px`,
        bottom: `${HIDDEN_SAFE_BOTTOM}px`,
        top: "auto",
        width: `${width}px`,
        maxHeight: `${Math.max(minCardHeight(target), vp.height - HIDDEN_SAFE_BOTTOM - 16)}px`,
      },
      placement.size,
    );
  }
  return desktopAnchoredStyle(target, rawRect, {
    ...placement,
    side:
      placement.desktopSide ?? pickDesktopSide(target, rawRect, placement.size),
  });
}

function buildDesktopFingerprint(input: LockedLayoutInput): string {
  const vp = readViewportSize();
  return [
    input.idKey,
    input.wide ? 1 : 0,
    input.dockSlot ?? "",
    input.dockFolded ? 1 : 0,
    vp.width,
    vp.height,
    input.size?.width ?? "",
    input.size?.height ?? "",
  ].join("|");
}

function isLockedCurrent(
  prev: LockedDesktopLayout,
  anchorRect: BoxRect,
  fingerprint: string,
): boolean {
  return (
    prev.fingerprint === fingerprint &&
    Math.abs(prev.anchorDocLeft - (anchorRect.left + window.scrollX)) <= 2 &&
    Math.abs(prev.anchorDocTop - (anchorRect.top + window.scrollY)) <= 2 &&
    Math.abs(prev.anchorHeight - anchorRect.height) <= 2
  );
}

function resolveNextSide(
  input: LockedLayoutInput,
  prev: LockedDesktopLayout | null,
  anchorRect: BoxRect,
): DesktopPlacementSide {
  if (prev?.idKey === input.idKey) {
    const space = verticalSpaceAround(anchorRect);
    const shouldFlip =
      prev.side === "above" &&
      space.above < minCardHeight(input.target, input.size) &&
      space.below > space.above;
    if (!shouldFlip) return prev.side;
  }
  return pickDesktopSide(input.target, anchorRect, input.size);
}

export function resolveLockedPopoverLayout(
  input: LockedLayoutInput,
  prev: LockedDesktopLayout | null,
): { style: CSSProperties; nextLocked: LockedDesktopLayout | null } {
  const anchorRect = resolveTargetRect(
    input.target,
    input.currentRoute,
    input.artifactId,
  );
  if (readVisualViewport().surfaceMode === "sheet" || !anchorRect) {
    return {
      style: buildPopoverStyle(input.target, input, anchorRect),
      nextLocked: null,
    };
  }
  const fingerprint = buildDesktopFingerprint(input);
  if (prev && isLockedCurrent(prev, anchorRect, fingerprint)) {
    return { style: prev.style, nextLocked: prev };
  }
  const side = resolveNextSide(input, prev, anchorRect);
  const style = buildPopoverStyle(
    input.target,
    { ...input, desktopSide: side },
    anchorRect,
  );
  return {
    style,
    nextLocked: {
      idKey: input.idKey,
      fingerprint,
      anchorDocLeft: anchorRect.left + window.scrollX,
      anchorDocTop: anchorRect.top + window.scrollY,
      anchorHeight: anchorRect.height,
      side,
      style,
    },
  };
}
