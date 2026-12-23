import { createHash } from "node:crypto";
import {
  deriveLiveness,
  escapeInlineStyleCss,
  formatInlineStyleTag,
  resolveThemePalettes,
} from "@ryansaxe/pair-protocol";
import type { LivenessState, ThemeConfig } from "@ryansaxe/pair-protocol";
import type {
  OverlayConfig,
  OverlayOutlineConfig,
  SendIntentOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import { SUBRESOURCE_RETRY_JS } from "@ryansaxe/pair-server";
import {
  PAIR_CARDS_CSS,
  renderAgreedCard,
  renderInProgressPageCard,
} from "./cards/pair-cards.ts";
import type { PageRevisionHistory } from "./page-revisions.ts";
import { buildOfflineHandoffPrompt } from "./session-store.ts";
import type { PairPage, PairRound, PairSession } from "./session-types.ts";
import { resolvePairSendDisabledReason } from "./plugin-collection.ts";
import { buildShellClientScript } from "./shell-client.ts";
import type { RoundProgressSummary } from "./shell-client.ts";
import {
  formatRoundMeta,
  formatRoundPopoverMeta,
  renderOutlineNavList,
} from "./shell-nav.ts";
import {
  computeRoundProgressSummary,
  renderWorkProgressSection,
  resolveLivePageCardInput,
} from "./shell-work.ts";
import type { ShellLiveContext } from "./shell-work.ts";
import { PAIR_SHELL_CSS, buildPairThemeCss } from "./shell-styles.ts";
import { PAIR_WORK_CSS } from "./shell-work-styles.ts";
import { renderWorkPageContent } from "./work-tabs.ts";
import {
  EXPORT_DOC_CSS,
  buildPairImportMapTag,
  buildTsxCompileErrorMarkup,
  buildTsxMountMarkup,
  readExportKitCss,
  renderTsxPageForOfflineExport,
} from "./tsx-mount.ts";
import { getPhaseSendIntents } from "./workflow.ts";

export interface RenderPairRoundExportOptions {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly theme?: Partial<ThemeConfig>;
  readonly tailwindCss?: string;
  readonly snapshotInputs?: Record<string, unknown>;
}

export type ShellView =
  | { readonly kind: "agreed" }
  | { readonly kind: "work" }
  | { readonly kind: "page"; readonly page: PairPage };

export interface RenderPairShellOptions {
  readonly session: PairSession;
  readonly allSessions: readonly PairSession[];
  readonly round: PairRound;
  readonly view: ShellView;
  readonly theme?: Partial<ThemeConfig>;
  readonly userThemeCss?: string;
  readonly tailwindCss?: string;
  readonly overlayThemeCss?: string;
  readonly overlayScriptUrl?: string;
  readonly tsxModuleUrl?: string;
  readonly tsxCompileError?: string;
  readonly snapshotInputs?: Record<string, unknown>;
  readonly live?: ShellLiveContext;
  readonly outline?: OverlayOutlineConfig;
  readonly overlayPrefs?: OverlayConfig["overlayPrefs"];
  readonly pageRevisions?: ReadonlyMap<string, PageRevisionHistory>;
}

export interface RenderPairViewFragmentOptions {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly view: ShellView;
  readonly tsxModuleUrl?: string;
  readonly tsxCompileError?: string;
  readonly tailwindCss?: string;
  readonly snapshotInputs?: Record<string, unknown>;
  readonly live?: ShellLiveContext;
  readonly outline?: OverlayOutlineConfig;
  readonly overlayPrefs?: OverlayConfig["overlayPrefs"];
  readonly pageRevisions?: ReadonlyMap<string, PageRevisionHistory>;
}

export interface PairViewFragment {
  readonly title: string;
  readonly documentTitle: string;
  readonly route: string;
  readonly round: number;
  readonly latestRound: number;
  readonly seenPages: readonly string[];
  readonly roundLabel: string;
  readonly view: "agreed" | "work" | "page";
  readonly pageId: string | null;
  readonly data: unknown;
  readonly html: string;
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
}

const ICONS = {
  down: '<path d="m6 9 6 6 6-6"/>',
  updown: '<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  chevronLeft: '<path d="m15 18-6-6 6-6"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
  download:
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
} as const;

type IconName = keyof typeof ICONS;

const PRE_PAINT_SCRIPT = `<script>
try {
  const root = document.documentElement;
  if (localStorage.getItem("pair:sidebar") === "closed")
    root.dataset.sidebar = "closed";
  const page = Number(localStorage.getItem("pair:page-width"));
  if (Number.isInteger(page) && page > 1160)
    root.style.setProperty("--page-width", page + "px");
  const sidebar = Number(localStorage.getItem("pair:sidebar-width"));
  if (Number.isInteger(sidebar) && sidebar >= 225 && sidebar <= 400)
    root.style.setProperty("--sidebar-saved", sidebar + "px");
} catch {}
</script>`;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

function renderIcon(name: IconName, extraClass?: string): string {
  const cls = extraClass ? `pair-ic ${extraClass}` : "pair-ic";
  return `<span class="${cls}" aria-hidden="true"><svg viewBox="0 0 24 24">${ICONS[name]}</svg></span>`;
}

function sessionLiveness(session: PairSession): LivenessState {
  return deriveLiveness({ archived: session.archived, lease: session.lease });
}

function buildHtmlThemeAttrs(config?: Partial<ThemeConfig>): string {
  const palettes = resolveThemePalettes(config);
  const attrs = [
    `data-theme-preset="${escapeHtml(palettes.preset)}"`,
    `data-theme-mode="${escapeHtml(palettes.mode)}"`,
  ];
  if (palettes.mode === "light" || palettes.mode === "dark") {
    attrs.push(`data-theme="${palettes.mode}"`);
  }
  return attrs.join(" ");
}

function renderSessionGroup(options: {
  readonly label: string;
  readonly items: readonly PairSession[];
  readonly currentId: string;
  readonly isLive: boolean;
}): string {
  if (options.items.length === 0) return "";
  const rows = options.items
    .map((item) => {
      const dot = options.isLive ? "" : '<span class="pair-dot"></span>';
      const sub = options.isLive
        ? ""
        : `<div class="pair-s">Round ${item.round}</div>`;
      const chk =
        item.id === options.currentId ? renderIcon("check", "chk") : "";
      return `<a class="pair-pop-row" href="/s/${encodeURIComponent(item.id)}">${dot}<span class="pair-grow"><div class="pair-t">${escapeHtml(item.title)}</div>${sub}</span>${chk}</a>`;
    })
    .join("");
  return `<div class="pair-pop-h">${escapeHtml(options.label)}</div>${rows}`;
}

function renderSessionPopover(
  sessions: readonly PairSession[],
  currentId: string,
): string {
  const live: PairSession[] = [];
  const offline: PairSession[] = [];
  const archived: PairSession[] = [];

  for (const s of sessions) {
    const state = sessionLiveness(s);
    if (state === "live") {
      live.push(s);
    } else if (state === "archived") {
      archived.push(s);
    } else {
      offline.push(s);
    }
  }

  const parts = [
    renderSessionGroup({ label: "Live", items: live, currentId, isLive: true }),
    renderSessionGroup({
      label: "Offline",
      items: offline,
      currentId,
      isLive: false,
    }),
    renderSessionGroup({
      label: "Archived",
      items: archived,
      currentId,
      isLive: false,
    }),
  ].filter((part) => part.length > 0);

  return parts.join("");
}

function resolveRoundHref(session: PairSession, round: PairRound): string {
  const sid = encodeURIComponent(session.id);
  const firstPage = round.pages[0];
  if (round.number !== session.round) {
    return firstPage
      ? `/s/${sid}/r/${round.number}/p/${encodeURIComponent(firstPage.id)}`
      : `/s/${sid}/r/${round.number}/agreed`;
  }
  return `/s/${sid}/agreed`;
}

function renderRoundPopover(session: PairSession, activeRound: number): string {
  const sid = encodeURIComponent(session.id);
  const isSnapshot = activeRound !== session.round;
  const latestHidden = isSnapshot ? "" : " hidden";
  const latestRow = `<a class="pair-pop-row pair-pop-latest" id="pairGoLatest" href="/s/${sid}/agreed"${latestHidden}><span class="pair-grow"><div class="pair-t">Go to Latest (Round ${session.round})</div></span></a><div class="pair-pop-sep" id="pairGoLatestSep"${latestHidden}></div>`;
  const ordered = session.rounds.toSorted((a, b) => b.number - a.number);
  const rows = ordered
    .map((r) => {
      const href = resolveRoundHref(session, r);
      const meta = formatRoundPopoverMeta(session, r);
      const chkHidden = r.number === activeRound ? "" : " hidden";
      const chk = `<span class="pair-ic chk" aria-hidden="true"${chkHidden}><svg viewBox="0 0 24 24">${ICONS.check}</svg></span>`;
      return `<a class="pair-pop-row" data-round="${r.number}" href="${href}"><span class="pair-grow"><div class="pair-t">Round ${r.number}</div></span><span class="pair-s">${escapeHtml(meta)}</span>${chk}</a>`;
    })
    .join("");
  const exportHref = `/api/pair/sessions/${sid}/export?round=${activeRound}`;
  const exportFile = `${session.id}-round-${activeRound}.html`;
  const exportRow = `<div class="pair-pop-sep"></div><a class="pair-pop-row pair-pop-export" id="pairExportRound" href="${exportHref}" download="${escapeHtml(exportFile)}"><span class="pair-grow"><div class="pair-t">Export round</div></span>${renderIcon("download")}</a>`;
  return `${latestRow}${rows}${exportRow}`;
}

function renderNavList(options: {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly view: ShellView;
  readonly pageRevisions?: ReadonlyMap<string, PageRevisionHistory>;
}): string {
  return renderOutlineNavList({
    session: options.session,
    round: options.round,
    activeView: options.view,
    pageRevisions: options.pageRevisions,
    deps: {
      escapeHtml,
      renderDownIcon: () => renderIcon("down"),
    },
  });
}

function renderWorkView(
  session: PairSession,
  round: PairRound,
  live?: ShellLiveContext,
): string {
  const progressSection = renderWorkProgressSection(session, round, live);
  return renderWorkPageContent({ session, progressSection });
}

function renderAgreedPreparingStrip(
  session: PairSession,
  round: PairRound,
): string {
  if (
    round.number !== session.round ||
    round.pages.length > 0 ||
    round.number <= 1
  ) {
    return "";
  }
  const sid = encodeURIComponent(session.id);
  return `<a class="pair-card pair-agreed-preparing" data-agreed-preparing="1" href="/s/${sid}/work">
  <span class="pk-pulse" aria-hidden="true"></span>
  <span class="pair-agreed-preparing-label">Preparing Round ${round.number}</span>
  <span class="pair-agreed-preparing-cta">View activity →</span>
</a>\n`;
}

function renderAgreedView(session: PairSession, round: PairRound): string {
  const isSnapshot = round.number !== session.round;
  const effectiveAgreed = isSnapshot
    ? (round.agreed ?? session.agreed)
    : session.agreed;
  const card = renderAgreedCard({
    task: effectiveAgreed.task,
    items: effectiveAgreed.items,
  });
  const lede = isSnapshot
    ? `<p class="pair-lede">Round ${round.number} snapshot</p>\n`
    : "";
  const preparing = renderAgreedPreparingStrip(session, round);
  return `<h1>Agreed</h1>
${lede}${preparing}${card}`;
}

function readPageData(page: PairPage): unknown {
  return page.data === undefined ? {} : page.data;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readRoundSnapshotInputs(
  explicit?: Record<string, unknown>,
): Record<string, unknown> {
  return isPlainRecord(explicit) ? { ...explicit } : {};
}

function scopeFragmentBodyStyles(html: string): string {
  return html.replace(
    /(<style\b[^>]*>)([\s\S]*?<\/style>)/gi,
    (_match, open: string, rest: string) =>
      `${open}${rest.replace(/(?<![.#a-zA-Z0-9_-])body(?![a-zA-Z0-9_-])/gi, ".pair-doc")}`,
  );
}

function renderPageView(options: {
  readonly page: PairPage;
  readonly tsxModuleUrl?: string;
  readonly tsxCompileError?: string;
  readonly fragmentOnly?: boolean;
  readonly live?: ShellLiveContext;
}): string {
  const { page } = options;
  if (page.status === "started" || page.status === "pending") {
    return renderInProgressPageCard(
      resolveLivePageCardInput(page, options.live),
    );
  }
  if (page.kind === "tsx") {
    if (options.tsxCompileError) {
      return buildTsxCompileErrorMarkup(options.tsxCompileError);
    }
    if (options.tsxModuleUrl) {
      return options.fragmentOnly
        ? `<div id="__pair_tsx_root__" data-tsx-page="1" data-pair-page-id="${escapeHtml(page.id)}"></div>`
        : buildTsxMountMarkup(options.tsxModuleUrl, {
            pageId: page.id,
            data: readPageData(page),
          });
    }
  }
  return scopeFragmentBodyStyles(page.content);
}

function buildSendIntents(session: PairSession): SendIntentOption[] {
  return getPhaseSendIntents(session.phase).map((intent) => ({
    id: intent.id,
    label: intent.label,
    description: intent.description,
    isDefault: intent.isDefault,
  }));
}

function buildOverlayConfig(options: {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly view: ShellView;
  readonly liveness: LivenessState;
  readonly handoff: string;
  readonly overlayThemeCss?: string;
  readonly outline?: OverlayOutlineConfig;
  readonly overlayPrefs?: OverlayConfig["overlayPrefs"];
}): OverlayConfig {
  const {
    session,
    round,
    liveness,
    handoff,
    overlayThemeCss,
    outline,
    overlayPrefs,
  } = options;
  const isPastPageRevision = Boolean(
    outline && outline.currentRevision < outline.latestRevision,
  );
  const sendDisabledReason = resolvePairSendDisabledReason(session);
  return {
    artifactId: session.id,
    title: session.title,
    apiBase: `/__pair/api/artifacts/${encodeURIComponent(session.id)}`,
    hubBase: "",
    revision: round.number,
    hasPrevious: round.number > 1,
    hideRevisionFooter: false,
    hostOwnsNavigation: true,
    frameSelector: ".pair-app",
    readOnlyNotes: round.number !== session.round || isPastPageRevision,
    ...(sendDisabledReason ? { sendDisabledReason } : {}),
    scopeCommentsByRevision: options.view.kind === "agreed",
    suppressStatusPill: false,
    ignoreSelectors: ["[data-pair-ignore]"],
    dockActions: [
      {
        id: "pair-sidebar",
        label: "Toggle sidebar",
        icon: "sidebar",
        position: "start",
        eventName: "pair:toggle-sidebar",
        shortcut: "\\",
        priority: 90,
      },
    ],
    settingsSections: [
      {
        id: "pair-layout",
        label: "Session",
        eventName: "pair:setting-action",
        fields: [
          {
            id: "reset-frame-width",
            kind: "action",
            label: "Reset frame and sidebar width",
            actionLabel: "Reset",
          },
          {
            id: "export-round",
            kind: "action",
            label: "Export current round HTML",
            actionLabel: "Export",
          },
        ],
      },
    ],
    sendIntents: buildSendIntents(session),
    liveness,
    handoffPrompt: handoff,
    namespace: session.namespace,
    scopeLabel: "session",
    ...(outline ? { outline } : {}),
    ...(overlayPrefs ? { overlayPrefs } : {}),
    ...(overlayThemeCss ? { themeCss: overlayThemeCss } : {}),
  };
}

function resolveCompactStatusHeight(
  vis: "visible" | "active" | "tucked" | "hidden" | undefined,
): number {
  if (vis === "hidden" || vis === "active") return 0;
  if (vis === "tucked") return 22;
  return 44;
}

function buildCompactClearanceStyleAttr(
  overlayPrefs?: OverlayConfig["overlayPrefs"],
): string {
  const compact = overlayPrefs?.compact;
  const dockTop = compact?.dockSlot === "tc" ? 48 : 0;
  const dockBottom = dockTop > 0 ? 0 : 48;
  const statusH = resolveCompactStatusHeight(compact?.statusVisibility);
  const statusOnTop = dockTop === 0;
  const statusTop = statusOnTop ? statusH : 0;
  const statusBottom = statusOnTop ? 0 : statusH;
  return ` style="--pair-ssr-dock-top:${dockTop}px;--pair-ssr-dock-bottom:${dockBottom}px;--pair-ssr-status-top:${statusTop}px;--pair-ssr-status-bottom:${statusBottom}px;"`;
}

function buildOverlayBootTags(
  config: OverlayConfig,
  scriptUrl: string,
): { readonly configTags: string; readonly moduleTag: string } {
  const safeJson = safeJsonForScript(config);
  const earlyGuard = `${SUBRESOURCE_RETRY_JS}(function(){if(window.pairOverlayGuard)return;var g={hostId:"__pair_overlay_host__",shieldActive:false,onEscape:null};window.pairOverlayGuard=g;function h(){return document.getElementById(g.hostId);}function inH(e){var el=h();return Boolean(el&&(e.composedPath?e.composedPath().indexOf(el)!==-1:el.contains(e.target)));}window.addEventListener("focusout",function(e){var el=h();var n=e.relatedTarget;if(el&&(n===el||(n instanceof Node&&el.contains(n))))e.stopImmediatePropagation();},true);window.addEventListener("keydown",function(e){if(e.key==="Escape"&&g.onEscape&&g.onEscape()){e.preventDefault();e.stopPropagation();e.stopImmediatePropagation();}},true);["pointerdown","pointerup","pointermove","mousedown","mouseup","click","touchstart","touchend","touchmove","contextmenu"].forEach(function(t){window.addEventListener(t,function(e){if(!g.shieldActive||inH(e))return;if(e.cancelable)e.preventDefault();e.stopPropagation();e.stopImmediatePropagation();},t==="touchstart"||t==="touchmove"?{capture:true,passive:false}:true);});})();`;
  const configTags = `<script id="__pair_config__" type="application/json">${safeJson}</script>
<script>window.__PAIR_OVERLAY_CONFIG__ = ${safeJson};${earlyGuard}</script>`;
  const moduleTag = `<script type="module" src="${escapeHtml(scriptUrl)}"></script>`;
  return { configTags, moduleTag };
}

interface PageNavEntry {
  readonly key: string;
  readonly title: string;
  readonly href: string;
}

function buildPageNavSequence(
  session: PairSession,
  round: PairRound,
): readonly PageNavEntry[] {
  const isLatest = round.number === session.round;
  const sid = encodeURIComponent(session.id);
  const pages: PageNavEntry[] = round.pages.map((page) => ({
    key: `page:${page.id}`,
    title: page.title,
    href: isLatest
      ? `/s/${sid}/p/${encodeURIComponent(page.id)}`
      : `/s/${sid}/r/${round.number}/p/${encodeURIComponent(page.id)}`,
  }));
  const agreedHref = isLatest
    ? `/s/${sid}/agreed`
    : `/s/${sid}/r/${round.number}/agreed`;
  const entries: PageNavEntry[] = [
    { key: "agreed", title: "Agreed", href: agreedHref },
    ...pages,
  ];
  if (isLatest) {
    entries.push({ key: "work", title: "Work", href: `/s/${sid}/work` });
  }
  return entries;
}

function viewNavKey(view: ShellView): string {
  if (view.kind === "agreed") return "agreed";
  if (view.kind === "work") return "work";
  return `page:${view.page.id}`;
}

function renderPageNavLink(
  direction: "prev" | "next",
  target: PageNavEntry | undefined,
): string {
  if (!target) return `<span class="pg-foot-spacer"></span>`;
  const isPrev = direction === "prev";
  const path = isPrev ? ICONS.chevronLeft : ICONS.chevronRight;
  const icon = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
  const label = escapeHtml(
    isPrev ? `Previous: ${target.title} ([)` : `Next: ${target.title} (])`,
  );
  const title = `<span>${escapeHtml(target.title)}</span>`;
  const inner = isPrev ? `${icon}${title}` : `${title}${icon}`;
  return `<a class="pg-foot-link ${direction}" href="${target.href}" data-pg-nav="${direction}" title="${label}" aria-label="${label}">${inner}</a>`;
}

function renderPageStrip(
  entries: readonly PageNavEntry[],
  currentIndex: number,
  end: boolean,
): string {
  const current = entries[currentIndex];
  if (entries.length <= 1 || !current) return "";
  const prevTarget = entries[currentIndex - 1];
  const nextTarget = entries[currentIndex + 1];
  const cls = end ? "pg-strip end" : "pg-strip";
  return `<nav class="${cls}" data-pair-ignore="1" aria-label="Page navigation">${renderPageNavLink("prev", prevTarget)}${renderPageNavLink("next", nextTarget)}</nav>`;
}

function renderCanvasBody(options: {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly view: ShellView;
  readonly tsxModuleUrl?: string;
  readonly tsxCompileError?: string;
  readonly fragmentOnly?: boolean;
  readonly live?: ShellLiveContext;
}): string {
  const { session, round, view } = options;
  let body: string;
  if (view.kind === "agreed") {
    body = renderAgreedView(session, round);
  } else if (view.kind === "work") {
    body = renderWorkView(session, round, options.live);
  } else {
    body = renderPageView({
      page: view.page,
      tsxModuleUrl: options.tsxModuleUrl,
      tsxCompileError: options.tsxCompileError,
      fragmentOnly: options.fragmentOnly,
      live: options.live,
    });
  }
  const entries = buildPageNavSequence(session, round);
  const currentIndex = entries.findIndex(
    (entry) => entry.key === viewNavKey(view),
  );
  const topStrip = renderPageStrip(entries, currentIndex, false);
  const bottomStrip = renderPageStrip(entries, currentIndex, true);
  return `${topStrip}${body}${bottomStrip}`;
}

function viewShortTitle(view: ShellView): string {
  if (view.kind === "agreed") return "Agreed";
  if (view.kind === "work") return "Work";
  return view.page.title;
}

function pageDocumentTitle(session: PairSession, view: ShellView): string {
  return `${viewShortTitle(view)} · ${session.title}`;
}

function resolveViewRoute(
  session: PairSession,
  round: PairRound,
  view: ShellView,
): string {
  const sid = encodeURIComponent(session.id);
  if (view.kind === "agreed") {
    return round.number === session.round
      ? `/s/${sid}/agreed`
      : `/s/${sid}/r/${round.number}/agreed`;
  }
  if (view.kind === "work") return `/s/${sid}/work`;
  const pid = encodeURIComponent(view.page.id);
  return round.number === session.round
    ? `/s/${sid}/p/${pid}`
    : `/s/${sid}/r/${round.number}/p/${pid}`;
}

const PAIR_SHELL_VERSION = createHash("sha256")
  .update(PAIR_CARDS_CSS)
  .update("\0")
  .update(PAIR_SHELL_CSS)
  .update("\0")
  .update(PAIR_WORK_CSS)
  .update("\0")
  .update(buildShellClientScript({ sessionId: "", round: 0 }))
  .digest("hex")
  .slice(0, 12);

function isPastOutlineRevision(
  outline: OverlayOutlineConfig | undefined,
): boolean {
  return Boolean(outline && outline.currentRevision < outline.latestRevision);
}

function resolveFragmentPagePayload(view: ShellView): {
  readonly pageId: string | null;
  readonly data: unknown;
} {
  return view.kind === "page"
    ? { pageId: view.page.id, data: readPageData(view.page) }
    : { pageId: null, data: {} };
}

export function renderPairViewFragment(
  options: RenderPairViewFragmentOptions,
): PairViewFragment {
  const { session, round, view } = options;
  const isSnapshot = round.number !== session.round;
  const freezeInputs = isSnapshot || isPastOutlineRevision(options.outline);
  const { pageId, data } = resolveFragmentPagePayload(view);
  return {
    title: viewShortTitle(view),
    documentTitle: pageDocumentTitle(session, view),
    route: resolveViewRoute(session, round, view),
    round: round.number,
    latestRound: session.round,
    seenPages: session.seenPages[String(session.round)] ?? [],
    roundLabel: formatRoundMeta(session, round),
    view: view.kind,
    pageId,
    data,
    html: renderCanvasBody({
      session,
      round,
      view,
      tsxModuleUrl: options.tsxModuleUrl,
      tsxCompileError: options.tsxCompileError,
      fragmentOnly: true,
      live: options.live,
    }),
    navHtml: renderNavList({
      session,
      round,
      view,
      pageRevisions: options.pageRevisions,
    }),
    roundPopHtml: renderRoundPopover(session, round.number),
    tsxModuleUrl: options.tsxModuleUrl ?? null,
    tsxCompileError: options.tsxCompileError ?? null,
    tailwindCss: options.tailwindCss ?? "",
    isSnapshot,
    snapshotInputs: freezeInputs
      ? readRoundSnapshotInputs(options.snapshotInputs)
      : null,
    roundProgress: computeRoundProgressSummary(session, round, options.live),
    shellVersion: PAIR_SHELL_VERSION,
    sendIntents: buildSendIntents(session),
    sendDisabledReason: resolvePairSendDisabledReason(session) ?? null,
    ...(options.outline ? { outline: options.outline } : {}),
  };
}

function renderExportPageSection(options: {
  readonly page: PairPage;
  readonly showLabel: boolean;
}): string {
  const { page, showLabel } = options;
  const label = showLabel
    ? `<div class="pair-export-page-label">${escapeHtml(page.title)}</div>`
    : "";
  const body =
    page.kind === "tsx"
      ? renderTsxPageForOfflineExport({
          title: page.title,
          source: page.content,
          pageId: page.id,
          data: readPageData(page),
        })
      : page.content;
  return `<section class="pair-export-page" id="page-${escapeHtml(page.id)}" data-page-id="${escapeHtml(page.id)}">
${label}${body}
</section>`;
}

export function renderPairRoundExportHtml(
  options: RenderPairRoundExportOptions,
): string {
  const { session, round, theme } = options;
  const publishedPages = round.pages.filter((p) => p.status === "published");
  const hasTsxPages = publishedPages.some((p) => p.kind === "tsx");
  const snapshotInputs = readRoundSnapshotInputs(options.snapshotInputs);
  const themeStyle = formatInlineStyleTag(buildPairThemeCss(theme));
  const kitCss = hasTsxPages ? readExportKitCss() : null;
  const kitStyle = kitCss
    ? `\n<style id="__pair_kit__">${escapeInlineStyleCss(kitCss)}</style>`
    : "";
  const snapshotScript = hasTsxPages
    ? `\n<script id="__pair_snapshot_inputs__" type="application/json">${safeJsonForScript(snapshotInputs)}</script>`
    : "";
  const exportStyle = formatInlineStyleTag(EXPORT_DOC_CSS);
  const twStyle = options.tailwindCss
    ? `\n<style id="__pair_tw__">${escapeInlineStyleCss(options.tailwindCss)}</style>`
    : "";
  const toc =
    publishedPages.length > 1
      ? `<nav class="pair-export-toc" aria-label="Pages">${publishedPages
          .map(
            (p) =>
              `<a href="#page-${escapeHtml(p.id)}">${escapeHtml(p.title)}</a>`,
          )
          .join("")}</nav>`
      : "";
  const sections =
    publishedPages.length > 0
      ? publishedPages
          .map((p) =>
            renderExportPageSection({
              page: p,
              showLabel: publishedPages.length > 1,
            }),
          )
          .join("\n")
      : `<p class="pair-export-empty">No published pages in Round ${round.number}.</p>`;

  return `<!doctype html>
<html lang="en" ${buildHtmlThemeAttrs(theme)} data-pair-readonly="1">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(session.title)} · Round ${round.number}</title>
${themeStyle}${kitStyle}
${exportStyle}${twStyle}
</head>
<body>${snapshotScript}
<main class="pair-export-wrap">
  <header class="pair-export-header">
    <p class="pair-export-eyebrow">Round ${round.number}</p>
    <h1>${escapeHtml(session.title)}</h1>
    ${toc}
  </header>
  ${sections}
</main>
</body>
</html>`;
}

function buildShellSnapshotAttrs(options: {
  readonly round: PairRound;
  readonly session: PairSession;
  readonly view: ShellView;
  readonly snapshotInputs?: Record<string, unknown>;
  readonly outline?: OverlayOutlineConfig;
}): {
  readonly isSnapshot: boolean;
  readonly readonlyAttr: string;
  readonly snapshotInputsTag: string;
  readonly pageIdAttr: string;
} {
  const isSnapshot = options.round.number !== options.session.round;
  const isPastRev = Boolean(
    options.outline &&
    options.outline.currentRevision < options.outline.latestRevision,
  );
  const readonlyAttr = isSnapshot || isPastRev ? ' data-pair-readonly="1"' : "";
  const pageIdAttr =
    options.view.kind === "page"
      ? ` data-pair-page-id="${escapeHtml(options.view.page.id)}"`
      : "";
  if (!isSnapshot && !isPastRev) {
    return {
      isSnapshot: false,
      readonlyAttr,
      snapshotInputsTag: "",
      pageIdAttr,
    };
  }
  const frozen = readRoundSnapshotInputs(options.snapshotInputs);
  return {
    isSnapshot,
    readonlyAttr,
    snapshotInputsTag: `\n<script id="__pair_snapshot_inputs__" type="application/json">${safeJsonForScript(frozen)}</script>`,
    pageIdAttr,
  };
}

export function renderPairShellPage(options: RenderPairShellOptions): string {
  const { session, allSessions, round, view } = options;
  const liveness = sessionLiveness(session);
  const isLive = liveness === "live";
  const roundLabel = formatRoundMeta(session, round);
  const { isSnapshot, readonlyAttr, snapshotInputsTag, pageIdAttr } =
    buildShellSnapshotAttrs({
      round,
      session,
      view,
      snapshotInputs: options.snapshotInputs,
      outline: options.outline,
    });
  const handoff = buildOfflineHandoffPrompt(session);

  const themeStyle = formatInlineStyleTag(buildPairThemeCss(options.theme));
  const cardsStyle = formatInlineStyleTag(PAIR_CARDS_CSS);
  const shellStyle = formatInlineStyleTag(PAIR_SHELL_CSS);
  const workStyle = formatInlineStyleTag(PAIR_WORK_CSS);
  const userStyle = options.userThemeCss
    ? formatInlineStyleTag(options.userThemeCss)
    : "";
  const tailwindStyle = `<style id="__pair_tw__">${escapeInlineStyleCss(options.tailwindCss ?? "")}</style>`;
  const importMapTag = buildPairImportMapTag();

  const overlayConfig = buildOverlayConfig({
    session,
    round,
    view,
    liveness,
    handoff,
    overlayThemeCss: options.overlayThemeCss,
    outline: options.outline,
    overlayPrefs: options.overlayPrefs,
  });
  const overlayBoot = buildOverlayBootTags(
    overlayConfig,
    options.overlayScriptUrl ?? "/__pair/overlay/overlay.js",
  );
  const clientScript = buildShellClientScript({
    sessionId: session.id,
    round: round.number,
    latestRound: session.round,
    seenPages: session.seenPages[String(session.round)] ?? [],
    tsxModuleUrl: options.tsxModuleUrl ?? null,
    roundProgress: computeRoundProgressSummary(session, round, options.live),
    shellVersion: PAIR_SHELL_VERSION,
  });
  const canvasBody = renderCanvasBody({
    session,
    round,
    view,
    tsxModuleUrl: options.tsxModuleUrl,
    tsxCompileError: options.tsxCompileError,
    live: options.live,
  });

  const compactClearanceStyle = buildCompactClearanceStyleAttr(
    options.overlayPrefs,
  );

  return `<!doctype html>
<html lang="en" ${buildHtmlThemeAttrs(options.theme)}${readonlyAttr}${compactClearanceStyle}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<title>${escapeHtml(pageDocumentTitle(session, view))}</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 120 120'%3E%3Cg transform='translate(-66.05 -24.56) scale(1.3416)'%3E%3Cpath fill='%234d6ef2' transform='translate(55.92 104) scale(0.07 -0.07)' d='M224 -11Q170 -11 127.0 10.0Q84 31 60.0 67.0Q36 103 36 148Q36 202 64.0 233.5Q92 265 155.0 278.5Q218 292 322 292H375V214H323Q272 214 240.5 208.5Q209 203 195.5 190.0Q182 177 182 154Q182 126 201.5 108.0Q221 90 258 90Q287 90 309.5 103.5Q332 117 345.0 140.5Q358 164 358 194V309Q358 353 338.0 371.5Q318 390 270 390Q243 390 211.5 383.5Q180 377 142 362Q120 352 103.0 357.5Q86 363 77.0 377.5Q68 392 68.0 409.5Q68 427 78.0 443.5Q88 460 111 468Q158 487 199.5 494.0Q241 501 276 501Q353 501 402.5 478.5Q452 456 477.0 409.5Q502 363 502 290V68Q502 31 484.0 11.0Q466 -9 432 -9Q398 -9 379.5 11.0Q361 31 361 68V105L368 99Q362 65 342.5 40.5Q323 16 293.0 2.5Q263 -11 224 -11Z'/%3E%3Cpath fill='%234d6ef2' transform='translate(96.02 104) scale(0.07 -0.07)' d='M134 -8Q97 -8 77.5 13.5Q58 35 58 74V416Q58 456 77.5 477.5Q97 499 134 499Q170 499 189.5 477.5Q209 456 209 416V74Q209 35 190.0 13.5Q171 -8 134 -8Z'/%3E%3Cg transform='rotate(-10 105.64 64.07)'%3E%3Cpath d='M99.3 24.9H121.19A8.64 8.64 0 0 1 129.83 33.54V45.06A8.64 8.64 0 0 1 121.19 53.7H111.11L105.64 64.07L101.89 53.7H99.3A8.64 8.64 0 0 1 90.66 45.06V33.54A8.64 8.64 0 0 1 99.3 24.9Z' fill='%234d6ef2'/%3E%3Cpath d='M106.36 34.81L101.43 39.3L106.36 43.8M114.13 34.81L119.06 39.3L114.13 43.8M111.97 33.6L108.52 45.01' stroke='%23ffffff' fill='none' stroke-width='2.02' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E" />
<script>${SUBRESOURCE_RETRY_JS}</script>
<link rel="stylesheet" href="/__pair/vendor/kit.css" />
${themeStyle}
${cardsStyle}
${shellStyle}
${workStyle}
${userStyle}
${tailwindStyle}
${PRE_PAINT_SCRIPT}
${importMapTag}
</head>
<body class="pair-shell-body">
<div class="pair-app" id="pairApp">
  <div class="pair-grip left" data-pair-ignore="1" aria-hidden="true"></div>
  <div class="pair-grip right" data-pair-ignore="1" aria-hidden="true"></div>
  <div class="pair-app-body" id="pairAppBody">
    <aside class="pair-rail" data-pair-ignore="1" aria-label="Session navigation">
      <div class="pair-rail-top">
        <button type="button" class="pair-ses-btn" data-open="session" aria-haspopup="true">
          ${isLive ? "" : '<span class="pair-dot" title="Offline"></span>'}
          <span class="pair-ses-name">${escapeHtml(session.title)}</span>
          ${renderIcon("updown")}
        </button>
        <div class="pair-pop" id="pairSessionPop" hidden>${renderSessionPopover(allSessions, session.id)}</div>
      </div>
      <div class="pair-round-wrap">
        <button type="button" class="pair-round-btn${isSnapshot ? " is-snapshot" : ""}" id="pairRoundBtn" data-open="round" aria-haspopup="true">
          <span class="pair-round-text"><span id="pairRoundNum">Round ${round.number}</span><small class="pair-round-meta" id="pairRoundMeta"${roundLabel ? "" : " hidden"}>${escapeHtml(roundLabel)}</small></span>
          <span class="pair-snapshot-badge" id="pairSnapshotBadge"${isSnapshot ? "" : " hidden"}>Snapshot</span>
          ${renderIcon("down")}
        </button>
        <div class="pair-pop" id="pairRoundPop" hidden>${renderRoundPopover(session, round.number)}</div>
      </div>
      <div class="pair-rail-label">Pages</div>
      <nav class="pair-nav" id="pairNav" aria-label="Pages">${renderNavList({ session, round, view, pageRevisions: options.pageRevisions })}</nav>
    </aside>
    <div class="pair-grip side" data-pair-ignore="1" aria-hidden="true"></div>
    <div class="pair-scrim" data-pair-ignore="1"></div>
    <main class="pair-main pair-canvas"${readonlyAttr}>
      <div class="pair-scroll"><article class="pair-doc" data-pair-canvas="1"${pageIdAttr}>${canvasBody}</article></div>
    </main>
  </div>
</div>${snapshotInputsTag}
${overlayBoot.configTags}
${clientScript}
${overlayBoot.moduleTag}
</body>
</html>`;
}
