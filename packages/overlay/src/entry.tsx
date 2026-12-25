/**
 * Browser entrypoint the local server injects: mounts the isolated Shadow DOM
 * host, installs the host page API, and renders OverlayApp.
 */
import { options as preactOptions } from "preact";
import { createRoot } from "react-dom/client";
import type { OverlayConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { OverlayApp } from "./App.tsx";
import { ensureHighlightStyles } from "./highlights.ts";
import { installCompareScrollSyncBridge } from "./compareBridge.ts";
import { createDockActionRegistry, installOverlayApi } from "./hostBridge.ts";
import { FALLBACK_HOST_STYLE, promoteOverlayHost } from "./hostLayer.ts";
import {
  ensureWindowGuard,
  isPlainPrimaryClick,
  OVERLAY_HOST_ID,
} from "./lib/dom.ts";
import {
  applyOverlayThemeToDom,
  formatShadowOverlayThemeCss,
  installShadowThemeSync,
  isHostOptedIntoPairTheme,
  OVERLAY_THEME_CHANGED_EVENT,
  parseThemeConfigResponse,
  readInitialOverlayTheme,
  SHADOW_THEME_STYLE_ID,
  writeStoredOverlayTheme,
} from "./store/overlayTheme.ts";
import { installPreviewMatchBridge } from "./previewBridge.ts";
import { resolveHubBase } from "./state/notifications.ts";
import { parseOverlayConfig } from "./overlayConfig.ts";
import { initOverlayPrefs } from "./state/overlayPrefs.ts";
import attachmentsCss from "./styles/attachments.css";
import baseCss from "./styles/base.css";
import commentsCss from "./styles/comments.css";
import composerCss from "./styles/composer.css";
import consoleCss from "./styles/console.css";
import consoleRunsCss from "./styles/console-runs.css";
import consoleShelvesCss from "./styles/console-shelves.css";
import dockCss from "./styles/dock.css";
import dockItemsCss from "./styles/dock-items.css";
import dockMenusCss from "./styles/dock-menus.css";
import dockTabsCss from "./styles/dock-tabs.css";
import hostModalCss from "./styles/host-modal.css";
import markdownCss from "./styles/markdown.css";
import marksCss from "./styles/marks.css";
import outlineCss from "./styles/outline.css";
import popoverCss from "./styles/popover.css";
import primitivesCss from "./styles/primitives.css";
import reactionsCss from "./styles/reactions.css";
import resizeCss from "./styles/resize.css";
import sendCss from "./styles/send.css";
import settingsCss from "./styles/settings.css";
import settingsControlsCss from "./styles/settings-controls.css";
import stageCss from "./styles/stage.css";
import surfacesCss from "./styles/surfaces.css";
import threadCss from "./styles/thread.css";
import tokensCss from "./styles/tokens.css";
import workbenchCss from "./styles/workbench.css";
import workbenchControlsCss from "./styles/workbench-controls.css";
import workbenchHubsCss from "./styles/workbench-hubs.css";
import workbenchPaneCss from "./styles/workbench-pane.css";
import { createHttpTransport } from "./transport.ts";

// Flush passive effects right after commit instead of waiting a full rAF+timer
// frame, matching React 19 interactive listener/focus timing.
preactOptions.requestAnimationFrame = (cb): void => {
  queueMicrotask(cb);
};

const ISOLATED_SHADOW_EVENTS = [
  "keydown",
  "keyup",
  "keypress",
  "mousedown",
  "pointerdown",
  "click",
  "contextmenu",
  "focusin",
] as const;

function rewriteProxyHref(
  anchor: HTMLAnchorElement,
  proxyOrigin: string,
  artifactId: string,
): string | null {
  if (anchor.target && anchor.target !== "_self") return null;
  try {
    const targetUrl = new URL(anchor.href, window.location.href);
    if (
      targetUrl.origin !== proxyOrigin ||
      targetUrl.origin === window.location.origin
    ) {
      return null;
    }
    const path = targetUrl.pathname.startsWith("/")
      ? targetUrl.pathname
      : `/${targetUrl.pathname}`;
    return `/a/${encodeURIComponent(artifactId)}${path}${targetUrl.search}${targetUrl.hash}`;
  } catch {
    return null;
  }
}

function installProxyLinkInterceptor(
  config: OverlayConfig,
  hostElement: HTMLElement,
): void {
  const { proxyOrigin, artifactId } = config;
  if (!proxyOrigin) return;
  document.addEventListener("click", (event) => {
    if (
      !isPlainPrimaryClick(event) ||
      event.composedPath().includes(hostElement)
    ) {
      return;
    }
    const anchor =
      event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!(anchor instanceof HTMLAnchorElement)) return;
    const rewritten = rewriteProxyHref(anchor, proxyOrigin, artifactId);
    if (!rewritten) return;
    event.preventDefault();
    window.location.assign(rewritten);
  });
}

function bootstrapOverlayTheme(
  config: OverlayConfig,
  host: HTMLElement,
  shadow: ShadowRoot,
): HTMLStyleElement {
  const hostThemed = isHostOptedIntoPairTheme(config);
  host.dataset.pairHostThemed = hostThemed ? "true" : "false";
  const initial = readInitialOverlayTheme(host);
  if (hostThemed) writeStoredOverlayTheme(initial);
  host.setAttribute("data-theme-preset", initial.preset);
  host.setAttribute("data-theme-mode", initial.mode);
  if (initial.mode === "light" || initial.mode === "dark") {
    host.setAttribute("data-theme", initial.mode);
  }
  const themeStyle = document.createElement("style");
  themeStyle.id = SHADOW_THEME_STYLE_ID;
  themeStyle.textContent =
    config.themeCss || formatShadowOverlayThemeCss(initial.preset);
  if (!hostThemed) {
    installShadowThemeSync(host, shadow);
    let userChanged = false;
    const mark = (): void => {
      userChanged = true;
    };
    window.addEventListener(OVERLAY_THEME_CHANGED_EVENT, mark, { once: true });
    void fetch(`${resolveHubBase(config)}/api/config`, {
      headers: { Accept: "application/json" },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((raw: unknown) => {
        window.removeEventListener(OVERLAY_THEME_CHANGED_EVENT, mark);
        const parsed = userChanged ? null : parseThemeConfigResponse(raw);
        if (parsed) applyOverlayThemeToDom(parsed, host);
      })
      .catch(() =>
        window.removeEventListener(OVERLAY_THEME_CHANGED_EVENT, mark),
      );
  }
  return themeStyle;
}

function isNestedInsidePairFrame(): boolean {
  try {
    let cur: Window = window;
    while (cur !== cur.parent) {
      cur = cur.parent;
      if (
        cur.document.getElementById(OVERLAY_HOST_ID) ||
        cur.document.getElementById("__pair_config__")
      ) {
        return true;
      }
    }
  } catch {
    // Cross-origin parent frame
  }
  return false;
}

const OVERLAY_STYLES = [
  tokensCss,
  baseCss,
  primitivesCss,
  surfacesCss,
  resizeCss,
  dockCss,
  dockItemsCss,
  dockTabsCss,
  dockMenusCss,
  consoleCss,
  consoleShelvesCss,
  consoleRunsCss,
  popoverCss,
  threadCss,
  markdownCss,
  attachmentsCss,
  composerCss,
  reactionsCss,
  workbenchCss,
  workbenchPaneCss,
  workbenchControlsCss,
  workbenchHubsCss,
  outlineCss,
  commentsCss,
  sendCss,
  settingsCss,
  settingsControlsCss,
  hostModalCss,
  marksCss,
  stageCss,
].join("\n");

function mountOverlay(): void {
  if (document.getElementById(OVERLAY_HOST_ID)) return;
  try {
    if (
      window.self !== window.top &&
      new URLSearchParams(window.location.search).get("__pair_preview") === "1"
    ) {
      installPreviewMatchBridge();
      installCompareScrollSyncBridge();
      return;
    }
  } catch {
    // Ignore restricted window access
  }
  if (isNestedInsidePairFrame()) return;
  const el = document.getElementById("__pair_config__");
  const config = el?.textContent ? parseOverlayConfig(el.textContent) : null;
  if (!config) return;

  const host = document.createElement("div");
  host.id = OVERLAY_HOST_ID;
  host.setAttribute("popover", "manual");
  host.style.cssText = FALLBACK_HOST_STYLE;
  ensureWindowGuard(OVERLAY_HOST_ID);
  document.documentElement.append(host);
  promoteOverlayHost(host);
  installProxyLinkInterceptor(config, host);
  ensureHighlightStyles(config.highlightColors);

  const shadow = host.attachShadow({ mode: "open" });
  for (const type of ISOLATED_SHADOW_EVENTS) {
    shadow.addEventListener(type, (ev) => ev.stopPropagation());
  }
  const style = document.createElement("style");
  style.textContent = OVERLAY_STYLES;
  const themeStyle = bootstrapOverlayTheme(config, host, shadow);
  const container = document.createElement("div");
  shadow.append(style, themeStyle, container);

  const dockActionRegistry = createDockActionRegistry(
    config.dockActions,
    config.settingsSections,
  );
  installOverlayApi(dockActionRegistry);
  initOverlayPrefs({
    initial: config.overlayPrefs,
    hubBase: resolveHubBase(config),
  });
  createRoot(container).render(
    <OverlayApp
      config={config}
      transport={createHttpTransport(config)}
      hostElement={host}
      dockActionRegistry={dockActionRegistry}
    />,
  );
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", mountOverlay, { once: true });
} else {
  mountOverlay();
}
