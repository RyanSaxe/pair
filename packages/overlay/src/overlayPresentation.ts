import {
  resolveThemePalettes,
  THEME_PRESET_IDS,
  THEME_TOKEN_KEYS,
  type ThemeMode,
  type ThemePresetId,
} from "@ryansaxe/pair-protocol";
import type {
  OverlayConfig,
  OverlayOutlineConfig,
} from "@ryansaxe/pair-protocol/overlay-types";
import { detectDocumentTheme } from "@ryansaxe/pair-protocol/page-theme";
import {
  dockEdgeMargin,
  dockSide,
  estimateDockSize,
  type DockPlace,
} from "./hooks/useDockPosition.ts";
import type { OverlaySyncState } from "./hooks/useOverlayState.ts";
import type {
  OverlaySurface,
  PopoverSurface,
  selectSurfaceFlags,
} from "./state/surface.ts";
import { readDefaultCommentMode } from "./state/overlayPrefs.ts";
import { isCoarsePointer, readVisualViewport } from "./viewport.ts";

export function computeSelectionDockTop(
  place: DockPlace,
  folded: boolean,
  safeBottom: number,
): number {
  const vp = readVisualViewport();
  if (dockSide(place) !== "bottom") return vp.height - safeBottom;
  const dockH = estimateDockSize(place, folded, vp.surfaceMode === "sheet").h;
  return vp.height - dockEdgeMargin() - safeBottom - dockH;
}

const STAGE_LOAD_ERROR =
  "Could not load drawing tool — reload the page to retry";
const LIGHTBOX_LOAD_ERROR =
  "Could not load image preview — reload the page to retry";

const DOCK_TOOLTIP_SUPPRESSED_SURFACES = new Set<OverlaySurface["kind"]>([
  "send",
  "outline",
  "comments",
  "switcher",
  "sheet",
  "settings",
]);

function buildPickStatus(): OverlaySyncState["statusPill"] {
  return {
    tone: "accent",
    text: isCoarsePointer()
      ? "Tap anything to comment"
      : "Click anything to comment",
    actionLabel: "Cancel",
    action: { kind: "cancel_pick" },
    bypassSuppress: true,
  };
}

const CAPTURE_STATUS_PILL: OverlaySyncState["statusPill"] = {
  tone: "accent",
  text: "Drag to capture region",
  actionLabel: "Cancel",
  action: { kind: "cancel_capture" },
  bypassSuppress: true,
};

export const MODAL_BLOCKED_SURFACES = new Set<OverlaySurface["kind"]>([
  "stage",
  "lightbox",
  "sheet",
  "switcher",
  "settings",
  "host-modal",
]);

function shouldHideConsole(
  surface: OverlaySurface,
  sidebarOpen?: boolean,
  isSheetMode?: boolean,
): boolean {
  if (sidebarOpen) return true;
  if (MODAL_BLOCKED_SURFACES.has(surface.kind)) return true;
  if (isSheetMode && surface.kind === "popover" && !surface.minimized) {
    return true;
  }
  return (
    surface.kind === "comments" ||
    surface.kind === "outline" ||
    surface.kind === "send"
  );
}

function resolveLiveStatusText(
  pillText: string | undefined,
  pickMode: boolean,
  captureMode: boolean,
): string {
  if (pillText) return pillText;
  if (captureMode) return "Screenshot capture mode active";
  return pickMode ? "Pick element to comment" : "";
}

function deriveInteractionFlags(input: {
  surface: OverlaySurface;
  flags: ReturnType<typeof selectSurfaceFlags>;
  pickMode: boolean;
  captureMode: boolean;
}): {
  activeMinimized: PopoverSurface | undefined;
  commentActive: boolean;
  allowShiftCapture: boolean;
  selectionDisabled: boolean;
  allowSelectionBar: boolean;
} {
  const { surface, flags, pickMode, captureMode } = input;
  const activeMinimized =
    surface.kind === "popover" && surface.minimized ? surface : undefined;
  const canComment = surface.kind === "idle" || activeMinimized !== undefined;
  const shieldActive = pickMode || captureMode;
  return {
    activeMinimized,
    commentActive: canComment,
    allowShiftCapture: !MODAL_BLOCKED_SURFACES.has(surface.kind) && !pickMode,
    selectionDisabled: flags.selectionDisabled || shieldActive,
    allowSelectionBar: flags.selectionBarAllowed && !shieldActive,
  };
}

export function shouldShowOutlineTrigger(config: OverlayConfig): boolean {
  if (config.hostOwnsNavigation === true) return false;
  const outline = config.outline;
  if (!outline) return false;
  return outline.pages.length > 1 || outline.latestRevision > 1;
}

function buildPastRevisionStatusPill(
  outline: OverlayOutlineConfig | undefined,
): OverlaySyncState["statusPill"] {
  if (!outline || outline.currentRevision >= outline.latestRevision) {
    return null;
  }
  const cur = outline.currentRevision;
  return {
    tone: "warn",
    text: `Viewing v${cur} of ${outline.latestRevision} · Read only`,
    actionLabel: "Latest",
    actionTone: "accent",
    action: {
      kind: "navigate_href",
      href: outline.latestHref,
    },
    bypassSuppress: true,
  };
}

function resolveConsoleStatus(input: {
  pill: OverlaySyncState["statusPill"];
  pickMode: boolean;
  captureMode: boolean;
  outline?: OverlayOutlineConfig;
}): OverlaySyncState["statusPill"] {
  if (input.captureMode) return CAPTURE_STATUS_PILL;
  if (input.pickMode) return buildPickStatus();
  const pastPill = buildPastRevisionStatusPill(input.outline);
  if (pastPill && input.pill?.busy) {
    return {
      ...input.pill,
      bypassSuppress: true,
      extraStates: [...(input.pill.extraStates ?? []), pastPill],
    };
  }
  if (pastPill) return pastPill;
  return input.pill;
}

function resolveBusyTone(
  status: OverlaySyncState["statusPill"],
): "warn" | "accent" | undefined {
  if (!status?.busy) return undefined;
  return status.tone === "warn" ? "warn" : "accent";
}

export function deriveOverlayPresentation(input: {
  surface: OverlaySurface;
  sync: OverlaySyncState;
  flags: ReturnType<typeof selectSurfaceFlags>;
  pickMode: boolean;
  captureMode: boolean;
  suppressStatusPill: boolean;
  sidebarOpen?: boolean;
  isSheetMode?: boolean;
  outline?: OverlayOutlineConfig;
}): {
  consoleStatus: OverlaySyncState["statusPill"];
  consoleBusyTone: "warn" | "accent" | undefined;
  hideConsole: boolean;
  hideDockTooltips: boolean;
  outlineKind?: "artifact" | "collection";
  outlineIsPast: boolean;
  activeMinimized: PopoverSurface | undefined;
  commentActive: boolean;
  allowShiftCapture: boolean;
  selectionDisabled: boolean;
  allowSelectionBar: boolean;
  liveStatusText: string;
  chunkErrMsg: string;
} {
  const {
    surface,
    sync,
    flags,
    pickMode,
    captureMode,
    suppressStatusPill,
    outline,
  } = input;
  const pill = sync.statusPill;
  const consoleStatus = resolveConsoleStatus({
    pill,
    pickMode,
    captureMode,
    outline,
  });
  const hideConsole =
    shouldHideConsole(surface, input.sidebarOpen, input.isSheetMode) ||
    (suppressStatusPill && !consoleStatus?.bypassSuppress);
  return {
    ...deriveInteractionFlags({ surface, flags, pickMode, captureMode }),
    consoleStatus,
    consoleBusyTone: resolveBusyTone(consoleStatus),
    hideConsole,
    hideDockTooltips: DOCK_TOOLTIP_SUPPRESSED_SURFACES.has(surface.kind),
    outlineKind: outline?.kind,
    outlineIsPast: Boolean(
      outline && outline.currentRevision < outline.latestRevision,
    ),
    liveStatusText: resolveLiveStatusText(
      consoleStatus?.text,
      pickMode,
      captureMode,
    ),
    chunkErrMsg:
      surface.kind === "lightbox" ? LIGHTBOX_LOAD_ERROR : STAGE_LOAD_ERROR,
  };
}

export const OVERLAY_THEME_STORAGE_KEY = "pair-overlay:theme";
export const LIVE_THEME_STYLE_ID = "__pair_live_theme__";
export const SHADOW_THEME_STYLE_ID = "__pair_shadow_theme__";
export const OVERLAY_THEME_CHANGED_EVENT = "pair-overlay:theme-changed";

export interface OverlayThemeSelection {
  readonly preset: ThemePresetId;
  readonly mode: ThemeMode;
}

export interface OverlayThemePayload extends OverlayThemeSelection {
  readonly themeCss?: string;
  readonly overlayThemeCss?: string;
}

export function isThemePresetId(raw: unknown): raw is ThemePresetId {
  return (
    typeof raw === "string" && THEME_PRESET_IDS.some((preset) => preset === raw)
  );
}

export function isThemeMode(raw: unknown): raw is ThemeMode {
  return raw === "system" || raw === "light" || raw === "dark";
}

export function isHostOptedIntoPairTheme(config?: {
  readonly proxyOrigin?: string;
}): boolean {
  if (config?.proxyOrigin) return false;
  if (typeof document === "undefined") return false;
  const root = document.documentElement;
  return (
    root.hasAttribute("data-theme-preset") ||
    root.hasAttribute("data-theme-mode")
  );
}

export function isHostThemedElement(hostElement?: HTMLElement | null): boolean {
  if (hostElement?.dataset.pairHostThemed === "true") return true;
  if (hostElement?.dataset.pairHostThemed === "false") return false;
  return isHostOptedIntoPairTheme();
}

export function readStoredOverlayTheme(): OverlayThemeSelection | null {
  try {
    const raw = window.localStorage.getItem(OVERLAY_THEME_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const rawPreset: unknown = Reflect.get(parsed, "preset");
    const rawMode: unknown = Reflect.get(parsed, "mode");
    if (!isThemePresetId(rawPreset) && !isThemeMode(rawMode)) return null;
    return {
      preset: isThemePresetId(rawPreset) ? rawPreset : "catppuccin",
      mode: isThemeMode(rawMode) ? rawMode : "system",
    };
  } catch {
    return null;
  }
}

export function writeStoredOverlayTheme(theme: OverlayThemeSelection): void {
  try {
    window.localStorage.setItem(
      OVERLAY_THEME_STORAGE_KEY,
      JSON.stringify({ preset: theme.preset, mode: theme.mode }),
    );
  } catch {
    // Ignore restricted storage frames
  }
}

function readThemeFromElement(
  el: Element | null | undefined,
  fallback: OverlayThemeSelection,
): OverlayThemeSelection {
  const rawPreset = el?.getAttribute("data-theme-preset");
  const rawMode = el?.getAttribute("data-theme-mode");
  return {
    preset: isThemePresetId(rawPreset) ? rawPreset : fallback.preset,
    mode: isThemeMode(rawMode) ? rawMode : fallback.mode,
  };
}

export function readInitialOverlayTheme(
  hostElement?: HTMLElement | null,
): OverlayThemeSelection {
  const fallback = readStoredOverlayTheme() ?? {
    preset: "catppuccin",
    mode: "system",
  };
  const sourceEl =
    isHostThemedElement(hostElement) && typeof document !== "undefined"
      ? document.documentElement
      : hostElement;
  return readThemeFromElement(sourceEl, fallback);
}

export function formatShadowOverlayThemeCss(preset: ThemePresetId): string {
  const palettes = resolveThemePalettes({ preset });
  const buildBlock = (
    selector: string,
    tokens: (typeof palettes)["light"],
    scheme: "light" | "dark",
  ): string => {
    const decls = [
      ...THEME_TOKEN_KEYS.map((key) => `  --${key}: ${tokens[key]};`),
      `  --blue: ${tokens.accent};`,
      `  color-scheme: ${scheme};`,
    ].join("\n");
    return `${selector} {\n${decls}\n}`;
  };
  return [
    buildBlock('.ov-root[data-theme="light"]', palettes.light, "light"),
    buildBlock('.ov-root[data-theme="dark"]', palettes.dark, "dark"),
  ].join("\n");
}

function asThemeRecord(raw: unknown): object | null {
  return typeof raw === "object" && raw !== null ? raw : null;
}

export function parseThemeConfigResponse(
  raw: unknown,
): OverlayThemePayload | null {
  const root = asThemeRecord(raw);
  const config = root ? asThemeRecord(Reflect.get(root, "config")) : null;
  const theme = config ? asThemeRecord(Reflect.get(config, "theme")) : null;
  if (!root || !theme) return null;
  const rawPreset: unknown = Reflect.get(theme, "preset");
  const rawMode: unknown = Reflect.get(theme, "mode");
  const themeCss: unknown = Reflect.get(root, "themeCss");
  const overlayThemeCss: unknown = Reflect.get(root, "overlayThemeCss");
  return {
    preset: isThemePresetId(rawPreset) ? rawPreset : "catppuccin",
    mode: isThemeMode(rawMode) ? rawMode : "system",
    themeCss: typeof themeCss === "string" ? themeCss : undefined,
    overlayThemeCss:
      typeof overlayThemeCss === "string" ? overlayThemeCss : undefined,
  };
}

function upsertShadowThemeStyle(shadow: ShadowRoot, css: string): void {
  let shadowStyle = shadow.getElementById(SHADOW_THEME_STYLE_ID);
  if (!shadowStyle) {
    shadowStyle = document.createElement("style");
    shadowStyle.id = SHADOW_THEME_STYLE_ID;
    shadow.append(shadowStyle);
  }
  shadowStyle.textContent = css;
}

function upsertHostPageThemeStyle(css: string): void {
  let liveStyle = document.getElementById(LIVE_THEME_STYLE_ID);
  if (!liveStyle) {
    liveStyle = document.createElement("style");
    liveStyle.id = LIVE_THEME_STYLE_ID;
    (document.head ?? document.documentElement).append(liveStyle);
  }
  liveStyle.textContent = css;
}

export function syncShadowRootThemeAttr(
  hostElement: HTMLElement,
  shadow: ShadowRoot,
): void {
  if (isHostThemedElement(hostElement)) return;
  const ovRoot = shadow.querySelector(".ov-root");
  if (!(ovRoot instanceof HTMLElement)) return;
  const mode = hostElement.getAttribute("data-theme-mode");
  const target =
    mode === "light" || mode === "dark" ? mode : detectDocumentTheme();
  if (ovRoot.getAttribute("data-theme") !== target) {
    ovRoot.setAttribute("data-theme", target);
  }
}

export function applyOverlayThemeToDom(
  payload: OverlayThemePayload,
  hostElement: HTMLElement,
): void {
  writeStoredOverlayTheme({ preset: payload.preset, mode: payload.mode });
  hostElement.setAttribute("data-theme-preset", payload.preset);
  hostElement.setAttribute("data-theme-mode", payload.mode);
  if (payload.mode === "light" || payload.mode === "dark") {
    hostElement.setAttribute("data-theme", payload.mode);
  } else {
    hostElement.removeAttribute("data-theme");
  }

  const shadow = hostElement.shadowRoot;
  if (shadow) {
    const css =
      payload.overlayThemeCss || formatShadowOverlayThemeCss(payload.preset);
    upsertShadowThemeStyle(shadow, css);
  }

  if (isHostThemedElement(hostElement)) {
    const root = document.documentElement;
    root.setAttribute("data-theme-preset", payload.preset);
    root.setAttribute("data-theme-mode", payload.mode);
    if (payload.mode === "light" || payload.mode === "dark") {
      root.setAttribute("data-theme", payload.mode);
    } else {
      root.removeAttribute("data-theme");
    }
    if (payload.themeCss) upsertHostPageThemeStyle(payload.themeCss);
  } else if (shadow) {
    syncShadowRootThemeAttr(hostElement, shadow);
  }

  window.dispatchEvent(
    new CustomEvent(OVERLAY_THEME_CHANGED_EVENT, {
      detail: { preset: payload.preset, mode: payload.mode },
    }),
  );
}

export function toDataFlag(active: boolean): "true" | undefined {
  return active ? "true" : undefined;
}

export function resolveActiveOpenThreadId(
  popoverThreadId: string | null,
  surfaceKind: OverlaySurface["kind"],
  workbenchThreadId: string | null,
): string | null {
  if (popoverThreadId) return popoverThreadId;
  return surfaceKind === "sheet" ? workbenchThreadId : null;
}

export function isDockPopoverSurface(kind: OverlaySurface["kind"]): boolean {
  return kind === "send" || kind === "outline" || kind === "comments";
}

export function resolveDefaultMode(readOnlyNotes: boolean): "note" | "ask" {
  return readOnlyNotes ? "ask" : readDefaultCommentMode();
}

export function resolvePulsedId(
  mark: { readonly id: string; readonly seq: number } | null,
): string | null {
  return mark ? mark.id : null;
}

export function isEscapeBlockedByNestedControl(
  hostElement: HTMLElement,
  surface: OverlaySurface,
): boolean {
  const sr = hostElement.shadowRoot;
  if (sr?.querySelector(".reaction-picker, .dock-overflow-menu, .tec-drawer")) {
    return true;
  }
  const active = sr?.activeElement;
  return (
    surface.kind === "stage" &&
    active instanceof HTMLInputElement &&
    active.classList.contains("stage-text-input")
  );
}

export function installShadowThemeSync(
  hostElement: HTMLElement,
  shadow: ShadowRoot,
): () => void {
  const sync = (): void => {
    syncShadowRootThemeAttr(hostElement, shadow);
  };
  const observer = new MutationObserver(sync);
  observer.observe(shadow, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  window.addEventListener(OVERLAY_THEME_CHANGED_EVENT, sync);
  sync();
  return (): void => {
    observer.disconnect();
    window.removeEventListener(OVERLAY_THEME_CHANGED_EVENT, sync);
  };
}
