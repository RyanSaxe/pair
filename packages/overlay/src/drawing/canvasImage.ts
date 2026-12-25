/**
 * Image loading, SVG data URLs, and 2D canvases for region capture and export.
 */

export function loadImageElement(
  src: string,
  crossOrigin?: string,
): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    if (crossOrigin) img.crossOrigin = crossOrigin;
    img.addEventListener("load", () => resolve(img), { once: true });
    img.addEventListener("error", () => resolve(null), { once: true });
    img.src = src;
  });
}

export function createCanvas2d(opts: {
  width: number;
  height: number;
  scale?: number;
  bgFill?: string;
}): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  const scale = opts.scale ?? 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(opts.width * scale));
  canvas.height = Math.max(1, Math.round(opts.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  if (scale !== 1) ctx.scale(scale, scale);
  if (opts.bgFill) {
    ctx.fillStyle = opts.bgFill;
    ctx.fillRect(0, 0, opts.width, opts.height);
  }
  return { canvas, ctx };
}

const NOT_ALLOWED_IN_XML = /[^\t\n\r\u0020-\uFFFD]/g;

export const svgToDataUrl = (markup: string): string =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup.replaceAll(NOT_ALLOWED_IN_XML, ""))}`;

/** Re-encodes a loaded image, or throws when it is cross-origin. */
export function imageToPng(
  img: HTMLImageElement,
  size: { readonly width: number; readonly height: number },
): string | null {
  const surface = createCanvas2d(size);
  surface?.ctx.drawImage(img, 0, 0, size.width, size.height);
  return surface?.canvas.toDataURL("image/png") ?? null;
}
