/**
 * Zero-dependency page region screenshots: a pruned DOM clone drawn through an
 * SVG foreignObject onto a 2x canvas.
 */
import { colorAlpha, OVERLAY_HOST_ID } from "../lib/dom.ts";
import type { BoxRect } from "../targeting/domTarget.ts";
import {
  createCanvas2d,
  imageToPng,
  loadImageElement,
  svgToDataUrl,
} from "./canvasImage.ts";
import { CAPTURE_MARGIN, clonePrunedElement } from "./domClone.ts";

const readBackground = (el: Element): string =>
  getComputedStyle(el).backgroundColor;
const isOpaque = (color: string): boolean => colorAlpha(color) >= 0.99;

/** The first opaque background painted under the region's center. */
export function resolveRegionBackgroundColor(rect: BoxRect): string {
  const host = document.getElementById(OVERLAY_HOST_ID);
  const hits = document
    .elementsFromPoint(
      Math.round(rect.left + rect.width / 2),
      Math.round(rect.top + rect.height / 2),
    )
    .filter((el) => !host?.contains(el));
  return (
    [...hits, document.body, document.documentElement]
      .map(readBackground)
      .find(isOpaque) ?? "#ffffff"
  );
}

async function renderSvgToPngDataUrl(opts: {
  svgMarkup: string;
  width: number;
  height: number;
  bgFill: string;
}): Promise<string | undefined> {
  const { width, height, bgFill } = opts;
  const svgDataUrl = svgToDataUrl(opts.svgMarkup);
  const surface = createCanvas2d({ width, height, scale: 2, bgFill });
  if (!surface) return svgDataUrl;
  const img = await loadImageElement(svgDataUrl);
  if (!img) return undefined;
  try {
    surface.ctx.drawImage(img, 0, 0, width, height);
    return surface.canvas.toDataURL("image/png");
  } catch {
    // WebKit may taint canvas when drawing SVG foreignObject; use SVG URL directly
    return svgDataUrl;
  }
}

export async function captureRegionToDataUrl(
  rect: BoxRect,
): Promise<string | undefined> {
  const width = Math.max(1, Math.round(rect.width));
  const height = Math.max(1, Math.round(rect.height));
  const bodyRect = document.body.getBoundingClientRect();
  const bodyDocLeft = bodyRect.left + window.scrollX;
  const bodyDocTop = bodyRect.top + window.scrollY;
  const clone = clonePrunedElement(document.body, {
    bounds: {
      left: rect.left - CAPTURE_MARGIN,
      top: rect.top - CAPTURE_MARGIN,
      right: rect.left + rect.width + CAPTURE_MARGIN,
      bottom: rect.top + rect.height + CAPTURE_MARGIN,
    },
    bodyDocLeft,
    bodyDocTop,
  });
  if (!(clone instanceof HTMLElement)) return undefined;

  const bg = resolveRegionBackgroundColor(rect);
  const bodyW = Math.max(
    1,
    Math.ceil(bodyRect.width),
    document.body.scrollWidth,
  );
  const bodyH = Math.max(
    1,
    Math.ceil(bodyRect.height),
    document.body.scrollHeight,
  );
  Object.assign(clone.style, {
    margin: "0",
    position: "relative",
    left: "0px",
    top: "0px",
    backgroundColor: bg,
    width: `${bodyW}px`,
    height: `${bodyH}px`,
    transform: "",
    translate: "none",
  });

  const ox = Math.round(rect.left + window.scrollX - bodyDocLeft);
  const oy = Math.round(rect.top + window.scrollY - bodyDocTop);
  const serialized = new XMLSerializer().serializeToString(clone);
  const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><foreignObject width="${bodyW}" height="${bodyH}" x="${-ox}" y="${-oy}">${serialized}</foreignObject></svg>`;
  return renderSvgToPngDataUrl({ svgMarkup, width, height, bgFill: bg });
}

export async function loadImageUrlToDataUrl(
  url: string,
): Promise<{ dataUrl: string; width: number; height: number } | null> {
  const img = await loadImageElement(url, "anonymous");
  if (!img) return null;
  const size = {
    width: Math.max(1, img.naturalWidth || 480),
    height: Math.max(1, img.naturalHeight || 320),
  };
  try {
    const dataUrl = imageToPng(img, size);
    return dataUrl === null ? null : { dataUrl, ...size };
  } catch {
    return null;
  }
}
