/** Overlay theme choice: storage, shadow-root CSS, and page synchronization. */
import { useSyncExternalStore } from "react";
import {
  resolveThemePalettes,
  THEME_PRESET_IDS,
  THEME_TOKEN_KEYS,
  type ThemeMode,
  type ThemePresetId,
} from "@ryansaxe/pair-protocol";
import {
  detectDocumentTheme,
  subscribeDocumentTheme,
  type PageTheme,
} from "@ryansaxe/pair-protocol/page-theme";
import { toRecord } from "../lib/decode.ts";
import { readStorageJson, writeStorageJson } from "../state/storeUtils.ts";

const OVERLAY_THEME_STORAGE_KEY = "pair-overlay:theme";
const LIVE_THEME_STYLE_ID = "__pair_live_theme__";
export const SHADOW_THEME_STYLE_ID = "__pair_shadow_theme__";
export const OVERLAY_THEME_CHANGED_EVENT = "pair-overlay:theme-changed";

interface OverlayThemeSelection {
  readonly preset: ThemePresetId;
  readonly mode: ThemeMode;
}

interface OverlayThemePayload extends OverlayThemeSelection {
  readonly themeCss?: string;
  readonly overlayThemeCss?: string;
}

const isThemePresetId = (raw: unknown): raw is ThemePresetId =>
  typeof raw === "string" && THEME_PRESET_IDS.some((p) => p === raw);

const isThemeMode = (raw: unknown): raw is ThemeMode =>
  raw === "system" || raw === "light" || raw === "dark";

export function isHostOptedIntoPairTheme(config?: {
  readonly proxyOrigin?: string;
}): boolean {
  if (config?.proxyOrigin || typeof document === "undefined") return false;
  const root = document.documentElement;
  return (
    root.hasAttribute("data-theme-preset") ||
    root.hasAttribute("data-theme-mode")
  );
}

function isHostThemedElement(hostElement?: HTMLElement | null): boolean {
  if (hostElement?.dataset.pairHostThemed === "true") return true;
  if (hostElement?.dataset.pairHostThemed === "false") return false;
  return isHostOptedIntoPairTheme();
}

export function writeStoredOverlayTheme(theme: OverlayThemeSelection): void {
  writeStorageJson("local", OVERLAY_THEME_STORAGE_KEY, {
    preset: theme.preset,
    mode: theme.mode,
  });
}

function resolveThemeSelection(
  rawPreset: unknown,
  rawMode: unknown,
  fallback: OverlayThemeSelection,
): OverlayThemeSelection {
  return {
    preset: isThemePresetId(rawPreset) ? rawPreset : fallback.preset,
    mode: isThemeMode(rawMode) ? rawMode : fallback.mode,
  };
}

export function readInitialOverlayTheme(
  hostElement?: HTMLElement | null,
): OverlayThemeSelection {
  const stored = toRecord(readStorageJson("local", OVERLAY_THEME_STORAGE_KEY));
  const fallback = resolveThemeSelection(stored?.preset, stored?.mode, {
    preset: "catppuccin",
    mode: "system",
  });
  const sourceEl =
    isHostThemedElement(hostElement) && typeof document !== "undefined"
      ? document.documentElement
      : hostElement;
  return resolveThemeSelection(
    sourceEl?.getAttribute("data-theme-preset"),
    sourceEl?.getAttribute("data-theme-mode"),
    fallback,
  );
}

export function formatShadowOverlayThemeCss(preset: ThemePresetId): string {
  const palettes = resolveThemePalettes({ preset });
  const block = (
    scheme: "light" | "dark",
    tokens: (typeof palettes)["light"],
  ): string => {
    const decls = [
      ...THEME_TOKEN_KEYS.map((key) => `  --${key}: ${tokens[key]};`),
      `  --blue: ${tokens.accent};`,
      `  color-scheme: ${scheme};`,
    ].join("\n");
    return `.ov-root[data-theme="${scheme}"] {\n${decls}\n}`;
  };
  return `${block("light", palettes.light)}\n${block("dark", palettes.dark)}`;
}

export function parseThemeConfigResponse(
  raw: unknown,
): OverlayThemePayload | null {
  const root = toRecord(raw);
  const config = root ? toRecord(root.config) : null;
  const theme = config ? toRecord(config.theme) : null;
  if (!root || !theme) return null;
  return {
    preset: isThemePresetId(theme.preset) ? theme.preset : "catppuccin",
    mode: isThemeMode(theme.mode) ? theme.mode : "system",
    themeCss: typeof root.themeCss === "string" ? root.themeCss : undefined,
    overlayThemeCss:
      typeof root.overlayThemeCss === "string"
        ? root.overlayThemeCss
        : undefined,
  };
}

function upsertStyleTag(
  parent: ShadowRoot | HTMLElement,
  id: string,
  css: string,
): void {
  const existing =
    parent instanceof ShadowRoot
      ? parent.getElementById(id)
      : document.getElementById(id);
  const tag = existing ?? document.createElement("style");
  if (!existing) {
    tag.id = id;
    parent.append(tag);
  }
  tag.textContent = css;
}

function applyThemeAttrs(el: HTMLElement, theme: OverlayThemeSelection): void {
  el.setAttribute("data-theme-preset", theme.preset);
  el.setAttribute("data-theme-mode", theme.mode);
  if (theme.mode === "light" || theme.mode === "dark") {
    el.setAttribute("data-theme", theme.mode);
  } else {
    el.removeAttribute("data-theme");
  }
}

function syncShadowRootThemeAttr(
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
  applyThemeAttrs(hostElement, payload);
  const shadow = hostElement.shadowRoot;
  if (shadow) {
    upsertStyleTag(
      shadow,
      SHADOW_THEME_STYLE_ID,
      payload.overlayThemeCss || formatShadowOverlayThemeCss(payload.preset),
    );
  }
  if (isHostThemedElement(hostElement)) {
    applyThemeAttrs(document.documentElement, payload);
    if (payload.themeCss) {
      upsertStyleTag(
        document.head ?? document.documentElement,
        LIVE_THEME_STYLE_ID,
        payload.themeCss,
      );
    }
  } else if (shadow) {
    syncShadowRootThemeAttr(hostElement, shadow);
  }
  window.dispatchEvent(
    new CustomEvent(OVERLAY_THEME_CHANGED_EVENT, {
      detail: {
        preset: payload.preset,
        mode: payload.mode,
        themeCss: payload.themeCss,
      },
    }),
  );
}

export function installShadowThemeSync(
  hostElement: HTMLElement,
  shadow: ShadowRoot,
): () => void {
  const sync = (): void => syncShadowRootThemeAttr(hostElement, shadow);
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

const subscribeDocumentThemeStore = (onStoreChange: () => void): (() => void) =>
  subscribeDocumentTheme(() => onStoreChange());

export function useDocumentThemeState(): PageTheme {
  return useSyncExternalStore(
    subscribeDocumentThemeStore,
    detectDocumentTheme,
    () => "light",
  );
}
