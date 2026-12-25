/** Turns raw window sizes, read by `viewport.ts`, into one normalized snapshot. */

export const XS_VIEWPORT_MAX_PX = 380;

export const NARROW_VIEWPORT_MAX_PX = 640;

export const COMPACT_WIDTH_MAX_PX = 768;

export const MEDIUM_WIDTH_MAX_PX = 840;

export const SHORT_VIEWPORT_MAX_PX = 460;

export const COMPACT_HEIGHT_MAX_PX = 620;

const KEYBOARD_OPEN_DELTA_PX = 100;

export type SurfaceMode = "floating" | "sheet";

export interface VisualViewportSnapshot {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
  readonly keyboardOpen: boolean;
  readonly layoutWidth: number;
  readonly layoutHeight: number;
  readonly kb: number;
  readonly coarse: boolean;
  readonly narrow: boolean;
  readonly short: boolean;
  readonly surfaceMode: SurfaceMode;
}

export const SSR_SNAPSHOT: VisualViewportSnapshot = {
  top: 0,
  left: 0,
  width: 1280,
  height: 800,
  layoutWidth: 1280,
  layoutHeight: 800,
  kb: 0,
  keyboardOpen: false,
  coarse: false,
  narrow: false,
  short: false,
  surfaceMode: "floating",
};

export function isCoarsePointer(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches
  );
}

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

function deepActiveElement(): Element | null {
  let active: Element | null = document.activeElement;
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}

export function isEditableElementFocused(): boolean {
  const active = deepActiveElement();
  if (!active) return false;
  if (active.tagName === "TEXTAREA") return true;
  if (active.tagName === "INPUT") {
    const type = (active.getAttribute("type") ?? "text").toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }
  return active instanceof HTMLElement && active.isContentEditable;
}

function isKeyboardViewportOpen(raw: {
  readonly layoutHeight: number;
  readonly height: number;
  readonly rawTop: number;
  readonly editableFocused: boolean;
  readonly coarse: boolean;
}): boolean {
  const delta = raw.layoutHeight - raw.height;
  if (delta > KEYBOARD_OPEN_DELTA_PX) return true;
  if (!raw.editableFocused || !raw.coarse) return false;
  return raw.rawTop > 0 || delta > 40;
}

/** The window's own numbers; `viewport.ts` is the only module that reads them. */
export interface RawViewport {
  readonly innerWidth: number;
  readonly innerHeight: number;
  readonly visual: VisualViewport | null;
}

function readLayoutDimensions(
  raw: RawViewport,
  coarse: boolean,
): {
  readonly layoutWidth: number;
  readonly layoutHeight: number;
} {
  const rawW = Math.max(1, Math.round(raw.innerWidth));
  const rawH = Math.max(1, Math.round(raw.innerHeight));
  if (coarse) {
    return { layoutWidth: rawW, layoutHeight: rawH };
  }
  const { clientWidth: clientW, clientHeight: clientH } =
    document.documentElement;
  return {
    layoutWidth: clientW > 0 ? Math.min(rawW, clientW) : rawW,
    layoutHeight: clientH > 0 ? Math.min(rawH, clientH) : rawH,
  };
}

function readVisualBox(
  raw: RawViewport,
  coarse: boolean,
  editableFocused: boolean,
) {
  const layout = readLayoutDimensions(raw, coarse);
  const vv = raw.visual;
  if (!vv) {
    return {
      ...layout,
      top: 0,
      left: 0,
      width: layout.layoutWidth,
      height: layout.layoutHeight,
      keyboardOpen: false,
    };
  }
  const zoomed = vv.scale > 1.01;
  const vvW = Math.max(1, Math.round(vv.width));
  const width = !coarse && !zoomed ? Math.min(vvW, layout.layoutWidth) : vvW;
  const height = Math.max(1, Math.round(vv.height));
  const rawTop = Math.max(0, Math.round(vv.offsetTop));
  // iOS Chrome (WKWebView) often shrinks `window.innerHeight` alongside
  // `visualViewport.height` while shifting `visualViewport.offsetTop` down to
  // keep the focused textarea above the keyboard. Never zero out `offsetTop`
  // while an editable input is focused or a keyboard delta is active.
  const keyboardOpen = isKeyboardViewportOpen({
    layoutHeight: layout.layoutHeight,
    height,
    rawTop,
    editableFocused,
    coarse,
  });
  const offset = zoomed || keyboardOpen || editableFocused;
  return {
    ...layout,
    top: offset ? rawTop : 0,
    left: offset ? Math.max(0, Math.round(vv.offsetLeft)) : 0,
    width,
    height,
    keyboardOpen,
  };
}

export function measureVisualViewport(
  raw: RawViewport,
  editableFocused: boolean,
): VisualViewportSnapshot {
  const coarse = isCoarsePointer();
  const box = readVisualBox(raw, coarse, editableFocused);
  const narrow = box.width <= NARROW_VIEWPORT_MAX_PX;
  return {
    ...box,
    kb: Math.max(0, Math.round(box.layoutHeight - (box.top + box.height))),
    coarse,
    narrow,
    // Base short-viewport density on layout height so opening a portrait soft
    // keyboard never collapses header/composer padding mid-interaction.
    short: box.layoutHeight <= SHORT_VIEWPORT_MAX_PX,
    surfaceMode: !coarse && !narrow ? "floating" : "sheet",
  };
}
