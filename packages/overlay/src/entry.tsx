/**
 * Browser entrypoint injected by the local server. Mounts the z-index/LTR-isolated
 * Shadow DOM overlay root with `popover="manual"` top-layer promotion, guarded
 * `dialog:modal` reparenting + restore on close/unmount, window.__PAIR_OVERLAY_API__
 * extensible dock bridge, and boots OverlayApp.
 */
import { options as preactOptions } from "preact";
import { createRoot } from "react-dom/client";
import type {
  OverlayConfig,
  OverlayOutlineConfig,
  OverlayOutlinePage,
  OverlayRevisionEntry,
  SendIntentOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { HighlightColorTokens } from "@ryansaxe/pair-protocol/user-theme";
import { OverlayApp } from "./App.tsx";
import { ensureHighlightStyles } from "./highlights.ts";
import { subscribeHostMutations } from "./lib/hostObserver.ts";
import {
  createDockActionRegistry,
  installOverlayApi,
  parseDockActionConfig,
  parseSettingsSections,
} from "./hostBridge.ts";
import {
  parseJsonRecord,
  readBool,
  readEnum,
  readList,
  readOptionalList,
  readOptionalString,
  readPositiveInt,
  readString,
  readStringArray,
  toRecord,
} from "./lib/decode.ts";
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
} from "./store/presentation.ts";
import { installPreviewMatchBridge } from "./previewBridge.ts";
import { resolveHubBase } from "./state/notifications.ts";
import {
  initOverlayPrefs,
  parseOverlayPrefsFromConfigPayload,
} from "./state/overlayPrefs.ts";
import compareCss from "./styles/compare.css";
import composerCss from "./styles/composer.css";
import dockCss from "./styles/dock.css";
import dockPopoversCss from "./styles/dock-popovers.css";
import hostModalCss from "./styles/host-modal.css";
import marksCss from "./styles/marks.css";
import panelsCss from "./styles/panels.css";
import richCss from "./styles/rich.css";
import sendSheetCss from "./styles/send-sheet.css";
import settingsCss from "./styles/settings.css";
import sheetControlsCss from "./styles/sheet-controls.css";
import sheetCss from "./styles/sheet.css";
import stageCss from "./styles/stage.css";
import surfacesCss from "./styles/surfaces.css";
import tokensCss from "./styles/tokens.css";
import topEdgeConsoleCss from "./styles/top-edge-console.css";
import workbenchHubsCss from "./styles/workbench-hubs.css";
import { createHttpTransport } from "./transport.ts";
import { readLayoutViewportSize } from "./viewport.ts";

// Flush passive effects right after commit instead of waiting a full rAF+timer
// frame, matching React 19 interactive listener/focus timing.
preactOptions.requestAnimationFrame = (cb): void => {
  queueMicrotask(cb);
};

const VALID_LIVENESS = new Set<"live" | "offline" | "archived">([
  "live",
  "offline",
  "archived",
]);
const VALID_EDGES = new Set<"left" | "right" | "top" | "bottom">([
  "left",
  "right",
  "top",
  "bottom",
]);
const VALID_OUTLINE_KINDS = new Set<"artifact" | "collection">([
  "artifact",
  "collection",
]);

function parseHighlightColors(raw: unknown): HighlightColorTokens | undefined {
  const rec = toRecord(raw);
  if (!rec) return undefined;
  const out: HighlightColorTokens = {};
  const la = readOptionalString(rec, "lightAccent");
  const da = readOptionalString(rec, "darkAccent");
  const ln = readOptionalString(rec, "lightNote");
  const dn = readOptionalString(rec, "darkNote");
  if (la) out.lightAccent = la;
  if (da) out.darkAccent = da;
  if (ln) out.lightNote = ln;
  if (dn) out.darkNote = dn;
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseSendIntentOption(raw: unknown): SendIntentOption | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = readOptionalString(rec, "id");
  const label = readOptionalString(rec, "label");
  if (!id || !label) return null;
  return {
    id,
    label,
    description: readString(rec, "description") ?? "",
    isDefault: rec.isDefault === true,
  };
}

function parseRevisionEntry(raw: unknown): OverlayRevisionEntry | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const revision = readPositiveInt(rec.revision);
  const createdAt = readString(rec, "createdAt");
  const href = readOptionalString(rec, "href");
  if (revision === null || createdAt === null || !href) return null;
  const entry: OverlayRevisionEntry = { revision, createdAt, href };
  const summary = readOptionalString(rec, "summary");
  const round = readPositiveInt(rec.round);
  if (summary) entry.summary = summary;
  if (round !== null) entry.round = round;
  if (rec.current === true) entry.current = true;
  return entry;
}

function parseOutlinePage(raw: unknown): OverlayOutlinePage | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = readOptionalString(rec, "id");
  const title = readString(rec, "title");
  const href = readOptionalString(rec, "href");
  const latestRevision = readPositiveInt(rec.latestRevision);
  const currentRevision = readPositiveInt(rec.currentRevision);
  if (
    !id ||
    title === null ||
    !href ||
    latestRevision === null ||
    currentRevision === null
  ) {
    return null;
  }
  return {
    id,
    title,
    href,
    latestRevision,
    currentRevision,
    revisions: readList(rec.revisions, parseRevisionEntry),
    ...(rec.current === true ? { current: true } : {}),
  };
}

function parseOutlineConfig(raw: unknown): OverlayOutlineConfig | undefined {
  const rec = toRecord(raw);
  if (!rec) return undefined;
  const kind = readEnum(rec.kind, VALID_OUTLINE_KINDS);
  const id = readOptionalString(rec, "id");
  const title = readString(rec, "title");
  const latestHref = readOptionalString(rec, "latestHref");
  const currentRevision = readPositiveInt(rec.currentRevision);
  const latestRevision = readPositiveInt(rec.latestRevision);
  if (
    !kind ||
    !id ||
    title === null ||
    !latestHref ||
    currentRevision === null ||
    latestRevision === null
  ) {
    return undefined;
  }
  const pages = readList(rec.pages, parseOutlinePage);
  if (pages.length === 0) return undefined;
  return {
    kind,
    id,
    title,
    currentRevision,
    latestRevision,
    latestHref,
    pages,
  };
}

function parseOverlayConfig(raw: string): OverlayConfig | null {
  const rec = parseJsonRecord(raw);
  if (!rec) return null;
  const artifactId = readOptionalString(rec, "artifactId");
  const apiBase = readOptionalString(rec, "apiBase");
  if (!artifactId || !apiBase) return null;
  const frameEdges = readOptionalList(
    rec.frameEdges,
    (v) => readEnum(v, VALID_EDGES) ?? null,
  );
  return {
    artifactId,
    apiBase,
    title: readString(rec, "title") ?? "",
    revision: typeof rec.revision === "number" ? rec.revision : 1,
    hasPrevious: rec.hasPrevious === true,
    themeCss: readOptionalString(rec, "themeCss"),
    highlightColors: parseHighlightColors(rec.highlightColors),
    proxyOrigin: readOptionalString(rec, "proxyOrigin"),
    ignoreSelectors: readStringArray(rec.ignoreSelectors),
    dockActions: readOptionalList(rec.dockActions, parseDockActionConfig),
    settingsSections: parseSettingsSections(rec.settingsSections),
    sendIntents: readOptionalList(rec.sendIntents, parseSendIntentOption),
    liveness: readEnum(rec.liveness, VALID_LIVENESS),
    handoffPrompt: readOptionalString(rec, "handoffPrompt"),
    namespace: readOptionalString(rec, "namespace"),
    scopeLabel: readOptionalString(rec, "scopeLabel"),
    revisionLabel: readOptionalString(rec, "revisionLabel"),
    hubBase: readOptionalString(rec, "hubBase"),
    revisionHrefTemplate: readOptionalString(rec, "revisionHrefTemplate"),
    hideRevisionFooter: readBool(rec, "hideRevisionFooter"),
    readOnlyNotes: readBool(rec, "readOnlyNotes"),
    sendDisabledReason: readOptionalString(rec, "sendDisabledReason"),
    scopeCommentsByRevision: readBool(rec, "scopeCommentsByRevision"),
    suppressStatusPill: readBool(rec, "suppressStatusPill"),
    hostOwnsNavigation: readBool(rec, "hostOwnsNavigation"),
    frameSelector: readOptionalString(rec, "frameSelector"),
    frameEdges,
    outline: parseOutlineConfig(rec.outline),
    overlayPrefs:
      parseOverlayPrefsFromConfigPayload({ overlay: rec.overlayPrefs }) ??
      undefined,
  };
}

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
const FALLBACK_HOST_STYLE =
  "all: initial !important; position: absolute !important; top: 0 !important; left: 0 !important; width: 0 !important; height: 0 !important; z-index: 2147483647 !important; direction: ltr !important; unicode-bidi: isolate !important; pointer-events: none !important;";
const TOP_LAYER_HOST_STYLE =
  "all: initial !important; position: fixed !important; inset: 0 !important; width: auto !important; height: auto !important; border: none !important; padding: 0 !important; margin: 0 !important; background: transparent !important; overflow: visible !important; pointer-events: none !important; z-index: 2147483647 !important; direction: ltr !important; unicode-bidi: isolate !important;";

function applyHostLayerStyle(host: HTMLElement, cssText: string): void {
  const prev = host.style.getPropertyValue("--pair-bar-b");
  host.style.cssText = cssText;
  if (prev) host.style.setProperty("--pair-bar-b", prev);
}

function findTopmostModalDialog(host: HTMLElement): HTMLDialogElement | null {
  let topmost: HTMLDialogElement | null = null;
  for (const node of document.querySelectorAll("dialog[open]")) {
    if (!(node instanceof HTMLDialogElement) || host.contains(node)) continue;
    let modal = node.open;
    try {
      modal = node.matches(":modal");
    } catch {
      // Fallback to open attribute
    }
    if (modal) topmost = node;
  }
  return topmost;
}

function hasDialogNode(n: Node): boolean {
  return (
    n instanceof Element &&
    (n.tagName === "DIALOG" || n.querySelector("dialog") !== null)
  );
}

function hasDialogMutation(
  records: readonly MutationRecord[],
  host: HTMLElement,
): boolean {
  if (!host.isConnected) return true;
  for (const rec of records) {
    if (host.contains(rec.target)) continue;
    if (
      rec.type === "attributes" &&
      rec.target instanceof Element &&
      rec.target.tagName === "DIALOG"
    ) {
      return true;
    }
    if (
      rec.type === "childList" &&
      (Array.from(rec.addedNodes).some(hasDialogNode) ||
        Array.from(rec.removedNodes).some(hasDialogNode))
    ) {
      return true;
    }
  }
  return false;
}

function promoteOverlayHost(host: HTMLElement): void {
  let inTopLayer = false;
  let reparenting = false;
  let activeDialog: HTMLDialogElement | null = null;

  const syncScrollVars = (): void => {
    if (!inTopLayer) return;
    host.style.setProperty("--pair-scroll-x", `${-window.scrollX}px`);
    host.style.setProperty("--pair-scroll-y", `${-window.scrollY}px`);
  };
  const applyFallback = (): void => {
    try {
      if (host.matches(":popover-open")) host.hidePopover();
    } catch {
      // Ignore browsers without popover API
    }
    host.removeAttribute("popover");
    applyHostLayerStyle(host, FALLBACK_HOST_STYLE);
    host.style.setProperty("--pair-scroll-x", "0px");
    host.style.setProperty("--pair-scroll-y", "0px");
    inTopLayer = false;
  };
  const applyLayer = (useTopLayer: boolean): void => {
    if (!useTopLayer || typeof host.showPopover !== "function") {
      applyFallback();
      return;
    }
    host.setAttribute("popover", "manual");
    applyHostLayerStyle(host, TOP_LAYER_HOST_STYLE);
    try {
      if (host.matches(":popover-open")) host.hidePopover();
      host.showPopover();
      inTopLayer = true;
      syncScrollVars();
    } catch {
      applyFallback();
    }
  };
  const moveHostTo = (parent: Element, useTopLayer: boolean): void => {
    if (host.parentElement === parent && host.isConnected) {
      applyLayer(useTopLayer);
      return;
    }
    const prevFocus =
      host.shadowRoot?.activeElement instanceof HTMLElement
        ? host.shadowRoot.activeElement
        : null;
    reparenting = true;
    try {
      parent.append(host);
      applyLayer(useTopLayer);
      if (prevFocus?.isConnected) prevFocus.focus({ preventScroll: true });
    } finally {
      reparenting = false;
    }
  };

  function syncReparent(): void {
    if (reparenting) return;
    const modal = findTopmostModalDialog(host);
    if (activeDialog && activeDialog !== modal) {
      activeDialog.removeEventListener("close", syncReparent);
      activeDialog.removeEventListener("cancel", syncReparent);
      activeDialog = null;
    }
    if (modal) {
      if (activeDialog !== modal) {
        activeDialog = modal;
        modal.addEventListener("close", syncReparent);
        modal.addEventListener("cancel", syncReparent);
      }
      moveHostTo(modal, true);
      return;
    }
    moveHostTo(document.documentElement, false);
  }

  window.addEventListener("scroll", syncScrollVars, { passive: true });
  window.addEventListener("resize", syncScrollVars, { passive: true });
  syncReparent();
  subscribeHostMutations(
    (records) => {
      if (!reparenting && hasDialogMutation(records, host)) syncReparent();
    },
    { types: ["childList", "attributes"], attributes: ["open"] },
  );
}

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

function maxDocumentScrollY(): number {
  return Math.max(
    0,
    document.documentElement.scrollHeight - readLayoutViewportSize().height,
  );
}

function installCompareScrollSyncBridge(): void {
  let applyingRemote = false;
  let clearTimer: number | null = null;
  window.addEventListener(
    "scroll",
    () => {
      if (applyingRemote) return;
      const max = maxDocumentScrollY();
      try {
        window.parent.postMessage(
          {
            type: "pair-compare-scroll",
            ratio: max > 0 ? window.scrollY / max : 0,
          },
          "*",
        );
      } catch {
        // Ignore detached parent
      }
    },
    { passive: true },
  );
  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window.parent) return;
    const rec = toRecord(event.data);
    if (rec?.type !== "pair-compare-scroll-to") return;
    const ratio = rec.ratio;
    if (typeof ratio !== "number" || !Number.isFinite(ratio)) return;
    const targetY = Math.round(
      Math.min(1, Math.max(0, ratio)) * maxDocumentScrollY(),
    );
    if (Math.abs(window.scrollY - targetY) <= 1) return;
    applyingRemote = true;
    window.scrollTo(window.scrollX, targetY);
    if (clearTimer !== null) window.clearTimeout(clearTimer);
    clearTimer = window.setTimeout(() => {
      clearTimer = null;
      applyingRemote = false;
    }, 60);
  });
}

const OVERLAY_STYLES = [
  tokensCss,
  surfacesCss,
  dockCss,
  topEdgeConsoleCss,
  panelsCss,
  composerCss,
  richCss,
  sheetCss,
  sheetControlsCss,
  sendSheetCss,
  dockPopoversCss,
  compareCss,
  settingsCss,
  hostModalCss,
  workbenchHubsCss,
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
