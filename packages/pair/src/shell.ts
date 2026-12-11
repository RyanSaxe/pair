import {
  deriveLiveness,
  formatInlineStyleTag,
  resolveThemePalettes,
} from "@pair/protocol";
import type { LivenessState, ThemeConfig } from "@pair/protocol";
import type { OverlayConfig } from "@pair/protocol/overlay-types";
import {
  PAIR_CARDS_CSS,
  renderAgreedCard,
  renderProposalCard,
} from "./cards/pair-cards.ts";
import { buildOfflineHandoffPrompt } from "./session-store.ts";
import type {
  PairPage,
  PairProposal,
  PairRound,
  PairSession,
} from "./session-types.ts";
import { buildShellClientScript } from "./shell-client.ts";
import { PAIR_SHELL_CSS, buildPairThemeCss } from "./shell-styles.ts";
import {
  buildPairImportMapTag,
  buildTsxCompileErrorMarkup,
  buildTsxMountMarkup,
} from "./tsx-page.ts";
import { getPhaseSendIntents } from "./workflow.ts";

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
  readonly overlayThemeCss?: string;
  readonly overlayScriptUrl?: string;
  readonly tsxModuleUrl?: string;
  readonly tsxCompileError?: string;
}

export interface RenderPairViewFragmentOptions {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly view: ShellView;
  readonly tsxModuleUrl?: string;
  readonly tsxCompileError?: string;
}

export interface PairViewFragment {
  readonly title: string;
  readonly documentTitle: string;
  readonly route: string;
  readonly round: number;
  readonly latestRound: number;
  readonly roundLabel: string;
  readonly view: "agreed" | "work" | "page";
  readonly html: string;
  readonly navHtml: string;
  readonly tsxModuleUrl: string | null;
  readonly tsxCompileError: string | null;
  readonly isSnapshot: boolean;
}

const ICONS = {
  down: '<path d="m6 9 6 6 6-6"/>',
  updown: '<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>',
  panel: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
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
  return `${latestRow}${rows}`;
}

function hasActiveProposalWork(session: PairSession): boolean {
  return session.proposals.some(
    (p) => p.state === "here" || p.state === "sub" || p.state === "agent",
  );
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
      let indicator = "";
      if (page.status === "started") {
        indicator = '<span class="pk-pulse" title="Building page"></span>';
      } else if (page.updated && !active && isLatest) {
        indicator =
          '<span class="pair-new-dot" title="Updated in this round"></span>';
      }
      return `<a class="pair-nav-item" href="${href}"${currentAttr}><span>${escapeHtml(page.title)}</span>${indicator}</a>`;
    })
    .join("");

  const workCurrent = view.kind === "work" ? ' aria-current="page"' : "";
  const workPulse =
    isLive && hasActiveProposalWork(session)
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

function renderWorkView(session: PairSession): string {
  if (session.proposals.length === 0) {
    return `<h1>Work</h1><p class="pair-lede">No work or proposals are queued in this session.</p>`;
  }
  const cards = session.proposals.map(renderProposalCardMarkup).join("\n");
  return `<h1>Work</h1>
<p class="pair-lede">The agent reports each step as read-only status rows. Use the proposal buttons to start or decline work.</p>
<div class="pk-stack">${cards}</div>`;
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

function renderPageView(options: {
  readonly page: PairPage;
  readonly tsxModuleUrl?: string;
  readonly tsxCompileError?: string;
  readonly fragmentOnly?: boolean;
}): string {
  const { page } = options;
  if (page.status === "started" || page.status === "pending") {
    const note =
      page.progressNote ??
      (page.status === "started"
        ? "The agent is writing this page now."
        : "This page is queued for the current round.");
    return `<section class="pair-loading-card" data-page-status="${escapeHtml(page.status)}">
  <div class="pair-loading-head">
    <span class="pk-pulse" aria-hidden="true"></span>
    <h2>${escapeHtml(page.title)}</h2>
  </div>
  <p class="pair-loading-note">${escapeHtml(note)}</p>
  <div class="pair-skeleton" aria-hidden="true">
    <div class="pair-skel-line w90"></div>
    <div class="pair-skel-line w75"></div>
    <div class="pair-skel-line w55"></div>
  </div>
</section>`;
  }
  if (page.kind === "tsx") {
    if (options.tsxCompileError) {
      return buildTsxCompileErrorMarkup(options.tsxCompileError);
    }
    if (options.tsxModuleUrl) {
      return options.fragmentOnly
        ? '<div id="__pair_tsx_root__" data-tsx-page="1"></div>'
        : buildTsxMountMarkup(options.tsxModuleUrl);
    }
  }
  return page.content;
}

function buildOverlayConfig(options: {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly liveness: LivenessState;
  readonly handoff: string;
  readonly overlayThemeCss?: string;
}): OverlayConfig {
  const { session, round, liveness, handoff, overlayThemeCss } = options;
  const firstPageId = round.pages[0]?.id;
  const revisionHrefTemplate = firstPageId
    ? `/s/{id}/r/{revision}/p/${encodeURIComponent(firstPageId)}`
    : `/s/{id}/agreed`;
  return {
    artifactId: session.id,
    title: session.title,
    apiBase: `/__pair/api/artifacts/${encodeURIComponent(session.id)}`,
    hubBase: "",
    revision: round.number,
    hasPrevious: round.number > 1,
    revisionHrefTemplate,
    ignoreSelectors: ["[data-pair-ignore]"],
    dockActions: [
      {
        id: "pair-sidebar",
        label: "Toggle sidebar",
        icon: "sidebar",
        position: "start",
        active: true,
        eventName: "pair:toggle-sidebar",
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
    ...(overlayThemeCss ? { themeCss: overlayThemeCss } : {}),
  };
}

function buildOverlayBootTags(
  config: OverlayConfig,
  scriptUrl: string,
): { readonly configTags: string; readonly moduleTag: string } {
  const safeJson = safeJsonForScript(config);
  const configTags = `<script id="__pair_config__" type="application/json">${safeJson}</script>
<script>window.__PAIR_OVERLAY_CONFIG__ = ${safeJson};</script>`;
  const moduleTag = `<script type="module" src="${escapeHtml(scriptUrl)}"></script>`;
  return { configTags, moduleTag };
}

function renderCanvasBody(options: {
  readonly session: PairSession;
  readonly view: ShellView;
  readonly tsxModuleUrl?: string;
  readonly tsxCompileError?: string;
  readonly fragmentOnly?: boolean;
}): string {
  const { session, view } = options;
  if (view.kind === "agreed") {
    return renderAgreedView(session);
  }
  if (view.kind === "work") {
    return renderWorkView(session);
  }
  return renderPageView({
    page: view.page,
    tsxModuleUrl: options.tsxModuleUrl,
    tsxCompileError: options.tsxCompileError,
    fragmentOnly: options.fragmentOnly,
  });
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
  return {
    title: viewShortTitle(view),
    documentTitle: pageDocumentTitle(session, view),
    route: resolveViewRoute(session, round, view),
    round: round.number,
    latestRound: session.round,
    roundLabel: round.label ?? round.phase,
    view: view.kind,
    html: renderCanvasBody({
      session,
      view,
      tsxModuleUrl: options.tsxModuleUrl,
      tsxCompileError: options.tsxCompileError,
      fragmentOnly: true,
    }),
    navHtml: renderNavList({ session, round, view, isLive }),
    tsxModuleUrl: options.tsxModuleUrl ?? null,
    tsxCompileError: options.tsxCompileError ?? null,
    isSnapshot: round.number !== session.round,
  };
}

export function renderPairShellPage(options: RenderPairShellOptions): string {
  const { session, allSessions, round, view } = options;
  const liveness = sessionLiveness(session);
  const isLive = liveness === "live";
  const roundLabel = round.label ?? round.phase;
  const isSnapshot = round.number !== session.round;
  const handoff = buildOfflineHandoffPrompt(session);

  const themeStyle = formatInlineStyleTag(buildPairThemeCss(options.theme));
  const cardsStyle = formatInlineStyleTag(PAIR_CARDS_CSS);
  const shellStyle = formatInlineStyleTag(PAIR_SHELL_CSS);
  const userStyle = options.userThemeCss
    ? formatInlineStyleTag(options.userThemeCss)
    : "";
  const importMapTag = buildPairImportMapTag();

  const overlayConfig = buildOverlayConfig({
    session,
    round,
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
  });
  const canvasBody = renderCanvasBody({
    session,
    view,
    tsxModuleUrl: options.tsxModuleUrl,
    tsxCompileError: options.tsxCompileError,
  });

  return `<!doctype html>
<html lang="en" ${buildHtmlThemeAttrs(options.theme)}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<title>${escapeHtml(pageDocumentTitle(session, view))}</title>
<link rel="stylesheet" href="/__pair/vendor/kit.css" />
${themeStyle}
${cardsStyle}
${shellStyle}
${userStyle}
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
        <button type="button" class="pair-rail-ic" data-act="collapse" aria-label="Hide navigation rail" title="Hide navigation rail">${renderIcon("panel")}</button>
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
    <div class="pair-scrim" data-pair-ignore="1" data-act="collapse"></div>
    <main class="pair-main pair-canvas">
      <div class="pair-scroll"><article class="pair-doc" data-pair-canvas="1">${canvasBody}</article></div>
    </main>
  </div>
</div>
${overlayBoot.configTags}
${clientScript}
${overlayBoot.moduleTag}
</body>
</html>`;
}
