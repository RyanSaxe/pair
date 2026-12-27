import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deriveLiveness, formatInlineStyleTag } from "@ryansaxe/pair-protocol";
import type { ThemeConfig } from "@ryansaxe/pair-protocol";
import { escapeHtml } from "@ryansaxe/pair-protocol/format";
import type {
  OverlayConfig,
  OverlayOutlineConfig,
  SendIntentOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  DEFAULT_OVERLAY_SCRIPT_URL,
  SUBRESOURCE_RETRY_JS,
  buildOverlayInjectionHtml,
  escapeJsonForScript,
} from "@ryansaxe/pair-server";
import {
  renderAgreedCard,
  renderInProgressPageCard,
} from "./cards/pair-cards.ts";
import {
  mergeSeenPagesAcrossRounds,
  resolvePairSendDisabledReason,
} from "./session-helpers.ts";
import type { PairPage, PairSessionSummary } from "./session-types.ts";
import { buildSessionRoute, roundRoute } from "./shared/routes.ts";
import type {
  RoundProgressSummary,
  ShellClientBootstrap,
} from "./shared/work-copy.ts";
import {
  buildHtmlThemeAttrs,
  buildPairImportMapTag,
  buildPairThemeCss,
  buildTsxCompileErrorMarkup,
  buildTsxModulePreloadTags,
  buildTsxMountScript,
  buildTsxRootMarkup,
  renderSnapshotInputsTag,
  renderTailwindTag,
  resolveOverlayAssetUrl,
  resolveVendorAssetUrl,
} from "./shell-export.ts";
import type { AssetHashLookup } from "./shell-export.ts";
import {
  buildClearanceStyle,
  buildOverlayConfig,
  buildSendIntents,
  formatRoundMeta,
  isReadOnlyView,
  renderNavList,
  renderRail,
  renderRoundPopover,
  renderSessionPopover,
  wrapInPageStrips,
} from "./shell-nav.ts";
import type { NavContext, OverlayContext, ShellView } from "./shell-nav.ts";
import {
  computeRoundProgressSummary,
  renderWorkPageContent,
  renderWorkProgressSection,
  resolveLivePageCardInput,
} from "./shell-work.ts";
import type { ShellLiveContext } from "./shell-work.ts";

export type { ShellView };

export interface SessionSwitchFragmentContext {
  readonly allSessions: readonly PairSessionSummary[];
  readonly overlayPrefs?: OverlayConfig["overlayPrefs"];
}

export interface RenderPairViewFragmentOptions extends Omit<
  OverlayContext,
  "overlayThemeCss"
> {
  readonly tsxModuleUrl?: string;
  readonly tsxCompileError?: string;
  readonly tailwindCss?: string;
  readonly snapshotInputs?: Record<string, unknown>;
  readonly live?: ShellLiveContext;
  readonly sessionSwitch?: SessionSwitchFragmentContext;
}

export interface RenderPairShellOptions extends RenderPairViewFragmentOptions {
  readonly allSessions: readonly PairSessionSummary[];
  readonly theme?: Partial<ThemeConfig>;
  readonly userThemeCss?: string;
  readonly overlayThemeCss?: string;
  readonly overlayScriptUrl?: string;
  readonly getAssetHash?: AssetHashLookup;
}

export interface PairViewFragment {
  readonly title: string;
  readonly documentTitle: string;
  readonly route: string;
  readonly round: number;
  readonly latestRound: number;
  readonly seenPages: Readonly<Record<string, number>>;
  readonly roundLabel: string;
  readonly view: "agreed" | "work" | "page";
  readonly pageId: string | null;
  readonly pageRevision: number | null;
  readonly data: unknown;
  readonly html: string;
  readonly htmlHash: string | null;
  readonly navHtml: string;
  readonly roundPopHtml: string;
  readonly tsxModuleUrl: string | null;
  readonly tsxCompileError: string | null;
  readonly tailwindCss: string;
  readonly isSnapshot: boolean;
  readonly snapshotInputs: Record<string, unknown> | null;
  readonly roundProgress: RoundProgressSummary;
  readonly shellVersion: string;
  readonly sendIntents: readonly SendIntentOption[];
  readonly sendDisabledReason?: string | null;
  readonly outline?: OverlayOutlineConfig;
  readonly sessionId?: string;
  readonly sessionTitle?: string;
  readonly sessionLive?: boolean;
  readonly sessionPopHtml?: string;
  readonly overlayConfig?: OverlayConfig;
}

const PRE_PAINT_SCRIPT = `<script>
try {
  const root = document.documentElement;
  if (localStorage.getItem("pair:sidebar") === "closed")
    root.dataset.sidebar = "closed";
  const page = Number(localStorage.getItem("pair:page-width"));
  if (Number.isInteger(page) && page > 1160)
    root.style.setProperty("--page-width", page + "px");
  const sidebar = Number(localStorage.getItem("pair:sidebar-width"));
  if (Number.isInteger(sidebar) && sidebar >= 249 && sidebar <= 400)
    root.style.setProperty("--sidebar-saved", sidebar + "px");
} catch {}
</script>`;

const FAVICON = `<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 120 120'%3E%3Cg transform='translate(-66.05 -24.56) scale(1.3416)'%3E%3Cpath fill='%234d6ef2' transform='translate(55.92 104) scale(0.07 -0.07)' d='M224 -11Q170 -11 127.0 10.0Q84 31 60.0 67.0Q36 103 36 148Q36 202 64.0 233.5Q92 265 155.0 278.5Q218 292 322 292H375V214H323Q272 214 240.5 208.5Q209 203 195.5 190.0Q182 177 182 154Q182 126 201.5 108.0Q221 90 258 90Q287 90 309.5 103.5Q332 117 345.0 140.5Q358 164 358 194V309Q358 353 338.0 371.5Q318 390 270 390Q243 390 211.5 383.5Q180 377 142 362Q120 352 103.0 357.5Q86 363 77.0 377.5Q68 392 68.0 409.5Q68 427 78.0 443.5Q88 460 111 468Q158 487 199.5 494.0Q241 501 276 501Q353 501 402.5 478.5Q452 456 477.0 409.5Q502 363 502 290V68Q502 31 484.0 11.0Q466 -9 432 -9Q398 -9 379.5 11.0Q361 31 361 68V105L368 99Q362 65 342.5 40.5Q323 16 293.0 2.5Q263 -11 224 -11Z'/%3E%3Cpath fill='%234d6ef2' transform='translate(96.02 104) scale(0.07 -0.07)' d='M134 -8Q97 -8 77.5 13.5Q58 35 58 74V416Q58 456 77.5 477.5Q97 499 134 499Q170 499 189.5 477.5Q209 456 209 416V74Q209 35 190.0 13.5Q171 -8 134 -8Z'/%3E%3Cg transform='rotate(-10 105.64 64.07)'%3E%3Cpath d='M99.3 24.9H121.19A8.64 8.64 0 0 1 129.83 33.54V45.06A8.64 8.64 0 0 1 121.19 53.7H111.11L105.64 64.07L101.89 53.7H99.3A8.64 8.64 0 0 1 90.66 45.06V33.54A8.64 8.64 0 0 1 99.3 24.9Z' fill='%234d6ef2'/%3E%3Cpath d='M106.36 34.81L101.43 39.3L106.36 43.8M114.13 34.81L119.06 39.3L114.13 43.8M111.97 33.6L108.52 45.01' stroke='%23ffffff' fill='none' stroke-width='2.02' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E" />`;

function renderAgreedView({ session, round }: NavContext): string {
  const isSnapshot = round.number !== session.round;
  const agreed = (isSnapshot && round.agreed) || session.agreed;
  const lede = isSnapshot
    ? `<p class="pair-lede">Round ${round.number} snapshot</p>`
    : "";
  const isPreparing =
    !isSnapshot && round.pages.length === 0 && round.number > 1;
  const preparing = isPreparing
    ? `<a class="pair-card pair-agreed-preparing" data-agreed-preparing="1" href="${buildSessionRoute(session.id, { view: "work" })}">
  <span class="pk-pulse" aria-hidden="true"></span>
  <span class="pair-agreed-preparing-label">Preparing Round ${round.number}</span>
  <span class="pair-agreed-preparing-cta">View activity →</span>
</a>`
    : "";
  return `<h1>Agreed</h1>\n${lede}${preparing}${renderAgreedCard(agreed)}`;
}

function scopeFragmentBodyStyles(html: string): string {
  return html.replace(
    /(<style\b[^>]*>)([\s\S]*?<\/style>)/gi,
    (_match, open: string, rest: string) =>
      `${open}${rest.replace(/(?<![.#a-zA-Z0-9_-])body(?![a-zA-Z0-9_-])/gi, ".pair-doc")}`,
  );
}

function hashViewHtml(html: string): string {
  return createHash("sha256").update(html).digest("hex").slice(0, 12);
}

function isLiveTsxPage(options: RenderPairViewFragmentOptions): boolean {
  const { view, tsxModuleUrl, tsxCompileError } = options;
  return (
    view.kind === "page" &&
    view.page.status === "published" &&
    view.page.kind === "tsx" &&
    !tsxCompileError &&
    Boolean(tsxModuleUrl)
  );
}

function parseSafeHttpUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
}

function renderUrlPageView(
  page: PairPage,
  options: RenderPairViewFragmentOptions,
): string {
  const safeUrl = parseSafeHttpUrl(page.content);
  if (!safeUrl) {
    return `<section class="pair-card"><h1>${escapeHtml(page.title)}</h1><p>${escapeHtml(page.content)}</p></section>`;
  }
  const backingId = page.artifactId ?? `${options.session.id}--${page.id}`;
  const proxyHref = `/a/${encodeURIComponent(backingId)}/`;
  return `<div class="pair-url-page" data-pair-url-page="1">
  <div class="pair-url-bar" style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px;font-size:13px;color:var(--fg-3)">
    <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(safeUrl)}</span>
    <a href="${escapeHtml(proxyHref)}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);flex-shrink:0">Open standalone</a>
  </div>
  <iframe src="${escapeHtml(proxyHref)}" title="${escapeHtml(page.title)}" style="width:100%;min-height:70vh;border:1px solid var(--line);border-radius:10px;background:var(--card)"></iframe>
</div>`;
}

function renderPageView(
  page: PairPage,
  options: RenderPairViewFragmentOptions,
  isFragment: boolean,
): string {
  const { tsxModuleUrl, tsxCompileError, live } = options;
  if (page.status !== "published") {
    return renderInProgressPageCard(resolveLivePageCardInput(page, live));
  }
  if (page.kind === "url") return renderUrlPageView(page, options);
  if (page.kind !== "tsx") return scopeFragmentBodyStyles(page.content);
  if (tsxCompileError) return buildTsxCompileErrorMarkup(tsxCompileError);
  if (!tsxModuleUrl) return scopeFragmentBodyStyles(page.content);
  const dataUrl = `${roundRoute(options.session, options.round.number, page.id)}/data.json`;
  // Fragment mode lets the client mount TSX; SSR emits the mount script after
  // the overlay and shell modules so the dock never waits on React.
  return isFragment
    ? `<div id="__pair_tsx_root__" data-tsx-page="1" data-pair-page-id="${escapeHtml(page.id)}"></div>`
    : buildTsxRootMarkup({ pageId: page.id, data: page.data, dataUrl });
}

function renderViewBody(
  options: RenderPairViewFragmentOptions,
  isFragment: boolean,
): string {
  const { session, round, view, live } = options;
  if (view.kind === "agreed") return renderAgreedView(options);
  if (view.kind === "work") {
    const progressSection = renderWorkProgressSection(session, round, live);
    return renderWorkPageContent({ session, progressSection, live });
  }
  return renderPageView(view.page, options, isFragment);
}

function viewTitle(view: ShellView): string {
  if (view.kind === "page") return view.page.title;
  return view.kind === "work" ? "Work" : "Agreed";
}

function documentTitle({ session, view }: NavContext): string {
  return `${viewTitle(view)} · ${session.title}`;
}

function viewRoute({ session, round, view }: NavContext): string {
  if (view.kind === "work") {
    return buildSessionRoute(session.id, { view: "work" });
  }
  const pageId = view.kind === "page" ? view.page.id : undefined;
  return roundRoute(session, round.number, pageId);
}

function activePageRevision(
  options: RenderPairViewFragmentOptions,
): number | null {
  const { view, outline, pageRevisions } = options;
  if (view.kind !== "page") return null;
  return (
    outline?.currentRevision ??
    pageRevisions?.get(view.page.id)?.currentRevision ??
    view.page.revision ??
    1
  );
}

function pageModuleFields(
  options: RenderPairViewFragmentOptions,
): Pick<PairViewFragment, "tsxModuleUrl" | "tsxCompileError" | "tailwindCss"> {
  const { tsxModuleUrl, tsxCompileError, tailwindCss } = options;
  return {
    tsxModuleUrl: tsxModuleUrl ?? null,
    tsxCompileError: tsxCompileError ?? null,
    tailwindCss: tailwindCss ?? "",
  };
}

function sessionSwitchFields(
  options: RenderPairViewFragmentOptions,
): Partial<PairViewFragment> {
  if (!options.sessionSwitch) return {};
  const { session } = options;
  return {
    sessionId: session.id,
    sessionTitle: session.title,
    sessionLive: deriveLiveness(session) === "live",
    sessionPopHtml: renderSessionPopover(
      options.sessionSwitch.allSessions,
      session.id,
    ),
    overlayConfig: buildOverlayConfig({
      ...options,
      overlayPrefs: options.sessionSwitch.overlayPrefs,
    }),
  };
}

export function renderPairViewFragment(
  options: RenderPairViewFragmentOptions,
): PairViewFragment {
  const { session, round, view, outline } = options;
  const page = view.kind === "page" ? view.page : null;
  const isReadOnly = isReadOnlyView(options);
  const viewBody = renderViewBody(options, true);
  return {
    title: viewTitle(view),
    documentTitle: documentTitle(options),
    route: viewRoute(options),
    round: round.number,
    latestRound: session.round,
    seenPages: mergeSeenPagesAcrossRounds(session.seenPages),
    roundLabel: formatRoundMeta(session, round),
    view: view.kind,
    pageId: page?.id ?? null,
    pageRevision: activePageRevision(options),
    data: view.kind === "page" ? (view.page.data ?? {}) : {},
    html: wrapInPageStrips(options, viewBody),
    htmlHash: isLiveTsxPage(options) ? null : hashViewHtml(viewBody),
    navHtml: renderNavList(options),
    roundPopHtml: renderRoundPopover(session, round.number),
    ...pageModuleFields(options),
    isSnapshot: isReadOnly,
    snapshotInputs: isReadOnly ? (options.snapshotInputs ?? {}) : null,
    roundProgress: computeRoundProgressSummary(round, options.live),
    shellVersion: getPairShellVersion(),
    sendIntents: buildSendIntents(session),
    sendDisabledReason: resolvePairSendDisabledReason(session),
    ...(outline ? { outline } : {}),
    ...sessionSwitchFields(options),
  };
}

function buildShellBoot(
  options: RenderPairShellOptions,
  isReadOnly: boolean,
  htmlHash: string | null,
): ShellClientBootstrap {
  const { session, round } = options;
  return {
    sessionId: session.id,
    route: viewRoute(options),
    round: round.number,
    latestRound: session.round,
    isSnapshot: isReadOnly,
    seenPages: mergeSeenPagesAcrossRounds(session.seenPages),
    pageRevision: activePageRevision(options),
    tsxModuleUrl: options.tsxModuleUrl ?? null,
    htmlHash,
    roundProgress: computeRoundProgressSummary(round, options.live),
    shellVersion: getPairShellVersion(),
  };
}

function buildOverlayPreloadTag(url: string): string {
  return url ? `<link rel="modulepreload" href="${escapeHtml(url)}" />` : "";
}

function resolveTsxShellAssets(
  options: RenderPairShellOptions,
  isTsx: boolean,
): { readonly mountScript: string; readonly preloadTags: string } {
  if (!isTsx || !options.tsxModuleUrl) {
    return { mountScript: "", preloadTags: "" };
  }
  return {
    mountScript: buildTsxMountScript(
      options.tsxModuleUrl,
      options.getAssetHash,
    ),
    preloadTags: buildTsxModulePreloadTags(
      options.tsxModuleUrl,
      options.getAssetHash,
    ),
  };
}

export function renderPairShellPage(options: RenderPairShellOptions): string {
  const { view, theme, overlayPrefs, getAssetHash } = options;
  const isReadOnly = isReadOnlyView(options);
  const readOnlyAttr = isReadOnly ? ' data-pair-readonly="1"' : "";
  const pageIdAttr =
    view.kind === "page"
      ? ` data-pair-page-id="${escapeHtml(view.page.id)}"`
      : "";
  const isTsx = isLiveTsxPage(options);
  const viewBody = renderViewBody(options, false);
  const canvasHtml = wrapInPageStrips(options, viewBody);
  const overlayUrl = resolveOverlayAssetUrl(
    options.overlayScriptUrl ?? DEFAULT_OVERLAY_SCRIPT_URL,
    getAssetHash,
  );
  const kitCssUrl = resolveVendorAssetUrl("kit.css", getAssetHash);
  const { mountScript: tsxMountScript, preloadTags: tsxPreloadTags } =
    resolveTsxShellAssets(options, isTsx);
  const shellBoot = buildShellBoot(
    options,
    isReadOnly,
    isTsx ? null : hashViewHtml(viewBody),
  );

  return `<!doctype html>
<html lang="en" ${buildHtmlThemeAttrs(theme)}${readOnlyAttr} style="${buildClearanceStyle(overlayPrefs)}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<title>${escapeHtml(documentTitle(options))}</title>
${FAVICON}
<script>${SUBRESOURCE_RETRY_JS}</script>
${buildPairImportMapTag(getAssetHash)}
${buildOverlayPreloadTag(overlayUrl)}
${tsxPreloadTags}
<link rel="stylesheet" href="${escapeHtml(kitCssUrl)}" />
${formatInlineStyleTag(buildPairThemeCss(theme))}
<link rel="stylesheet" href="${escapeHtml(pairClientAssetUrl("shell.css"))}" />
${options.userThemeCss ? formatInlineStyleTag(options.userThemeCss) : ""}
${renderTailwindTag(options.tailwindCss)}
${PRE_PAINT_SCRIPT}
</head>
<body class="pair-shell-body">
<div class="pair-app" id="pairApp">
  <div class="pair-grip left" data-pair-ignore="1" aria-hidden="true"></div>
  <div class="pair-grip right" data-pair-ignore="1" aria-hidden="true"></div>
  <div class="pair-app-body" id="pairAppBody">
    ${renderRail(options, options.allSessions)}
    <div class="pair-grip side" data-pair-ignore="1" aria-hidden="true"></div>
    <div class="pair-scrim" data-pair-ignore="1"></div>
    <main class="pair-main pair-canvas"${readOnlyAttr}>
      <div class="pair-scroll"><article class="pair-doc" data-pair-canvas="1"${pageIdAttr}>${canvasHtml}</article></div>
    </main>
  </div>
</div>
${isReadOnly ? renderSnapshotInputsTag(options.snapshotInputs) : ""}
${buildOverlayInjectionHtml(buildOverlayConfig(options), {
  scriptUrl: overlayUrl,
  overlayPrefs,
})}
<script id="__pair_shell_boot__" type="application/json">${escapeJsonForScript(shellBoot)}</script>
<script type="module" src="${escapeHtml(pairClientAssetUrl("shell.js"))}"></script>
${tsxMountScript}
</body>
</html>`;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAIR_CLIENT_DIST_DIR = path.resolve(HERE, "..", "dist", "client");

interface CachedAsset {
  readonly mtimeMs: number;
  readonly size: number;
  readonly bytes: Buffer;
}

const pairClientAssetCache = new Map<string, CachedAsset>();
let cachedManifestBuf: Buffer | null = null;
let cachedManifest: Readonly<Record<string, string>> | null = null;

export function readPairClientAsset(relPath: string): Buffer | null {
  const normalized = path.posix.normalize(`/${relPath}`).slice(1);
  if (normalized.length === 0 || normalized.includes("..")) return null;
  const full = path.join(PAIR_CLIENT_DIST_DIR, normalized);
  if (!full.startsWith(`${PAIR_CLIENT_DIST_DIR}${path.sep}`)) return null;
  let stat;
  try {
    stat = statSync(full);
  } catch {
    pairClientAssetCache.delete(full);
    return null;
  }
  const cached = pairClientAssetCache.get(full);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.bytes;
  }
  const bytes = readFileSync(full);
  pairClientAssetCache.set(full, {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    bytes,
  });
  return bytes;
}

function parseStringMap(raw: unknown): Record<string, string> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string" && value.length > 0) out[key] = value;
  }
  return out;
}

export function getPairClientManifest(): Readonly<Record<string, string>> {
  const raw = readPairClientAsset("manifest.json");
  if (!raw) return {};
  if (cachedManifest && cachedManifestBuf === raw) return cachedManifest;
  try {
    const out = parseStringMap(JSON.parse(raw.toString("utf8")));
    if (Object.keys(out).length > 0) {
      cachedManifestBuf = raw;
      cachedManifest = out;
    }
    return out;
  } catch {
    return {};
  }
}

function pairClientAssetUrl(fileName: "shell.js" | "shell.css"): string {
  const hash = getPairClientManifest()[fileName];
  return hash
    ? `/__pair/pair-shell/${fileName}?v=${encodeURIComponent(hash)}`
    : `/__pair/pair-shell/${fileName}`;
}

function getPairShellVersion(): string {
  const manifest = getPairClientManifest();
  const jsHash = manifest["shell.js"] ?? "dev";
  const cssHash = manifest["shell.css"] ?? "dev";
  return `${jsHash}-${cssHash}`;
}
