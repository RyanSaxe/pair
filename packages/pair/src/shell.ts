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
import {
  buildOfflineHandoffPrompt,
  countRoundOpenDecisions,
} from "./session-store.ts";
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
  readonly planPrompt?: string;
  readonly tsxModuleUrl?: string;
  readonly tsxCompileError?: string;
}

const ICONS = {
  down: '<path d="m6 9 6 6 6-6"/>',
  updown: '<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>',
  panel: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
} as const;

type IconName = keyof typeof ICONS;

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

  const hubLink =
    '<div class="pair-pop-sep"></div><a class="pair-pop-row pair-pop-hub" href="/"><span class="pair-grow"><div class="pair-t">All sessions &amp; artifacts</div></span><span class="pair-s">/</span></a>';
  return `${parts.join("")}${hubLink}`;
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
  const ordered = session.rounds.toSorted((a, b) => b.number - a.number);
  return ordered
    .map((r) => {
      const href = resolveRoundHref(session, r);
      const meta = r.label ?? r.phase;
      const chk = r.number === activeRound ? renderIcon("check", "chk") : "";
      return `<a class="pair-pop-row" href="${href}"><span class="pair-grow"><div class="pair-t">Round ${r.number}</div></span><span class="pair-s">${escapeHtml(meta)}</span>${chk}</a>`;
    })
    .join("");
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

interface ActiveProgressSummary {
  readonly href: string;
  readonly headline: string;
  readonly detail: string;
}

function isRunningProposal(prop: PairProposal): boolean {
  const active =
    prop.state === "here" || prop.state === "sub" || prop.state === "agent";
  return active && prop.steps.some((step) => step.status === "running");
}

function formatProposalProgress(
  sid: string,
  prop: PairProposal | undefined,
  count: number,
): ActiveProgressSummary {
  const activeStep = prop?.steps.find((step) => step.status === "running");
  return {
    href: `/s/${sid}/work`,
    headline: prop ? prop.title : `${count} tasks running`,
    detail: activeStep?.label ?? "Running",
  };
}

function resolveActiveProgress(
  session: PairSession,
  round: PairRound,
): ActiveProgressSummary | null {
  const sid = encodeURIComponent(session.id);
  const startedPages = round.pages.filter((page) => page.status === "started");
  const runningProgress = session.progress.filter(
    (entry) => entry.status === "running",
  );
  const runningProposals = session.proposals.filter(isRunningProposal);

  const count =
    startedPages.length + runningProgress.length + runningProposals.length;
  if (count === 0) return null;

  const firstPage = startedPages[0];
  if (firstPage) {
    return {
      href: `/s/${sid}/p/${encodeURIComponent(firstPage.id)}`,
      headline:
        count === 1 ? `Building ${firstPage.title}` : `${count} tasks running`,
      detail: firstPage.progressNote ?? "Writing page",
    };
  }
  const firstProgress = runningProgress[0];
  if (firstProgress) {
    return {
      href: `/s/${sid}/work`,
      headline: count === 1 ? firstProgress.name : `${count} tasks running`,
      detail: firstProgress.detail,
    };
  }
  return formatProposalProgress(sid, runningProposals[0], count);
}

function renderActiveRailFooter(
  session: PairSession,
  round: PairRound,
): string {
  const summary = resolveActiveProgress(session, round);
  if (!summary) return "";
  return `<div class="pair-rail-bottom">
      <a class="pair-progress" id="pairProgressLink" href="${summary.href}"><span class="pk-pulse" aria-hidden="true"></span><b>${escapeHtml(summary.headline)}</b><small>${escapeHtml(summary.detail)}</small></a>
    </div>`;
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
      return buildTsxMountMarkup(options.tsxModuleUrl);
    }
  }
  return page.content;
}

function renderPlanHandoffStrip(roundNumber: number): string {
  return `<section class="pair-plan-strip" data-plan-handoff="1" data-pair-ignore="1">
  <div class="pair-plan-strip-meta">
    <b>Plan snapshot ready (Round ${roundNumber})</b>
    <small>All decisions are settled. Build here or hand off to a fresh builder.</small>
  </div>
  <div class="pair-plan-strip-acts">
    <button type="button" class="pk-btn primary" data-plan-action="build-here">Build here</button>
    <button type="button" class="pk-btn" data-plan-action="spawn-builder">Spawn fresh builder</button>
    <button type="button" class="pk-btn" data-plan-action="copy-prompt">Copy prompt</button>
  </div>
</section>`;
}

function buildOverlayConfig(options: {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly liveness: LivenessState;
  readonly handoff: string;
  readonly overlayThemeCss?: string;
}): OverlayConfig {
  const { session, round, liveness, handoff, overlayThemeCss } = options;
  return {
    artifactId: session.id,
    title: session.title,
    apiBase: `/__pair/api/artifacts/${encodeURIComponent(session.id)}`,
    hubBase: "",
    revision: round.number,
    hasPrevious: round.number > 1,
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
  readonly round: PairRound;
  readonly view: ShellView;
  readonly planPrompt?: string;
  readonly tsxModuleUrl?: string;
  readonly tsxCompileError?: string;
}): string {
  const { session, round, view, planPrompt } = options;
  const parts: string[] = [];
  if (round.number !== session.round) {
    parts.push(
      `<div class="pair-snapshot-bar" data-pair-ignore="1"><span>Viewing Round ${round.number} snapshot.</span><a href="/s/${encodeURIComponent(session.id)}/agreed">Go to Latest (Round ${session.round})</a></div>`,
    );
  }
  const isCompletePlan =
    session.phase === "plan" &&
    round.number === session.round &&
    Boolean(planPrompt) &&
    countRoundOpenDecisions(round) === 0;
  if (isCompletePlan) {
    parts.push(renderPlanHandoffStrip(round.number));
  }
  if (view.kind === "agreed") {
    parts.push(renderAgreedView(session));
  } else if (view.kind === "work") {
    parts.push(renderWorkView(session));
  } else {
    parts.push(
      renderPageView({
        page: view.page,
        tsxModuleUrl: options.tsxModuleUrl,
        tsxCompileError: options.tsxCompileError,
      }),
    );
  }
  return parts.join("\n");
}

function pageDocumentTitle(session: PairSession, view: ShellView): string {
  if (view.kind === "agreed") return `Agreed · ${session.title}`;
  if (view.kind === "work") return `Work · ${session.title}`;
  return `${view.page.title} · ${session.title}`;
}

function needsImportMap(options: RenderPairShellOptions): boolean {
  return (
    options.view.kind === "page" &&
    options.view.page.kind === "tsx" &&
    options.view.page.status === "published" &&
    !options.tsxCompileError &&
    Boolean(options.tsxModuleUrl)
  );
}

export function renderPairShellPage(options: RenderPairShellOptions): string {
  const { session, allSessions, round, view } = options;
  const liveness = sessionLiveness(session);
  const isLive = liveness === "live";
  const roundLabel = round.label ?? round.phase;
  const handoff = buildOfflineHandoffPrompt(session);

  const themeStyle = formatInlineStyleTag(buildPairThemeCss(options.theme));
  const cardsStyle = formatInlineStyleTag(PAIR_CARDS_CSS);
  const shellStyle = formatInlineStyleTag(PAIR_SHELL_CSS);
  const userStyle = options.userThemeCss
    ? formatInlineStyleTag(options.userThemeCss)
    : "";
  const importMapTag = needsImportMap(options) ? buildPairImportMapTag() : "";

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
    planPrompt: options.planPrompt,
  });
  const canvasBody = renderCanvasBody({
    session,
    round,
    view,
    planPrompt: options.planPrompt,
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
${importMapTag}
</head>
<body class="pair-shell-body">
<div class="pair-app" id="pairApp">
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
      <button type="button" class="pair-round-btn" data-open="round" aria-haspopup="true">
        <span>Round ${round.number}<small>${escapeHtml(roundLabel)}</small></span>
        ${renderIcon("down")}
      </button>
      <div class="pair-pop" id="pairRoundPop" hidden>${renderRoundPopover(session, round.number)}</div>
    </div>
    <div class="pair-rail-label">Pages</div>
    <nav class="pair-nav" aria-label="Pages">${renderNavList({ session, round, view, isLive })}</nav>
    ${renderActiveRailFooter(session, round)}
  </aside>
  <div class="pair-scrim" data-pair-ignore="1" data-act="collapse"></div>
  <main class="pair-main pair-canvas">
    <div class="pair-scroll"><article class="pair-doc">${canvasBody}</article></div>
  </main>
</div>
<div class="pair-toast" id="pairToast" data-pair-ignore="1" hidden></div>
${overlayBoot.configTags}
${clientScript}
${overlayBoot.moduleTag}
</body>
</html>`;
}
