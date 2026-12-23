/**
 * Click-to-zoom lightbox trigger for non-linked images inside hub-rendered
 * artifacts and @/ui pages (leaving attach_url proxies untouched), plus rich
 * thread reply iframes via `pair-reply-zoom` postMessage.
 */
import { useEffect, useRef } from "react";
import type {
  LightboxImage,
  LightboxReturn,
  OverlaySurface,
  SurfaceAction,
} from "../state/surface.ts";

const MIN_PAGE_IMAGE_NATURAL_W = 180;
const MIN_PAGE_IMAGE_RENDERED_W = 100;
const INTERACTIVE_ANCESTOR =
  'a, button, [role="button"], [data-no-zoom], [data-pair-ignore]';

function isSafeImageSrc(raw: string): boolean {
  const src = raw.trim();
  if (src.length === 0) return false;
  return (
    src.startsWith("/") ||
    src.startsWith("http://") ||
    src.startsWith("https://") ||
    src.startsWith("data:image/") ||
    src.startsWith("blob:")
  );
}

function readOptionalString(obj: object, key: string): string | undefined {
  const value: unknown = Reflect.get(obj, key);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isPlainPrimaryClick(event: MouseEvent): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

function resolvePageImageCaption(img: HTMLImageElement): string | undefined {
  const figure = img.closest("figure");
  const figcap = figure?.querySelector("figcaption")?.textContent?.trim();
  if (figcap) return figcap;
  const title = img.getAttribute("title")?.trim();
  return title || undefined;
}

function isLargeEnoughImage(img: HTMLImageElement): boolean {
  if (!img.complete) return false;
  const rect = img.getBoundingClientRect();
  if (img.hasAttribute("data-pair-zoom")) {
    return rect.width > 0 && rect.height > 0;
  }
  const maxW = Math.max(img.naturalWidth, rect.width);
  return (
    maxW >= MIN_PAGE_IMAGE_NATURAL_W && rect.width >= MIN_PAGE_IMAGE_RENDERED_W
  );
}

function resolveZoomablePageImage(event: MouseEvent): LightboxImage | null {
  if (!isPlainPrimaryClick(event)) return null;
  const target = event.target;
  if (!(target instanceof HTMLImageElement)) return null;
  if (target.closest("#__pair_overlay_host__")) return null;
  if (target.closest(INTERACTIVE_ANCESTOR)) return null;
  if (!isLargeEnoughImage(target)) return null;
  const src = target.currentSrc || target.src;
  if (!isSafeImageSrc(src)) return null;
  return {
    src,
    alt: target.alt.trim() || undefined,
    caption: resolvePageImageCaption(target),
  };
}

function buildReturnSurface(surface: OverlaySurface): LightboxReturn {
  if (surface.kind === "popover") {
    return { kind: "popover", popover: surface, editable: false };
  }
  if (surface.kind === "host-modal") {
    return { kind: "host-modal", modal: surface, editable: false };
  }
  if (surface.kind === "sheet") {
    return {
      kind: "sheet",
      initialTab: surface.initialTab,
      initialThreadId: surface.initialThreadId,
      pendingReplyDraft: surface.pendingReplyDraft,
      editable: false,
    };
  }
  return { kind: "idle" };
}

function parseReplyZoomMessage(data: unknown): LightboxImage | null {
  if (typeof data !== "object" || data === null) return null;
  if (Reflect.get(data, "type") !== "pair-reply-zoom") return null;
  const src = readOptionalString(data, "src");
  if (!src || !isSafeImageSrc(src)) return null;
  return {
    src,
    alt: readOptionalString(data, "alt"),
    caption: readOptionalString(data, "caption"),
  };
}

export function usePageImageLightbox(opts: {
  readonly enabled: boolean;
  readonly surface: OverlaySurface;
  readonly pickMode: boolean;
  readonly captureMode: boolean;
  readonly dispatch: (action: SurfaceAction) => void;
}): void {
  const { enabled, surface, pickMode, captureMode, dispatch } = opts;
  const surfaceRef = useRef(surface);

  useEffect(() => {
    surfaceRef.current = surface;
  }, [surface]);

  useEffect(() => {
    if (!enabled || pickMode || captureMode) return undefined;
    const onClick = (event: MouseEvent): void => {
      if (surfaceRef.current.kind !== "idle") return;
      if (window.getSelection()?.toString()) return;
      const image = resolveZoomablePageImage(event);
      if (!image) return;
      dispatch({
        type: "set_surface",
        next: { kind: "lightbox", image, returnTo: { kind: "idle" } },
      });
    };
    document.addEventListener("click", onClick);
    return (): void => {
      document.removeEventListener("click", onClick);
    };
  }, [enabled, pickMode, captureMode, dispatch]);

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const image = parseReplyZoomMessage(event.data);
      if (!image) return;
      const cur = surfaceRef.current;
      if (cur.kind === "lightbox" || cur.kind === "stage") return;
      dispatch({
        type: "set_surface",
        next: { kind: "lightbox", image, returnTo: buildReturnSurface(cur) },
      });
    };
    window.addEventListener("message", onMessage);
    return (): void => {
      window.removeEventListener("message", onMessage);
    };
  }, [dispatch]);
}
