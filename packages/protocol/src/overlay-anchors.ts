import type { Anchor as ProtocolAnchor } from "./domain.ts";
import type { OverlayAnchor, PinOffset, RelBox } from "./overlay.ts";

export function applyPinOffsetToAnchor(
  anchor: OverlayAnchor,
  pinOffset: PinOffset,
): OverlayAnchor {
  if (anchor.kind === "element" || anchor.kind === "region") {
    return { ...anchor, pinOffset };
  }
  return anchor;
}

export function overlayAnchorToProtocol(
  anchor: OverlayAnchor,
  normalizeRoute?: (route: string | undefined) => string | undefined,
): ProtocolAnchor {
  const route = normalizeRoute ? normalizeRoute(anchor.route) : anchor.route;
  const shared = {
    ...(route ? { route } : {}),
    ...(anchor.pageId ? { pageId: anchor.pageId } : {}),
  };
  if (anchor.kind === "text") {
    return {
      type: "text",
      quote: anchor.quote,
      prefix: anchor.prefix,
      suffix: anchor.suffix,
      selector: anchor.selector,
      ...shared,
    };
  }
  if (anchor.kind === "element") {
    return { type: "element", selector: anchor.selector, ...shared };
  }
  if (anchor.kind === "region") {
    return {
      type: "region",
      selector: anchor.hostSelector,
      rect: {
        x: anchor.relBox.x,
        y: anchor.relBox.y,
        width: anchor.relBox.w,
        height: anchor.relBox.h,
        ...(typeof anchor.relBox.offsetY === "number"
          ? { offsetY: anchor.relBox.offsetY }
          : {}),
        ...(typeof anchor.relBox.pxHeight === "number"
          ? { pxHeight: anchor.relBox.pxHeight }
          : {}),
      },
      ...shared,
    };
  }
  return { type: "page", ...shared };
}

function protocolRectToRelBox(rect: ProtocolAnchor["rect"]): RelBox {
  const safe = rect ?? { x: 0, y: 0, width: 0, height: 0 };
  return {
    x: safe.x,
    y: safe.y,
    w: safe.width,
    h: safe.height,
    ...(typeof safe.offsetY === "number" ? { offsetY: safe.offsetY } : {}),
    ...(typeof safe.pxHeight === "number" ? { pxHeight: safe.pxHeight } : {}),
  };
}

function protocolAnchorShared(
  anchor: ProtocolAnchor,
  fallback?: { route?: string; pageId?: string },
  normalizeRoute?: (route: string | undefined) => string | undefined,
): { route?: string; pageId?: string } {
  const rawRoute = normalizeRoute ? normalizeRoute(anchor.route) : anchor.route;
  const route = rawRoute ?? fallback?.route;
  const pageId = anchor.pageId ?? fallback?.pageId;
  return {
    ...(route ? { route } : {}),
    ...(pageId ? { pageId } : {}),
  };
}

function protocolTextAnchorToOverlay(
  anchor: ProtocolAnchor,
  shared: { route?: string; pageId?: string },
): OverlayAnchor {
  return {
    kind: "text",
    quote: anchor.quote ?? "",
    prefix: anchor.prefix ?? "",
    suffix: anchor.suffix ?? "",
    occurrence: 0,
    selector: anchor.selector ?? "",
    ...shared,
  };
}

export function protocolAnchorToOverlay(
  anchor: ProtocolAnchor,
  fallback?: { route?: string; pageId?: string },
  normalizeRoute?: (route: string | undefined) => string | undefined,
): OverlayAnchor {
  const shared = protocolAnchorShared(anchor, fallback, normalizeRoute);
  if (anchor.type === "text") {
    return protocolTextAnchorToOverlay(anchor, shared);
  }
  if (anchor.type === "region") {
    return {
      kind: "region",
      hostSelector: anchor.selector ?? "",
      relBox: protocolRectToRelBox(anchor.rect),
      ...shared,
    };
  }
  if (anchor.type === "element") {
    return {
      kind: "element",
      selector: anchor.selector ?? "",
      label: anchor.selector ?? "Element",
      ...shared,
    };
  }
  return { kind: "page", ...shared };
}
