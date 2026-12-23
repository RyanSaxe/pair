/**
 * Browser entrypoint injected by the local server. Mounts the z-index/LTR-isolated
 * Shadow DOM overlay root with `popover="manual"` top-layer promotion, guarded
 * `dialog:modal` reparenting + restore on close/unmount, window.__PAIR_OVERLAY_API__
 * extensible dock bridge, subtle bottom clearance on raw HTML pages, and boots
 * OverlayApp.
 */
import { options as preactOptions } from "preact";
import { createRoot } from "react-dom/client";
import type {
  DockActionConfig,
  OverlayConfig,
  OverlayOutlineConfig,
  OverlayOutlinePage,
  OverlayRevisionEntry,
  SendIntentOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { HighlightColorTokens } from "@ryansaxe/pair-protocol/user-theme";
import { OverlayApp } from "./App.tsx";
import { OVERLAY_HOST_ID } from "./chromeIgnore.ts";
import {
  initOverlayPrefs,
  parseOverlayPrefsFromConfigPayload,
} from "./state/overlayPrefs.ts";
import {
  createDockActionRegistry,
  installOverlayApi,
  parseDockActionConfig,
  parseSettingsSections,
} from "./dockActions.ts";
import { ensureHighlightStyles } from "./highlights.ts";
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
} from "./overlayPresentation.ts";
import { installPreviewMatchBridge } from "./previewBridge.ts";
import { resolveHubBase } from "./state/notifications.ts";
import { readLayoutViewportSize } from "./viewport.ts";
import commentsDrawerCss from "./styles/comments-drawer.css";
import compareCss from "./styles/compare.css";
import composerCss from "./styles/composer.css";
import dockCss from "./styles/dock.css";
import dockSelectionCss from "./styles/dock-selection.css";
import hostModalCss from "./styles/host-modal.css";
import inboxCss from "./styles/inbox.css";
import marksCss from "./styles/marks.css";
import outlineCss from "./styles/outline.css";
import reactionsCss from "./styles/reactions.css";
import panelsCss from "./styles/panels.css";
import richCss from "./styles/rich.css";
import sendSheetCss from "./styles/send-sheet.css";
import settingsCss from "./styles/settings.css";
import sheetFiltersCss from "./styles/sheet-filters.css";
import sheetResponsiveCss from "./styles/sheet-responsive.css";
import sheetSearchCss from "./styles/sheet-search.css";
import sheetCss from "./styles/sheet.css";
import stageCss from "./styles/stage.css";
import topEdgeConsoleCss from "./styles/top-edge-console.css";
import topEdgeDrawerCss from "./styles/top-edge-drawer.css";
import mobileBarsCss from "./styles/mobile-bars.css";
import workbenchHubsCss from "./styles/workbench-hubs.css";
import surfaceResizeCss from "./styles/surface-resize.css";
import surfaceChromeCss from "./styles/surface-chrome.css";
import surfaceStageCss from "./styles/surface-stage.css";
import tokensCss from "./styles/tokens.css";
import { createHttpTransport } from "./transport.ts";
import { ensureWindowGuard } from "./windowGuard.ts";

// Flush passive effects right after commit instead of waiting a full rAF+timer
// frame, matching React 19 interactive listener/focus timing.
preactOptions.requestAnimationFrame = (cb): void => {
  queueMicrotask(cb);
};

function stringProp(obj: Record<string, unknown>, key: string): string | null {
  const value = obj[key];
  return typeof value === "string" ? value : null;
}

function parseHighlightColors(raw: unknown): HighlightColorTokens | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const rec: Record<string, unknown> = { ...raw };
  const out: HighlightColorTokens = {};
  const la = stringProp(rec, "lightAccent");
  const da = stringProp(rec, "darkAccent");
  const ln = stringProp(rec, "lightNote");
  const dn = stringProp(rec, "darkNote");
  if (la) out.lightAccent = la;
  if (da) out.darkAccent = da;
  if (ln) out.lightNote = ln;
  if (dn) out.darkNote = dn;
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseStringArray(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw.filter(
    (item): item is string => typeof item === "string" && item.length > 0,
  );
  return list.length > 0 ? list : undefined;
}

function parseDockActions(raw: unknown): DockActionConfig[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw
    .map(parseDockActionConfig)
    .filter((item): item is DockActionConfig => item !== null);
  return list.length > 0 ? list : undefined;
}

function parseSendIntentOption(raw: unknown): SendIntentOption | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const rec: Record<string, unknown> = { ...raw };
  const id = stringProp(rec, "id");
  const label = stringProp(rec, "label");
  if (!id || !label) return null;
  return {
    id,
    label,
    description: stringProp(rec, "description") ?? "",
    isDefault: rec.isDefault === true,
  };
}

function parseSendIntents(raw: unknown): SendIntentOption[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw
    .map(parseSendIntentOption)
    .filter((item): item is SendIntentOption => item !== null);
  return list.length > 0 ? list : undefined;
}

function parseLiveness(
  raw: unknown,
): "live" | "offline" | "archived" | undefined {
  if (raw === "live" || raw === "offline" || raw === "archived") return raw;
  return undefined;
}

function parseJsonRecord(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return null;
    }
    return { ...parsed };
  } catch {
    return null;
  }
}

function optionalStringProp(
  obj: Record<string, unknown>,
  key: string,
): string | undefined {
  return stringProp(obj, key) ?? undefined;
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  return { ...raw };
}

function positiveIntProp(
  obj: Record<string, unknown>,
  key: string,
): number | null {
  const val = obj[key];
  return typeof val === "number" && Number.isSafeInteger(val) && val > 0
    ? val
    : null;
}

function parseRevisionEntry(raw: unknown): OverlayRevisionEntry | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const revision = positiveIntProp(rec, "revision");
  const createdAt = stringProp(rec, "createdAt");
  const href = stringProp(rec, "href");
  if (revision === null || createdAt === null || !href) return null;
  const entry: OverlayRevisionEntry = { revision, createdAt, href };
  const summary = optionalStringProp(rec, "summary");
  if (summary) entry.summary = summary;
  const round = positiveIntProp(rec, "round");
  if (round !== null) entry.round = round;
  if (rec.current === true) entry.current = true;
  return entry;
}

function parseOutlinePage(raw: unknown): OverlayOutlinePage | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const id = stringProp(rec, "id");
  const title = stringProp(rec, "title");
  const href = stringProp(rec, "href");
  if (!id || title === null || !href) return null;
  const latestRevision = positiveIntProp(rec, "latestRevision");
  const currentRevision = positiveIntProp(rec, "currentRevision");
  if (latestRevision === null || currentRevision === null) return null;
  const rawRevs = Array.isArray(rec.revisions) ? rec.revisions : [];
  const revisions = rawRevs
    .map(parseRevisionEntry)
    .filter((item): item is OverlayRevisionEntry => item !== null);
  const page: OverlayOutlinePage = {
    id,
    title,
    href,
    latestRevision,
    currentRevision,
    revisions,
  };
  if (rec.current === true) page.current = true;
  return page;
}

function parseOutlineKind(raw: unknown): "artifact" | "collection" | null {
  return raw === "artifact" || raw === "collection" ? raw : null;
}

function parseOutlineConfig(raw: unknown): OverlayOutlineConfig | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const kind = parseOutlineKind(rec.kind);
  const id = stringProp(rec, "id");
  const title = stringProp(rec, "title");
  const latestHref = stringProp(rec, "latestHref");
  if (!kind || !id || title === null || !latestHref) return undefined;
  const currentRevision = positiveIntProp(rec, "currentRevision");
  const latestRevision = positiveIntProp(rec, "latestRevision");
  if (currentRevision === null || latestRevision === null) return undefined;
  const rawPages = Array.isArray(rec.pages) ? rec.pages : [];
  const pages = rawPages
    .map(parseOutlinePage)
    .filter((item): item is OverlayOutlinePage => item !== null);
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

function optionalBoolProp(
  obj: Record<string, unknown>,
  key: string,
): boolean | undefined {
  const value = obj[key];
  return typeof value === "boolean" ? value : undefined;
}

function parseFrameEdges(
  raw: unknown,
): readonly ("left" | "right" | "top" | "bottom")[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const valid = raw.filter(
    (v): v is "left" | "right" | "top" | "bottom" =>
      v === "left" || v === "right" || v === "top" || v === "bottom",
  );
  return valid.length > 0 ? valid : undefined;
}

function parseOverlayConfig(raw: string): OverlayConfig | null {
  const record = parseJsonRecord(raw);
  if (!record) return null;
  const artifactId = stringProp(record, "artifactId");
  const apiBase = stringProp(record, "apiBase");
  if (!artifactId || !apiBase) return null;
  return {
    artifactId,
    apiBase,
    title: stringProp(record, "title") ?? "",
    revision: typeof record.revision === "number" ? record.revision : 1,
    hasPrevious: record.hasPrevious === true,
    themeCss: optionalStringProp(record, "themeCss"),
    highlightColors: parseHighlightColors(record.highlightColors),
    proxyOrigin: optionalStringProp(record, "proxyOrigin"),
    ignoreSelectors: parseStringArray(record.ignoreSelectors),
    dockActions: parseDockActions(record.dockActions),
    settingsSections: parseSettingsSections(record.settingsSections),
    sendIntents: parseSendIntents(record.sendIntents),
    liveness: parseLiveness(record.liveness),
    handoffPrompt: optionalStringProp(record, "handoffPrompt"),
    namespace: optionalStringProp(record, "namespace"),
    scopeLabel: optionalStringProp(record, "scopeLabel"),
    revisionLabel: optionalStringProp(record, "revisionLabel"),
    hubBase: optionalStringProp(record, "hubBase"),
    revisionHrefTemplate: optionalStringProp(record, "revisionHrefTemplate"),
    hideRevisionFooter: optionalBoolProp(record, "hideRevisionFooter"),
    readOnlyNotes: optionalBoolProp(record, "readOnlyNotes"),
    sendDisabledReason: optionalStringProp(record, "sendDisabledReason"),
    scopeCommentsByRevision: optionalBoolProp(
      record,
      "scopeCommentsByRevision",
    ),
    suppressStatusPill: optionalBoolProp(record, "suppressStatusPill"),
    hostOwnsNavigation: optionalBoolProp(record, "hostOwnsNavigation"),
    frameSelector: optionalStringProp(record, "frameSelector"),
    frameEdges: parseFrameEdges(record.frameEdges),
    outline: parseOutlineConfig(record.outline),
    overlayPrefs:
      parseOverlayPrefsFromConfigPayload({ overlay: record.overlayPrefs }) ??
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

function isolateShadowEvents(shadow: ShadowRoot): void {
  for (const type of ISOLATED_SHADOW_EVENTS) {
    shadow.addEventListener(type, (event) => {
      event.stopPropagation();
    });
  }
}

const FALLBACK_HOST_STYLE =
  "all: initial !important; position: absolute !important; top: 0 !important; left: 0 !important; width: 0 !important; height: 0 !important; z-index: 2147483647 !important; direction: ltr !important; unicode-bidi: isolate !important; pointer-events: none !important;";

const TOP_LAYER_HOST_STYLE =
  "all: initial !important; position: fixed !important; inset: 0 !important; width: auto !important; height: auto !important; border: none !important; padding: 0 !important; margin: 0 !important; background: transparent !important; overflow: visible !important; pointer-events: none !important; z-index: 2147483647 !important; direction: ltr !important; unicode-bidi: isolate !important;";

function applyHostLayerStyle(host: HTMLElement, cssText: string): void {
  const prevBarBottom = host.style.getPropertyValue("--pair-bar-b");
  host.style.cssText = cssText;
  if (prevBarBottom) host.style.setProperty("--pair-bar-b", prevBarBottom);
}

function showHostPopover(host: HTMLElement): boolean {
  if (typeof host.showPopover !== "function") return false;
  try {
    if (host.matches(":popover-open")) host.hidePopover();
    host.showPopover();
    return true;
  } catch {
    return false;
  }
}

function isModalDialog(dialog: HTMLDialogElement): boolean {
  try {
    return dialog.matches(":modal");
  } catch {
    return dialog.open;
  }
}

function findTopmostModalDialog(host: HTMLElement): HTMLDialogElement | null {
  const dialogs = document.querySelectorAll("dialog[open]");
  let topmost: HTMLDialogElement | null = null;
  for (const node of dialogs) {
    if (!(node instanceof HTMLDialogElement)) continue;
    if (host.contains(node)) continue;
    if (isModalDialog(node)) topmost = node;
  }
  return topmost;
}

function hasDialogInNode(node: Node): boolean {
  if (!(node instanceof Element)) return false;
  if (node.tagName === "DIALOG") return true;
  return node.querySelector("dialog") !== null;
}

function hasRelevantDialogMutation(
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
      (Array.from(rec.addedNodes).some(hasDialogInNode) ||
        Array.from(rec.removedNodes).some(hasDialogInNode))
    ) {
      return true;
    }
  }
  return false;
}

function promoteOverlayHost(host: HTMLElement): void {
  let inTopLayer = false;
  const syncScrollVars = (): void => {
    if (!inTopLayer) return;
    host.style.setProperty("--pair-scroll-x", `${-window.scrollX}px`);
    host.style.setProperty("--pair-scroll-y", `${-window.scrollY}px`);
  };
  const applyFallbackLayer = (): void => {
    try {
      if (host.matches(":popover-open")) host.hidePopover();
    } catch {
      // Ignore browsers without :popover-open or popover support
    }
    host.removeAttribute("popover");
    applyHostLayerStyle(host, FALLBACK_HOST_STYLE);
    host.style.setProperty("--pair-scroll-x", "0px");
    host.style.setProperty("--pair-scroll-y", "0px");
    inTopLayer = false;
  };
  const applyTopLayer = (): void => {
    if (typeof host.showPopover !== "function") {
      applyFallbackLayer();
      return;
    }
    host.setAttribute("popover", "manual");
    applyHostLayerStyle(host, TOP_LAYER_HOST_STYLE);
    if (showHostPopover(host)) {
      inTopLayer = true;
      syncScrollVars();
      return;
    }
    applyFallbackLayer();
  };

  let reparenting = false;
  let activeDialog: HTMLDialogElement | null = null;

  const detachDialogListeners = (): void => {
    if (!activeDialog) return;
    activeDialog.removeEventListener("close", syncReparent);
    activeDialog.removeEventListener("cancel", syncReparent);
    activeDialog = null;
  };

  const moveHostTo = (parent: Element, useTopLayer: boolean): void => {
    const applyLayer = useTopLayer ? applyTopLayer : applyFallbackLayer;
    if (host.parentElement === parent && host.isConnected) {
      applyLayer();
      return;
    }
    const prevFocus =
      host.shadowRoot?.activeElement instanceof HTMLElement
        ? host.shadowRoot.activeElement
        : null;
    reparenting = true;
    try {
      parent.append(host);
      applyLayer();
      if (prevFocus?.isConnected) {
        prevFocus.focus({ preventScroll: true });
      }
    } finally {
      reparenting = false;
    }
  };

  function syncReparent(): void {
    if (reparenting) return;
    const modal = findTopmostModalDialog(host);
    if (modal) {
      if (activeDialog !== modal) {
        detachDialogListeners();
        activeDialog = modal;
        modal.addEventListener("close", syncReparent);
        modal.addEventListener("cancel", syncReparent);
      }
      moveHostTo(modal, true);
      return;
    }
    detachDialogListeners();
    moveHostTo(document.documentElement, false);
  }

  window.addEventListener("scroll", syncScrollVars, { passive: true });
  window.addEventListener("resize", syncScrollVars, { passive: true });
  syncReparent();

  const observer = new MutationObserver((records) => {
    if (reparenting) return;
    if (hasRelevantDialogMutation(records, host)) syncReparent();
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["open"],
  });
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
    const base = `/a/${encodeURIComponent(artifactId)}`;
    const path = targetUrl.pathname.startsWith("/")
      ? targetUrl.pathname
      : `/${targetUrl.pathname}`;
    return `${base}${path}${targetUrl.search}${targetUrl.hash}`;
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
    if (!isPlainPrimaryClick(event)) return;
    if (event.composedPath().includes(hostElement)) return;
    const anchor =
      event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!(anchor instanceof HTMLAnchorElement)) return;
    const rewritten = rewriteProxyHref(anchor, proxyOrigin, artifactId);
    if (!rewritten) return;
    event.preventDefault();
    window.location.assign(rewritten);
  });
}

function syncExternalPageThemeFromServer(
  config: OverlayConfig,
  host: HTMLElement,
): void {
  const hubBase = resolveHubBase(config);
  let userChanged = false;
  const markChanged = (): void => {
    userChanged = true;
  };
  window.addEventListener(OVERLAY_THEME_CHANGED_EVENT, markChanged, {
    once: true,
  });
  void fetch(`${hubBase}/api/config`, {
    headers: { Accept: "application/json" },
  })
    .then((res) => (res.ok ? res.json() : null))
    .then((raw: unknown) => {
      window.removeEventListener(OVERLAY_THEME_CHANGED_EVENT, markChanged);
      if (userChanged) return;
      const parsed = parseThemeConfigResponse(raw);
      if (parsed) applyOverlayThemeToDom(parsed, host);
    })
    .catch(() => {
      window.removeEventListener(OVERLAY_THEME_CHANGED_EVENT, markChanged);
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
    syncExternalPageThemeFromServer(config, host);
  }
  return themeStyle;
}

function isNestedInsidePairFrame(): boolean {
  try {
    if (window.self === window.top) return false;
    let cur: Window = window;
    while (cur !== cur.parent) {
      cur = cur.parent;
      const doc = cur.document;
      if (
        doc.getElementById(OVERLAY_HOST_ID) ||
        doc.getElementById("__pair_config__")
      ) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function isPreviewEmbedFrame(): boolean {
  try {
    return (
      window.self !== window.top &&
      new URLSearchParams(window.location.search).get("__pair_preview") === "1"
    );
  } catch {
    return false;
  }
}

function installCompareScrollSyncBridge(): void {
  let applyingRemote = false;
  let clearTimer: number | null = null;
  window.addEventListener(
    "scroll",
    () => {
      if (applyingRemote) return;
      const doc = document.documentElement;
      const maxScroll = Math.max(
        0,
        doc.scrollHeight - readLayoutViewportSize().height,
      );
      const ratio = maxScroll > 0 ? window.scrollY / maxScroll : 0;
      try {
        window.parent.postMessage({ type: "pair-compare-scroll", ratio }, "*");
      } catch {
        // Ignore detached parent window
      }
    },
    { passive: true },
  );
  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window.parent) return;
    if (typeof event.data !== "object" || event.data === null) return;
    if (Reflect.get(event.data, "type") !== "pair-compare-scroll-to") return;
    const rawRatio: unknown = Reflect.get(event.data, "ratio");
    if (typeof rawRatio !== "number" || !Number.isFinite(rawRatio)) return;
    const doc = document.documentElement;
    const maxScroll = Math.max(
      0,
      doc.scrollHeight - readLayoutViewportSize().height,
    );
    const targetY = Math.round(Math.min(1, Math.max(0, rawRatio)) * maxScroll);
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

function mountOverlay(): void {
  if (document.getElementById(OVERLAY_HOST_ID)) return;
  if (isPreviewEmbedFrame()) {
    installPreviewMatchBridge();
    installCompareScrollSyncBridge();
    return;
  }
  if (isNestedInsidePairFrame()) return;
  const el = document.getElementById("__pair_config__");
  if (!el?.textContent) return;
  const config = parseOverlayConfig(el.textContent);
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
  isolateShadowEvents(shadow);
  const style = document.createElement("style");
  const cssBlocks = [
    tokensCss,
    surfaceStageCss,
    surfaceChromeCss,
    dockCss,
    dockSelectionCss,
    topEdgeConsoleCss,
    topEdgeDrawerCss,
    mobileBarsCss,
    panelsCss,
    composerCss,
    reactionsCss,
    richCss,
    sheetCss,
    sheetResponsiveCss,
    sheetFiltersCss,
    sheetSearchCss,
    sendSheetCss,
    outlineCss,
    compareCss,
    commentsDrawerCss,
    settingsCss,
    hostModalCss,
    surfaceResizeCss,
    workbenchHubsCss,
    inboxCss,
    marksCss,
    stageCss,
  ];
  style.textContent = cssBlocks.join("\n");
  const themeStyle = bootstrapOverlayTheme(config, host, shadow);
  const container = document.createElement("div");
  shadow.append(style, themeStyle, container);

  const dockActionRegistry = createDockActionRegistry(
    config.dockActions,
    config.settingsSections,
  );
  installOverlayApi(dockActionRegistry);

  const hubBase = resolveHubBase(config);
  initOverlayPrefs({ initial: config.overlayPrefs, hubBase });
  const transport = createHttpTransport(config);
  const root = createRoot(container);
  root.render(
    <OverlayApp
      config={config}
      transport={transport}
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
