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
  OverlayOutlinePage,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { detectDocumentTheme } from "@ryansaxe/pair-protocol/page-theme";
import type { OverlaySyncState } from "./hooks/useOverlayState.ts";
import { readPositiveInt, readString, toRecord } from "./lib/decode.ts";
import {
  anchorMatchesRoute,
  canonicalizeRevisionHref,
  stripRevisionQuery,
} from "./route.ts";
import { readDefaultCommentMode } from "./state/overlayPrefs.ts";
import { readStorageJson, writeStorageJson } from "./state/storage.ts";
import type { OverlaySurface, selectSurfaceFlags } from "./state/surface.ts";
import { isCoarsePointer } from "./viewport.ts";

const DOCK_TOOLTIP_SUPPRESSED_SURFACES = new Set<OverlaySurface["kind"]>([
  "send",
  "outline",
  "compare",
  "comments",
  "sheet",
  "settings",
]);
const CONSOLE_HIDDEN_POPOVERS = new Set<OverlaySurface["kind"]>([
  "comments",
  "outline",
  "send",
]);
export const MODAL_BLOCKED_SURFACES = new Set<OverlaySurface["kind"]>([
  "stage",
  "lightbox",
  "sheet",
  "compare",
  "settings",
  "host-modal",
]);

const CAPTURE_STATUS_PILL: OverlaySyncState["statusPill"] = {
  tone: "accent",
  text: "Drag to capture region",
  actionLabel: "Cancel",
  action: { kind: "cancel_capture" },
  bypassSuppress: true,
};

export interface PastRevisionConsoleInfo {
  readonly currentRevision: number;
  readonly latestRevision: number;
  readonly latestHref: string;
  readonly prevHref: string | null;
  readonly nextHref: string | null;
}

export function shouldShowOutlineTrigger(
  config: OverlayConfig,
  liveOutline: OverlayOutlineConfig | undefined = config.outline,
): boolean {
  return config.hostOwnsNavigation !== true && Boolean(liveOutline);
}

function buildPastRevisionConsoleInfo(
  outline: OverlayOutlineConfig | undefined,
): PastRevisionConsoleInfo | null {
  if (!outline || outline.currentRevision >= outline.latestRevision) {
    return null;
  }
  const latestHref = stripRevisionQuery(outline.latestHref);
  const page = outline.pages.find((p) => p.current) ?? outline.pages[0];
  const asc = (page?.revisions ?? []).toSorted(
    (a, b) => a.revision - b.revision,
  );
  const idx = asc.findIndex((r) => r.revision === outline.currentRevision);
  const toHref = (i: number): string | null => {
    const entry = asc[i];
    return entry
      ? canonicalizeRevisionHref(entry.href, {
          revision: entry.revision,
          isLatest: entry.revision === outline.latestRevision,
        })
      : null;
  };
  return {
    currentRevision: outline.currentRevision,
    latestRevision: outline.latestRevision,
    latestHref,
    prevHref: idx > 0 ? toHref(idx - 1) : null,
    nextHref:
      (idx >= 0 ? toHref(idx + 1) : null) ??
      (outline.currentRevision + 1 === outline.latestRevision
        ? latestHref
        : null),
  };
}

const OUTLINE_SEEN_PREFIX = "pair-overlay:outline-seen:";

function readOutlineSeenRevisions(
  outlineId: string,
): Readonly<Record<string, number>> {
  const raw = outlineId
    ? toRecord(readStorageJson("local", `${OUTLINE_SEEN_PREFIX}${outlineId}`))
    : null;
  if (!raw) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) {
      out[k] = Math.floor(v);
    }
  }
  return out;
}

export function markOutlinePageSeen(
  outline: OverlayOutlineConfig | undefined,
): Readonly<Record<string, number>> {
  if (!outline) return {};
  const prev = readOutlineSeenRevisions(outline.id);
  const current = outline.pages.find((p) => p.current);
  if (!current) return prev;
  const nextVal = Math.max(prev[current.id] ?? 0, current.latestRevision);
  if (prev[current.id] === nextVal) return prev;
  const next: Record<string, number> = { ...prev, [current.id]: nextVal };
  writeStorageJson("local", `${OUTLINE_SEEN_PREFIX}${outline.id}`, next);
  return next;
}

export function isOutlinePageNew(
  page: OverlayOutlinePage,
  seen: Readonly<Record<string, number>>,
): boolean {
  if (page.current === true) return false;
  const seenRev = seen[page.id];
  return seenRev === undefined || page.latestRevision > seenRev;
}

export function resolveOutlineBadgeState(
  outline: OverlayOutlineConfig | undefined,
): {
  readonly seen: Readonly<Record<string, number>>;
  readonly badgeCount: number;
} {
  if (!outline) return { seen: {}, badgeCount: 0 };
  const seen = readOutlineSeenRevisions(outline.id);
  const badgeCount =
    outline.pages.length <= 1
      ? 0
      : outline.pages.filter((page) => isOutlinePageNew(page, seen)).length;
  return { seen, badgeCount };
}

function threadTargetsPage(
  thread: Thread,
  page: OverlayOutlinePage,
  outlineId: string,
): boolean {
  if (thread.anchor.pageId) return thread.anchor.pageId === page.id;
  return Boolean(
    thread.anchor.route &&
    anchorMatchesRoute(thread.anchor, page.href, outlineId),
  );
}

export function countUnreadRepliesForPage(opts: {
  readonly page: OverlayOutlinePage;
  readonly outlineId: string;
  readonly threads: readonly Thread[];
  readonly unreadThreadIds: ReadonlySet<string>;
}): number {
  let localCount = 0;
  for (const thread of opts.threads) {
    if (
      !thread.resolved &&
      opts.unreadThreadIds.has(thread.id) &&
      thread.messages.at(-1)?.author === "agent" &&
      threadTargetsPage(thread, opts.page, opts.outlineId)
    ) {
      localCount += 1;
    }
  }
  const serverCount = readPositiveInt(toRecord(opts.page)?.unreadCount);
  return Math.max(localCount, serverCount ?? 0);
}

export function buildOutlineExportHref(
  outline: OverlayOutlineConfig,
  hubBase: string,
): string {
  const activePage = outline.pages.find((p) => p.current) ?? outline.pages[0];
  const explicitId = activePage
    ? readString(toRecord(activePage) ?? {}, "artifactId")
    : undefined;
  let exportId = outline.id;
  if (explicitId) {
    exportId = explicitId;
  } else if (outline.kind === "collection" && activePage) {
    exportId = `${outline.id}--${activePage.id}`;
  }
  return `${hubBase.replace(/\/+$/, "")}/api/artifacts/${encodeURIComponent(exportId)}/export?rev=${outline.currentRevision}`;
}

function resolveConsoleStatus(
  pill: OverlaySyncState["statusPill"],
  pickMode: boolean,
  captureMode: boolean,
): OverlaySyncState["statusPill"] {
  if (captureMode) return CAPTURE_STATUS_PILL;
  if (!pickMode) return pill;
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

function resolveLiveStatusText(
  text: string | undefined,
  pickMode: boolean,
  captureMode: boolean,
): string {
  if (text) return text;
  if (captureMode) return "Screenshot capture mode active";
  return pickMode ? "Pick element to comment" : "";
}

function isConsoleHidden(input: {
  surface: OverlaySurface;
  sidebarOpen?: boolean;
  isSheetMode?: boolean;
  suppressStatusPill: boolean;
  consoleStatus: OverlaySyncState["statusPill"];
  pastRevision: PastRevisionConsoleInfo | null;
}): boolean {
  const { surface } = input;
  if (
    input.sidebarOpen ||
    MODAL_BLOCKED_SURFACES.has(surface.kind) ||
    CONSOLE_HIDDEN_POPOVERS.has(surface.kind) ||
    (input.isSheetMode && surface.kind === "popover")
  ) {
    return true;
  }
  return (
    input.suppressStatusPill &&
    !input.consoleStatus?.bypassSuppress &&
    !input.pastRevision
  );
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
}) {
  const { surface, sync, flags, pickMode, captureMode, outline } = input;
  const shieldActive = pickMode || captureMode;
  const consoleStatus = resolveConsoleStatus(
    sync.statusPill,
    pickMode,
    captureMode,
  );
  const pastRevision = shieldActive
    ? null
    : buildPastRevisionConsoleInfo(outline);
  const pastFallback = pastRevision
    ? `v${pastRevision.currentRevision} of ${pastRevision.latestRevision} · Read only`
    : undefined;
  return {
    commentActive: surface.kind === "idle",
    allowShiftCapture: !MODAL_BLOCKED_SURFACES.has(surface.kind) && !pickMode,
    selectionDisabled: flags.selectionDisabled || shieldActive,
    allowSelectionBar: flags.selectionBarAllowed && !shieldActive,
    consoleStatus,
    pastRevision,
    hideConsole: isConsoleHidden({
      surface,
      sidebarOpen: input.sidebarOpen,
      isSheetMode: input.isSheetMode,
      suppressStatusPill: input.suppressStatusPill,
      consoleStatus,
      pastRevision,
    }),
    hideDockTooltips: DOCK_TOOLTIP_SUPPRESSED_SURFACES.has(surface.kind),
    outlineKind: outline?.kind,
    outlineIsPast: Boolean(pastRevision),
    liveStatusText: resolveLiveStatusText(
      consoleStatus?.text ?? pastFallback,
      pickMode,
      captureMode,
    ),
  };
}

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

function isThemePresetId(raw: unknown): raw is ThemePresetId {
  return typeof raw === "string" && THEME_PRESET_IDS.some((p) => p === raw);
}

function isThemeMode(raw: unknown): raw is ThemeMode {
  return raw === "system" || raw === "light" || raw === "dark";
}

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

export function toDataFlag(active: boolean): "true" | undefined {
  return active ? "true" : undefined;
}

export const selectSheetMode = (snap: {
  readonly surfaceMode: "floating" | "sheet";
}): boolean => snap.surfaceMode === "sheet";

export const selectViewportLayoutKey = (snap: {
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly left: number;
  readonly coarse: boolean;
  readonly keyboardOpen: boolean;
}): string =>
  `${snap.width}x${snap.height}@${snap.left},${snap.top}:${snap.coarse ? 1 : 0}:${snap.keyboardOpen ? 1 : 0}`;

export function resolveActiveOpenThreadId(
  popoverThreadId: string | null,
  surfaceKind: OverlaySurface["kind"],
  workbenchThreadId: string | null,
): string | null {
  return (
    popoverThreadId ?? (surfaceKind === "sheet" ? workbenchThreadId : null)
  );
}

export function isDockPopoverSurface(kind: OverlaySurface["kind"]): boolean {
  return kind === "send" || kind === "outline" || kind === "comments";
}

export function resolveDefaultMode(readOnlyNotes: boolean): "note" | "ask" {
  return readOnlyNotes ? "ask" : readDefaultCommentMode();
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
