/**
 * Browser entrypoint the local server injects: mounts the isolated Shadow DOM
 * host, installs the host page API, and renders OverlayApp.
 */
import { options as preactOptions } from "preact";
import { createRoot } from "react-dom/client";
import type { OverlayConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { OverlayApp } from "./App.tsx";
import { ensureHighlightStyles } from "./highlights.ts";
import {
  installCompareScrollSyncBridge,
  installPreviewMatchBridge,
} from "./previewBridge.ts";
import {
  createDockActionRegistry,
  installOverlayApi,
  FALLBACK_HOST_STYLE,
  promoteOverlayHost,
} from "./hostBridge.ts";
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
import { getHubConfigStore } from "./hub/hubConnection.ts";
import { acquireRootOverflowLock } from "./hooks/useModalFocus.ts";
import { resolveHubBase } from "./state/notifications.ts";
import { registerRootScrollLockProvider } from "./state/surfaceStack.ts";
import { consumeCrossDocNavTransition, navigateHostOrAssign } from "./route.ts";
import { parseOverlayConfig } from "./overlayConfig.ts";
import { initOverlayPrefs } from "./state/overlayPrefs.ts";
import baseCss from "./styles/base.css";
import commentsCss from "./styles/comments.css";
import composerCss from "./styles/composer.css";
import consoleCss from "./styles/console.css";
import consoleDrawerCss from "./styles/console-drawer.css";
import dockCss from "./styles/dock.css";
import dockMenusCss from "./styles/dock-menus.css";
import marksCss from "./styles/marks.css";
import popoverCss from "./styles/popover.css";
import replyInlineCss from "./styles/reply-inline.css";
import sendCss from "./styles/send.css";
import swipeActionsCss from "./styles/swipe-actions.css";
import settingsCss from "./styles/settings.css";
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
    navigateHostOrAssign(rewritten);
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
    void getHubConfigStore(resolveHubBase(config))
      .ensureLoaded()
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
  surfacesCss,
  dockCss,
  dockMenusCss,
  consoleCss,
  consoleDrawerCss,
  popoverCss,
  threadCss,
  replyInlineCss,
  composerCss,
  workbenchCss,
  workbenchPaneCss,
  workbenchControlsCss,
  workbenchHubsCss,
  commentsCss,
  sendCss,
  swipeActionsCss,
  settingsCss,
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
  registerRootScrollLockProvider(acquireRootOverflowLock);
  installOverlayApi(dockActionRegistry);
  initOverlayPrefs({
    initial: config.overlayPrefs,
    hubBase: resolveHubBase(config),
  });
  mountOverlayApp({ config, host, container, dockActionRegistry });
}

function parseRetargetConfig(event: Event): OverlayConfig | null {
  const detail: unknown = event instanceof CustomEvent ? event.detail : null;
  if (typeof detail !== "object" || detail === null) return null;
  const rawConfig: unknown = Reflect.get(detail, "config");
  if (typeof rawConfig !== "object" || rawConfig === null) return null;
  try {
    return parseOverlayConfig(JSON.stringify(rawConfig));
  } catch {
    return null;
  }
}

function createNavSettledMarker(host: HTMLElement): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (): void => {
    host.dataset.navSettled = "true";
    clearTimeout(timer);
    timer = setTimeout(() => {
      delete host.dataset.navSettled;
    }, 200);
  };
}

function mountOverlayApp(options: {
  readonly config: OverlayConfig;
  readonly host: HTMLElement;
  readonly container: HTMLElement;
  readonly dockActionRegistry: ReturnType<typeof createDockActionRegistry>;
}): void {
  const { config, host, container, dockActionRegistry } = options;
  const markNavSettled = createNavSettledMarker(host);
  if (consumeCrossDocNavTransition()) markNavSettled();

  const root = createRoot(container);
  let activeArtifactId = config.artifactId;
  const renderOverlay = (nextConfig: OverlayConfig): void => {
    activeArtifactId = nextConfig.artifactId;
    root.render(
      <OverlayApp
        key={nextConfig.artifactId}
        config={nextConfig}
        transport={createHttpTransport(nextConfig)}
        hostElement={host}
        dockActionRegistry={dockActionRegistry}
      />,
    );
  };
  renderOverlay(config);

  window.addEventListener("pair-overlay:retarget", (event) => {
    const nextConfig = parseRetargetConfig(event);
    if (!nextConfig || nextConfig.artifactId === activeArtifactId) return;
    const cfgEl = document.getElementById("__pair_config__");
    if (cfgEl) cfgEl.textContent = JSON.stringify(nextConfig);
    Reflect.set(window, "__PAIR_OVERLAY_CONFIG__", nextConfig);
    dockActionRegistry.replaceDefaults(
      nextConfig.dockActions ?? [],
      nextConfig.settingsSections ?? [],
    );
    markNavSettled();
    renderOverlay(nextConfig);
    window.dispatchEvent(new CustomEvent("pair-overlay:ready"));
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", mountOverlay, { once: true });
} else {
  mountOverlay();
}
