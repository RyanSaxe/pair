import {
  THEME_PRESETS,
  THEME_PRESET_IDS,
  deriveLiveness,
  formatInlineStyleTag,
  resolveThemePalettes,
} from "@pair/protocol";
import type { LivenessState, ThemeConfig, ThemePresetId } from "@pair/protocol";
import {
  AgreedCard,
  ProposalCard,
  UI_BASE_CSS,
  WorkCard,
  buildUiThemeCss,
  formatElapsedSeconds,
} from "@pair/ui";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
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
import { PAIR_SHELL_CSS } from "./shell-styles.ts";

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
  readonly overlayScriptUrl?: string;
  readonly planPrompt?: string;
}

const ICONS = {
  down: '<path d="m6 9 6 6 6-6"/>',
  updown: '<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>',
  panel: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  menu: '<path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h16"/>',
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

function renderIcon(name: IconName, extraClass?: string): string {
  const cls = extraClass ? `pair-ic ${extraClass}` : "pair-ic";
  return `<span class="${cls}" aria-hidden="true"><svg viewBox="0 0 24 24">${ICONS[name]}</svg></span>`;
}

function renderSwatch(preset: ThemePresetId, mode: "light" | "dark"): string {
  const tokens = THEME_PRESETS[preset][mode];
  return `<i style="background:${escapeHtml(tokens.page)}"></i><i style="background:${escapeHtml(tokens.accent)}"></i><i style="background:${escapeHtml(tokens.fg)}"></i>`;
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
    attrs.push(`data-mode="${palettes.mode}"`);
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
      const badge =
        options.isLive && item.lease
          ? `<span class="pair-badge">${escapeHtml(item.lease.cli)}</span>`
          : "";
      const sub = options.isLive
        ? ""
        : `<div class="pair-s">${item.archived ? "Archived" : "Offline"} · Round ${item.round}</div>`;
      const chk =
        item.id === options.currentId ? renderIcon("check", "chk") : "";
      return `<a class="pair-pop-row" href="/s/${encodeURIComponent(item.id)}"><span class="${dotCls}"></span><span class="pair-grow"><div class="pair-t">${escapeHtml(item.title)}</div>${sub}</span>${badge}${chk}</a>`;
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

  const hasActiveWork =
    isLive &&
    session.proposals.some(
      (p) => p.state === "here" || p.state === "sub" || p.state === "agent",
    );
  const workCurrent = view.kind === "work" ? ' aria-current="page"' : "";
  const workPulse = hasActiveWork
    ? '<span class="pk-pulse" title="Work is running"></span>'
    : "";
  const workLink = `<div class="pair-nav-sep"></div><a class="pair-nav-item" href="/s/${sid}/work"${workCurrent}><span>Work</span>${workPulse}</a>`;

  return `${agreedLink}${pageLinks}${workLink}`;
}

function renderProgressRows(session: PairSession, isLive: boolean): string {
  if (session.progress.length === 0) {
    const title = isLive ? "Agent connected" : "No agent running";
    const sub = isLive ? "Waiting for next update" : "Work is paused";
    return `<div class="pair-pop-row"><span class="pair-dot${isLive ? " live" : ""}"></span><span class="pair-grow"><div class="pair-t">${title}</div><div class="pair-s">${sub}</div></span></div>`;
  }
  return session.progress
    .map((entry) => {
      const icon =
        entry.status === "done"
          ? '<span class="pair-ok-dot"></span>'
          : '<span class="pk-pulse"></span>';
      const time =
        entry.elapsedSeconds === undefined
          ? entry.status
          : formatElapsedSeconds(entry.elapsedSeconds);
      return `<div class="pair-pop-row">${icon}<span class="pair-grow"><div class="pair-t">${escapeHtml(entry.name)}</div><div class="pair-s">${escapeHtml(entry.detail)}</div></span><span class="pair-time">${escapeHtml(time)}</span></div>`;
    })
    .join("");
}

function resolveProgressHeadline(
  session: PairSession,
  isLive: boolean,
  runningCount: number,
): string {
  if (!isLive) return "No agent running";
  if (runningCount > 0) {
    const noun = runningCount === 1 ? "task" : "tasks";
    return `${runningCount} ${noun} running`;
  }
  return `${session.lease?.cli ?? "Agent"} ready`;
}

function renderProgressCardAndPopover(
  session: PairSession,
  isLive: boolean,
): string {
  const runningEntries = session.progress.filter((p) => p.status === "running");
  const popRows = renderProgressRows(session, isLive);
  const btnDisabled =
    !isLive && session.progress.length === 0 ? " disabled" : "";
  const headline = resolveProgressHeadline(
    session,
    isLive,
    runningEntries.length,
  );
  const fallbackDetail = isLive ? "Session is live" : "Work is paused";
  const detail = runningEntries[0]?.detail ?? fallbackDetail;
  const indicator =
    isLive && runningEntries.length > 0
      ? '<span class="pk-pulse"></span>'
      : `<span class="pair-dot${isLive ? " live" : ""}"></span>`;

  return `<div class="pair-pop" id="pairProgressPop" hidden><div class="pair-pop-h">Live progress</div>${popRows}</div>
<button type="button" class="pair-progress" id="pairProgressBtn" data-open="progress"${btnDisabled}>${indicator}<b>${escapeHtml(headline)}</b><small>${escapeHtml(detail)}</small></button>`;
}

function renderThemeControls(
  preset: ThemePresetId,
  effectiveMode: "light" | "dark",
): string {
  const presetInfo = THEME_PRESETS[preset];
  const presetRows = THEME_PRESET_IDS.map((id) => {
    const def = THEME_PRESETS[id];
    const hiddenAttr = id === preset ? "" : " hidden";
    return `<button type="button" class="pair-pop-row" data-theme-preset-opt="${id}"><span class="pair-sw">${renderSwatch(id, effectiveMode)}</span><span class="pair-grow"><div class="pair-t">${escapeHtml(def.label)}</div></span><span data-preset-chk${hiddenAttr}>${renderIcon("check", "chk")}</span></button>`;
  }).join("");

  return `<div class="pair-theme-row">
  <button type="button" class="pair-preset-btn" data-open="preset" aria-haspopup="true" aria-label="Theme preset">
    <span class="pair-sw" id="pairPresetSw">${renderSwatch(preset, effectiveMode)}</span>
    <span class="pair-name" id="pairPresetName">${escapeHtml(presetInfo.label)}</span>
    ${renderIcon("updown")}
  </button>
  <div class="pair-mode-seg" role="group" aria-label="Light or dark">
    <button type="button" data-theme-mode-opt="light" aria-pressed="${effectiveMode === "light"}" aria-label="Light" title="Light">${renderIcon("sun")}</button>
    <button type="button" data-theme-mode-opt="dark" aria-pressed="${effectiveMode === "dark"}" aria-label="Dark" title="Dark">${renderIcon("moon")}</button>
  </div>
</div>
<div class="pair-pop" id="pairPresetPop" hidden>${presetRows}</div>`;
}

function renderProposalCardMarkup(proposal: PairProposal): string {
  if (
    proposal.state === "here" ||
    proposal.state === "sub" ||
    proposal.state === "agent"
  ) {
    const workMarkup = renderToStaticMarkup(
      createElement(WorkCard, {
        title: proposal.title,
        subtitle: proposal.delivers,
        running: proposal.steps.some((s) => s.status === "running"),
        steps: proposal.steps,
      }),
    );
    return `<div data-proposal="${escapeHtml(proposal.id)}" data-proposal-state="${escapeHtml(proposal.state)}">${workMarkup}</div>`;
  }
  return renderToStaticMarkup(
    createElement(ProposalCard, {
      id: proposal.id,
      title: proposal.title,
      subtitle: proposal.delivers,
      steps: proposal.steps.map((s) => s.label),
      state: proposal.state,
      planItFirst: proposal.planItFirst,
      showPlanItFirst: true,
    }),
  );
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
  const card = renderToStaticMarkup(
    createElement(AgreedCard, {
      task: session.agreed.task,
      items: session.agreed.items,
    }),
  );
  return `<h1>Agreed</h1>
<p class="pair-lede">Settled choices and task scope for ${escapeHtml(session.title)}.</p>
${card}`;
}

function renderPageView(page: PairPage): string {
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
  return page.content;
}

function renderPlanHandoffStrip(roundNumber: number): string {
  return `<section class="pair-plan-strip" data-plan-handoff="1">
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

function buildOverlayScriptTag(options: {
  readonly scriptUrl: string;
  readonly session: PairSession;
  readonly liveness: LivenessState;
  readonly handoff: string;
}): string {
  const { scriptUrl, session, liveness, handoff } = options;
  const attrs = [
    `src="${escapeHtml(scriptUrl)}"`,
    `data-pair-overlay="1"`,
    `data-pair-target-id="${escapeHtml(session.id)}"`,
    `data-pair-revision="${session.round}"`,
    `data-pair-title="${escapeHtml(session.title)}"`,
    `data-pair-phase="${escapeHtml(session.phase)}"`,
    `data-pair-liveness="${escapeHtml(liveness)}"`,
    `data-pair-namespace="${escapeHtml(session.namespace)}"`,
    `data-pair-handoff="${escapeHtml(handoff)}"`,
  ];
  if (session.lease?.cli) {
    attrs.push(`data-pair-agent-name="${escapeHtml(session.lease.cli)}"`);
  }
  return `<script ${attrs.join(" ")}></script>`;
}

function renderCanvasBody(options: {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly view: ShellView;
  readonly planPrompt?: string;
}): string {
  const { session, round, view, planPrompt } = options;
  const parts: string[] = [];
  if (round.number !== session.round) {
    parts.push(
      `<div class="pair-snapshot-bar"><span>Viewing Round ${round.number} snapshot.</span><a href="/s/${encodeURIComponent(session.id)}/agreed">Go to Latest (Round ${session.round})</a></div>`,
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
    parts.push(renderPageView(view.page));
  }
  return parts.join("\n");
}

function pageDocumentTitle(session: PairSession, view: ShellView): string {
  if (view.kind === "agreed") return `Agreed · ${session.title}`;
  if (view.kind === "work") return `Work · ${session.title}`;
  return `${view.page.title} · ${session.title}`;
}

export function renderPairShellPage(options: RenderPairShellOptions): string {
  const { session, allSessions, round, view } = options;
  const palettes = resolveThemePalettes(options.theme);
  const effectiveMode: "light" | "dark" =
    palettes.mode === "dark" ? "dark" : "light";
  const liveness = sessionLiveness(session);
  const isLive = liveness === "live";
  const agentSub =
    isLive && session.lease
      ? `${session.lease.cli} connected`
      : "No live agent";
  const roundLabel = round.label ?? round.phase;
  const handoff = buildOfflineHandoffPrompt(session);

  const themeStyle = formatInlineStyleTag(buildUiThemeCss(options.theme));
  const uiBaseStyle = formatInlineStyleTag(UI_BASE_CSS);
  const shellStyle = formatInlineStyleTag(PAIR_SHELL_CSS);

  const clientScript = buildShellClientScript({
    sessionId: session.id,
    round: round.number,
    preset: palettes.preset,
    mode: palettes.mode,
    planPrompt: options.planPrompt,
  });
  const overlayScript = buildOverlayScriptTag({
    scriptUrl: options.overlayScriptUrl ?? "/assets/overlay.js",
    session,
    liveness,
    handoff,
  });

  const canvasBody = renderCanvasBody({
    session,
    round,
    view,
    planPrompt: options.planPrompt,
  });

  return `<!doctype html>
<html lang="en" ${buildHtmlThemeAttrs(options.theme)}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(pageDocumentTitle(session, view))}</title>
${themeStyle}
${uiBaseStyle}
${shellStyle}
</head>
<body class="pair-shell-body">
<div class="pair-app" id="pairApp">
  <aside class="pair-rail" aria-label="Session navigation">
    <div class="pair-rail-top">
      <button type="button" class="pair-ses-btn" data-open="session" aria-haspopup="true">
        <span class="pair-dot${isLive ? " live" : ""}"></span>
        <span class="pair-ses-name">${escapeHtml(session.title)}</span>
        ${renderIcon("updown")}
        <span class="pair-ses-sub">${escapeHtml(agentSub)}</span>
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
    <div class="pair-rail-bottom">
      ${renderProgressCardAndPopover(session, isLive)}
      ${renderThemeControls(palettes.preset, effectiveMode)}
    </div>
  </aside>
  <div class="pair-scrim" data-act="collapse"></div>
  <main class="pair-canvas">
    <button type="button" class="pair-reopen" data-act="collapse" aria-label="Show navigation rail">
      ${renderIcon("menu")}<span class="pair-dot${isLive ? " live" : ""}"></span><span class="pair-reopen-name">${escapeHtml(session.title)}</span>
    </button>
    <div class="pair-scroll"><article class="pair-doc">${canvasBody}</article></div>
  </main>
</div>
<div class="pair-toast" id="pairToast" hidden></div>
${clientScript}
${overlayScript}
</body>
</html>`;
}
