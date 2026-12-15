import {
  deriveLiveness,
  escapeInlineStyleCss,
  formatInlineStyleTag,
  resolveThemePalettes,
} from "@ryansaxe/pair-protocol";
import type { LivenessState, ThemeConfig } from "@ryansaxe/pair-protocol";
import type { OverlayConfig } from "@ryansaxe/pair-protocol/overlay-types";
import {
  PAIR_CARDS_CSS,
  renderAgreedCard,
  renderInProgressPageCard,
  renderProposalCard,
  renderRoundProgressCard,
  renderRoundTimingSummary,
} from "./cards/pair-cards.ts";
import type { RoundProgressItem } from "./cards/pair-cards.ts";
import { buildOfflineHandoffPrompt } from "./session-store.ts";
import type {
  PairPage,
  PairProposal,
  PairRound,
  PairSession,
} from "./session-types.ts";
import { buildShellClientScript } from "./shell-client.ts";
import type { RoundProgressSummary } from "./shell-client.ts";
import { PAIR_SHELL_CSS, buildPairThemeCss } from "./shell-styles.ts";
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
}

export interface RenderPairViewFragmentOptions {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly view: ShellView;
  readonly tsxModuleUrl?: string;
  readonly tsxCompileError?: string;
  readonly tailwindCss?: string;
  readonly snapshotInputs?: Record<string, unknown>;
}

export interface PairViewFragment {
  readonly title: string;
  readonly documentTitle: string;
  readonly route: string;
  readonly round: number;
  readonly latestRound: number;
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
      const dotCls = options.isLive ? "pair-dot live" : "pair-dot";
      const sub = options.isLive
        ? ""
        : `<div class="pair-s">${item.archived ? "Archived" : "Offline"} · Round ${item.round}</div>`;
      const chk =
        item.id === options.currentId ? renderIcon("check", "chk") : "";
      return `<a class="pair-pop-row" href="/s/${encodeURIComponent(item.id)}"><span class="${dotCls}"></span><span class="pair-grow"><div class="pair-t">${escapeHtml(item.title)}</div>${sub}</span>${chk}</a>`;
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
  if (round.number !== session.round && firstPage) {
    return `/s/${sid}/r/${round.number}/p/${encodeURIComponent(firstPage.id)}`;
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
      const meta = r.label ?? r.phase;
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

function hasActiveProposalWork(session: PairSession): boolean {
  return session.proposals.some(
    (p) => p.state === "here" || p.state === "sub" || p.state === "agent",
  );
}

function hasActiveRoundBuild(session: PairSession, round: PairRound): boolean {
  const hasActivePage = round.pages.some(
    (p) => p.status === "started" || p.status === "pending",
  );
  if (hasActivePage) return true;
  return session.progress.some((entry) => entry.status === "running");
}

function computeRoundProgressSummary(
  session: PairSession,
  round: PairRound,
): RoundProgressSummary {
  const activePage =
    round.pages.find((p) => p.status === "started") ??
    round.pages.find((p) => p.status === "pending");
  if (activePage) {
    const done = round.pages.filter((p) => p.status === "published").length;
    return {
      active: true,
      title: activePage.title,
      done,
      total: round.pages.length,
    };
  }
  const runningEntry = session.progress.find((e) => e.status === "running");
  if (runningEntry) {
    const done = session.progress.filter((e) => e.status === "done").length;
    return {
      active: true,
      title: runningEntry.name,
      done,
      total: session.progress.length,
    };
  }
  return {
    active: false,
    title: "",
    done: round.pages.length,
    total: round.pages.length,
  };
}

function renderNavPageIndicator(options: {
  readonly page: PairPage;
  readonly active: boolean;
  readonly isLatest: boolean;
}): string {
  const { page, active, isLatest } = options;
  if (page.status === "started") {
    return '<span class="pk-pulse" title="Building page"></span>';
  }
  if (page.status === "published" && page.updated && !active && isLatest) {
    return `<span class="pair-new-tag" data-new-badge="${escapeHtml(page.id)}">new</span>`;
  }
  return "";
}

function renderNavList(options: {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly view: ShellView;
  readonly isLive: boolean;
}): string {
  const { session, round, view, isLive } = options;
  const isLatest = round.number === session.round;
  const sid = encodeURIComponent(session.id);

  const agreedCurrent = view.kind === "agreed" ? ' aria-current="page"' : "";
  const agreedLink = `<a class="pair-nav-item" href="/s/${sid}/agreed"${agreedCurrent}><span>Agreed</span></a>`;

  const pageLinks = round.pages
    .map((page) => {
      const active = view.kind === "page" && view.page.id === page.id;
      const href = isLatest
        ? `/s/${sid}/p/${encodeURIComponent(page.id)}`
        : `/s/${sid}/r/${round.number}/p/${encodeURIComponent(page.id)}`;
      const currentAttr = active ? ' aria-current="page"' : "";
      const itemCls =
        page.status === "pending"
          ? "pair-nav-item is-pending"
          : "pair-nav-item";
      const indicator = renderNavPageIndicator({ page, active, isLatest });
      return `<a class="${itemCls}" href="${href}" data-page-id="${escapeHtml(page.id)}"${currentAttr}><span>${escapeHtml(page.title)}</span>${indicator}</a>`;
    })
    .join("");

  const workCurrent = view.kind === "work" ? ' aria-current="page"' : "";
  const workRunning =
    (isLive && hasActiveProposalWork(session)) ||
    hasActiveRoundBuild(session, round);
  const workPulse = workRunning
    ? '<span class="pk-pulse" title="Work is running"></span>'
    : "";
  const workLink = `<div class="pair-nav-sep"></div><a class="pair-nav-item" href="/s/${sid}/work"${workCurrent}><span>Work</span>${workPulse}</a>`;

  return `${agreedLink}${pageLinks}${workLink}`;
}

function renderProposalCardMarkup(proposal: PairProposal): string {
  return renderProposalCard({
    id: proposal.id,
    title: proposal.title,
    subtitle: proposal.delivers,
    steps: proposal.steps,
    state: proposal.state,
    recommend: proposal.recommend,
    planItFirst: proposal.planItFirst,
    showPlanItFirst: true,
  });
}

function mapPageToProgressState(
  status: PairPage["status"],
): RoundProgressItem["state"] {
  if (status === "published") return "done";
  if (status === "started") return "now";
  return "queued";
}

function mapWorkStepToProgressState(
  status: "done" | "running" | "queued",
): RoundProgressItem["state"] {
  if (status === "done") return "done";
  if (status === "running") return "now";
  return "queued";
}

function resolveProgressPageHref(options: {
  readonly sid: string;
  readonly pid: string;
  readonly roundNumber: number;
  readonly isLatest: boolean;
  readonly state: RoundProgressItem["state"];
}): string | undefined {
  if (options.state === "queued") return undefined;
  if (options.isLatest) return `/s/${options.sid}/p/${options.pid}`;
  return `/s/${options.sid}/r/${options.roundNumber}/p/${options.pid}`;
}

function buildRoundProgressItems(
  session: PairSession,
  round: PairRound,
): RoundProgressItem[] {
  const isLatest = round.number === session.round;
  const sid = encodeURIComponent(session.id);
  if (round.pages.length > 0) {
    return round.pages.map((page) => {
      const state = mapPageToProgressState(page.status);
      const pid = encodeURIComponent(page.id);
      const href = resolveProgressPageHref({
        sid,
        pid,
        roundNumber: round.number,
        isLatest,
        state,
      });
      return {
        id: page.id,
        title: page.title,
        state,
        href,
        note: page.progressNote,
        startedAt: page.startedAt,
        updatedAt: page.updatedAt,
      };
    });
  }
  return session.progress.map((entry) => ({
    id: entry.id,
    title: entry.name,
    state: mapWorkStepToProgressState(entry.status),
    note: entry.detail,
    updatedAt: entry.updatedAt,
  }));
}

function renderWorkProgressSection(
  session: PairSession,
  round: PairRound,
): string {
  if (hasActiveRoundBuild(session, round)) {
    const items = buildRoundProgressItems(session, round);
    if (items.length > 0) {
      return renderRoundProgressCard({
        roundNumber: round.number,
        startedAt: round.startedAt ?? round.createdAt,
        items,
      });
    }
  }
  const allPublished =
    round.pages.length > 0 &&
    round.pages.every((page) => page.status === "published");
  if (allPublished && round.completedAt) {
    return renderRoundTimingSummary({
      roundNumber: round.number,
      startedAt: round.startedAt ?? round.createdAt,
      completedAt: round.completedAt,
      pages: round.pages,
    });
  }
  return "";
}

function renderWorkView(session: PairSession, round: PairRound): string {
  const progressSection = renderWorkProgressSection(session, round);
  const proposalCards = session.proposals.map(renderProposalCardMarkup);

  if (!progressSection && proposalCards.length === 0) {
    return `<h1>Work</h1><p class="pair-lede">No work or proposals are queued in this session.</p>`;
  }

  const lede =
    proposalCards.length > 0
      ? '<p class="pair-lede">The agent reports each step as read-only status rows. Use the proposal buttons to start or decline work.</p>'
      : "";
  const stackParts = [progressSection, ...proposalCards].filter(
    (part) => part.length > 0,
  );
  return `<h1>Work</h1>
${lede}
<div class="pk-stack">${stackParts.join("\n")}</div>`;
}

function renderAgreedView(session: PairSession): string {
  const card = renderAgreedCard({
    task: session.agreed.task,
    items: session.agreed.items,
  });
  return `<h1>Agreed</h1>
<p class="pair-lede">Settled choices and task scope for ${escapeHtml(session.title)}.</p>
${card}`;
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
}): string {
  const { page } = options;
  if (page.status === "started" || page.status === "pending") {
    return renderInProgressPageCard(page);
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

function buildOverlayConfig(options: {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly view: ShellView;
  readonly liveness: LivenessState;
  readonly handoff: string;
  readonly overlayThemeCss?: string;
}): OverlayConfig {
  const { session, round, view, liveness, handoff, overlayThemeCss } = options;
  return {
    artifactId: session.id,
    title: session.title,
    apiBase: `/__pair/api/artifacts/${encodeURIComponent(session.id)}`,
    hubBase: "",
    revision: round.number,
    hasPrevious: round.number > 1,
    hideRevisionFooter: true,
    readOnlyNotes: round.number !== session.round,
    suppressStatusPill: view.kind === "work",
    ignoreSelectors: ["[data-pair-ignore]"],
    dockActions: [
      {
        id: "pair-sidebar",
        label: "Toggle sidebar",
        icon: "sidebar",
        position: "start",
        active: true,
        eventName: "pair:toggle-sidebar",
        shortcut: "\\",
        priority: 90,
      },
    ],
    settingsSections: [
      {
        id: "pair-layout",
        label: "Session",
        description: "Layout and export controls for this pair session.",
        eventName: "pair:setting-action",
        fields: [
          {
            id: "reset-frame-width",
            kind: "action",
            label: "Reset frame and sidebar width",
            description: "Restore default page and sidebar widths.",
            actionLabel: "Reset",
          },
          {
            id: "export-round",
            kind: "action",
            label: "Export current round HTML",
            description: "Download a standalone HTML copy of this round.",
            actionLabel: "Export",
          },
        ],
      },
    ],
    sendIntents: getPhaseSendIntents(session.phase).map((intent) => ({
      id: intent.id,
      label: intent.label,
      description: intent.description,
      isDefault: intent.isDefault,
    })),
    liveness,
    handoffPrompt: handoff,
    namespace: session.namespace,
    scopeLabel: "session",
    revisionLabel: "round",
    ...(overlayThemeCss ? { themeCss: overlayThemeCss } : {}),
  };
}

function buildOverlayBootTags(
  config: OverlayConfig,
  scriptUrl: string,
): { readonly configTags: string; readonly moduleTag: string } {
  const safeJson = safeJsonForScript(config);
  const earlyGuard = `(function(){if(window.pairOverlayGuard)return;var g={hostId:"__pair_overlay_host__",shieldActive:false,onEscape:null};window.pairOverlayGuard=g;function h(){return document.getElementById(g.hostId);}function inH(e){var el=h();return Boolean(el&&(e.composedPath?e.composedPath().indexOf(el)!==-1:el.contains(e.target)));}window.addEventListener("focusout",function(e){var el=h();var n=e.relatedTarget;if(el&&(n===el||(n instanceof Node&&el.contains(n))))e.stopImmediatePropagation();},true);window.addEventListener("keydown",function(e){if(e.key==="Escape"&&g.onEscape&&g.onEscape()){e.preventDefault();e.stopPropagation();e.stopImmediatePropagation();}},true);["pointerdown","pointerup","pointermove","mousedown","mouseup","click","touchstart","touchend","touchmove","contextmenu"].forEach(function(t){window.addEventListener(t,function(e){if(!g.shieldActive||inH(e))return;if(e.cancelable)e.preventDefault();e.stopPropagation();e.stopImmediatePropagation();},true);});})();`;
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
  return [
    { key: "agreed", title: "Agreed", href: `/s/${sid}/agreed` },
    ...pages,
    { key: "work", title: "Work", href: `/s/${sid}/work` },
  ];
}

function viewNavKey(view: ShellView): string {
  if (view.kind === "agreed") return "agreed";
  if (view.kind === "work") return "work";
  return `page:${view.page.id}`;
}

function renderPageStripArrow(
  direction: "prev" | "next",
  target: PageNavEntry | undefined,
): string {
  const isPrev = direction === "prev";
  const path = isPrev ? ICONS.chevronLeft : ICONS.chevronRight;
  const icon = `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
  if (!target) {
    const label = isPrev ? "No previous page" : "No next page";
    return `<button type="button" class="pg-arrow" disabled aria-label="${label}" title="${label}">${icon}</button>`;
  }
  const label = escapeHtml(
    isPrev ? `Previous: ${target.title} ([)` : `Next: ${target.title} (])`,
  );
  return `<a class="pg-arrow" href="${target.href}" data-pg-nav="${direction}" title="${label}" aria-label="${label}">${icon}</a>`;
}

function renderPageStrip(
  entries: readonly PageNavEntry[],
  currentIndex: number,
  end: boolean,
): string {
  const current = entries[currentIndex];
  if (entries.length <= 1 || !current) return "";
  const prevArrow = renderPageStripArrow("prev", entries[currentIndex - 1]);
  const nextArrow = renderPageStripArrow("next", entries[currentIndex + 1]);
  const cls = end ? "pg-strip end" : "pg-strip";
  return `<nav class="${cls}" data-pair-ignore="1" aria-label="Page navigation"><span class="pg-where"><b>${escapeHtml(current.title)}</b> · ${currentIndex + 1} of ${entries.length}</span><span class="pg-arrows">${prevArrow}${nextArrow}</span></nav>`;
}

function renderCanvasBody(options: {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly view: ShellView;
  readonly tsxModuleUrl?: string;
  readonly tsxCompileError?: string;
  readonly fragmentOnly?: boolean;
}): string {
  const { session, round, view } = options;
  let body: string;
  if (view.kind === "agreed") {
    body = renderAgreedView(session);
  } else if (view.kind === "work") {
    body = renderWorkView(session, round);
  } else {
    body = renderPageView({
      page: view.page,
      tsxModuleUrl: options.tsxModuleUrl,
      tsxCompileError: options.tsxCompileError,
      fragmentOnly: options.fragmentOnly,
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
  if (view.kind === "agreed") return `/s/${sid}/agreed`;
  if (view.kind === "work") return `/s/${sid}/work`;
  const pid = encodeURIComponent(view.page.id);
  return round.number === session.round
    ? `/s/${sid}/p/${pid}`
    : `/s/${sid}/r/${round.number}/p/${pid}`;
}

export function renderPairViewFragment(
  options: RenderPairViewFragmentOptions,
): PairViewFragment {
  const { session, round, view } = options;
  const isLive = sessionLiveness(session) === "live";
  const isSnapshot = round.number !== session.round;
  return {
    title: viewShortTitle(view),
    documentTitle: pageDocumentTitle(session, view),
    route: resolveViewRoute(session, round, view),
    round: round.number,
    latestRound: session.round,
    roundLabel: round.label ?? round.phase,
    view: view.kind,
    pageId: view.kind === "page" ? view.page.id : null,
    data: view.kind === "page" ? readPageData(view.page) : {},
    html: renderCanvasBody({
      session,
      round,
      view,
      tsxModuleUrl: options.tsxModuleUrl,
      tsxCompileError: options.tsxCompileError,
      fragmentOnly: true,
    }),
    navHtml: renderNavList({ session, round, view, isLive }),
    roundPopHtml: renderRoundPopover(session, round.number),
    tsxModuleUrl: options.tsxModuleUrl ?? null,
    tsxCompileError: options.tsxCompileError ?? null,
    tailwindCss: options.tailwindCss ?? "",
    isSnapshot,
    snapshotInputs: isSnapshot
      ? readRoundSnapshotInputs(options.snapshotInputs)
      : null,
    roundProgress: computeRoundProgressSummary(session, round),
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
}): {
  readonly isSnapshot: boolean;
  readonly readonlyAttr: string;
  readonly snapshotInputsTag: string;
  readonly pageIdAttr: string;
} {
  const isSnapshot = options.round.number !== options.session.round;
  const pageIdAttr =
    options.view.kind === "page"
      ? ` data-pair-page-id="${escapeHtml(options.view.page.id)}"`
      : "";
  if (!isSnapshot) {
    return {
      isSnapshot: false,
      readonlyAttr: "",
      snapshotInputsTag: "",
      pageIdAttr,
    };
  }
  const frozen = readRoundSnapshotInputs(options.snapshotInputs);
  return {
    isSnapshot: true,
    readonlyAttr: ' data-pair-readonly="1"',
    snapshotInputsTag: `\n<script id="__pair_snapshot_inputs__" type="application/json">${safeJsonForScript(frozen)}</script>`,
    pageIdAttr,
  };
}

export function renderPairShellPage(options: RenderPairShellOptions): string {
  const { session, allSessions, round, view } = options;
  const liveness = sessionLiveness(session);
  const isLive = liveness === "live";
  const roundLabel = round.label ?? round.phase;
  const { isSnapshot, readonlyAttr, snapshotInputsTag, pageIdAttr } =
    buildShellSnapshotAttrs({
      round,
      session,
      view,
      snapshotInputs: options.snapshotInputs,
    });
  const handoff = buildOfflineHandoffPrompt(session);

  const themeStyle = formatInlineStyleTag(buildPairThemeCss(options.theme));
  const cardsStyle = formatInlineStyleTag(PAIR_CARDS_CSS);
  const shellStyle = formatInlineStyleTag(PAIR_SHELL_CSS);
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
  });
  const overlayBoot = buildOverlayBootTags(
    overlayConfig,
    options.overlayScriptUrl ?? "/__pair/overlay/overlay.js",
  );
  const clientScript = buildShellClientScript({
    sessionId: session.id,
    round: round.number,
    latestRound: session.round,
    tsxModuleUrl: options.tsxModuleUrl ?? null,
    roundProgress: computeRoundProgressSummary(session, round),
  });
  const canvasBody = renderCanvasBody({
    session,
    round,
    view,
    tsxModuleUrl: options.tsxModuleUrl,
    tsxCompileError: options.tsxCompileError,
  });

  return `<!doctype html>
<html lang="en" ${buildHtmlThemeAttrs(options.theme)}${readonlyAttr}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<title>${escapeHtml(pageDocumentTitle(session, view))}</title>
<link rel="stylesheet" href="/__pair/vendor/kit.css" />
${themeStyle}
${cardsStyle}
${shellStyle}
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
          <span class="pair-dot${isLive ? " live" : ""}"></span>
          <span class="pair-ses-name">${escapeHtml(session.title)}</span>
          ${renderIcon("updown")}
        </button>
        <div class="pair-pop" id="pairSessionPop" hidden>${renderSessionPopover(allSessions, session.id)}</div>
      </div>
      <div class="pair-round-wrap">
        <button type="button" class="pair-round-btn${isSnapshot ? " is-snapshot" : ""}" id="pairRoundBtn" data-open="round" aria-haspopup="true">
          <span class="pair-round-text"><span id="pairRoundNum">Round ${round.number}</span><small id="pairRoundMeta">${escapeHtml(roundLabel)}</small></span>
          <span class="pair-snapshot-badge" id="pairSnapshotBadge"${isSnapshot ? "" : " hidden"}>Snapshot</span>
          ${renderIcon("down")}
        </button>
        <div class="pair-pop" id="pairRoundPop" hidden>${renderRoundPopover(session, round.number)}</div>
      </div>
      <div class="pair-rail-label">Pages</div>
      <nav class="pair-nav" id="pairNav" aria-label="Pages">${renderNavList({ session, round, view, isLive })}</nav>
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
