import { deriveLiveness } from "@ryansaxe/pair-protocol";
import { escapeHtml } from "@ryansaxe/pair-protocol/format";
import type {
  OverlayConfig,
  OverlayOutlineConfig,
  SendIntentOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import { countLabel, iconSvg } from "./cards/pair-cards.ts";
import type { IconName } from "./cards/pair-cards.ts";
import type { PageRevisionHistory } from "./page-persistence.ts";
import {
  buildOfflineHandoffPrompt,
  isPageUnseen,
  resolvePairSendDisabledReason,
} from "./session-helpers.ts";
import { getPhaseSendIntents } from "./session-types.ts";
import type {
  PairPage,
  PairRound,
  PairSession,
  PairSessionSummary,
} from "./session-types.ts";
import { buildSessionRoute, roundRoute } from "./shared/routes.ts";
import { formatCompactRelativeTime } from "./shared/work-copy.ts";
import { countProposedWorkItems } from "./shell-work.ts";
import type { ShellLiveContext } from "./shell-work.ts";

export type ShellView =
  | { readonly kind: "agreed" }
  | { readonly kind: "work" }
  | { readonly kind: "page"; readonly page: PairPage };

export interface NavContext {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly view: ShellView;
  readonly pageRevisions?: ReadonlyMap<string, PageRevisionHistory>;
  readonly live?: ShellLiveContext;
}

interface TimelineEntry {
  readonly number: number;
  readonly label: string;
  readonly href: string;
  readonly at: string;
  readonly note: string;
  readonly inView: boolean;
}

interface PageTimeline {
  readonly noun: "versions" | "revisions";
  readonly current: number;
  readonly latest: number;
  readonly entries: readonly TimelineEntry[];
}

export function renderIcon(name: IconName, extraClass = ""): string {
  const cls = extraClass ? `pair-ic ${extraClass}` : "pair-ic";
  return `<span class="${cls}" aria-hidden="true">${iconSvg(name)}</span>`;
}

function customRoundLabel(round: PairRound | undefined): string {
  const label = round?.label?.trim() ?? "";
  return label.toLowerCase() === "latest" ? "" : label;
}

function versionLabel(version: number, round: number, latest: number): string {
  return `<b>v${version}</b> · Round ${round}${version === latest ? ", latest" : ""}`;
}

function isSamePublishedVersion(
  prev: PairPage | undefined,
  next: PairPage,
): boolean {
  if (!prev) return false;
  if (next.revision !== undefined) return next.revision === prev.revision;
  return prev.revision === undefined && next.content === prev.content;
}

function collectDistinctPublishedRounds(
  session: PairSession,
  pageId: string,
): Array<{ readonly round: PairRound; readonly page: PairPage }> {
  const out: Array<{ readonly round: PairRound; readonly page: PairPage }> = [];
  for (const r of session.rounds.toSorted((a, b) => a.number - b.number)) {
    const match = r.pages.find((p) => p.id === pageId);
    if (match?.status !== "published") continue;
    if (!isSamePublishedVersion(out.at(-1)?.page, match)) {
      out.push({ round: r, page: match });
    }
  }
  return out;
}

/** One version per distinct published revision across rounds (fallback when no backing artifact history is loaded). */
function buildRoundTimeline(
  { session, round }: NavContext,
  page: PairPage,
): PageTimeline {
  const published = collectDistinctPublishedRounds(session, page.id);
  const latest = published.length;
  const entries = published.map((item, index) => ({
    number: index + 1,
    label: versionLabel(index + 1, item.round.number, latest),
    href: roundRoute(session, item.round.number, page.id),
    at: item.page.publishedAt ?? item.page.updatedAt,
    note: customRoundLabel(item.round),
    inView:
      item.round.number === round.number ||
      (page.revision !== undefined && item.page.revision === page.revision),
  }));
  return {
    noun: "versions",
    current: entries.find((entry) => entry.inView)?.number ?? latest,
    latest,
    entries: entries.toReversed(),
  };
}

/** One entry per stored revision, which counts edits within a round too. */
function buildRevisionTimeline(
  { session }: NavContext,
  { currentRevision, latestRevision, entries }: PageRevisionHistory,
): PageTimeline {
  const isMultiRound = session.rounds.length > 1;
  return {
    noun: "revisions",
    current: currentRevision,
    latest: latestRevision,
    entries: entries.map(({ revision, round, summary, createdAt, href }) => {
      const inRound = session.rounds.find((r) => r.number === round);
      return {
        number: revision,
        label:
          isMultiRound && round !== undefined
            ? versionLabel(revision, round, latestRevision)
            : `<b>Rev ${revision}</b>`,
        href,
        at: createdAt,
        note:
          summary?.trim() ||
          customRoundLabel(inRound) ||
          (revision === 1 ? "Initial revision" : ""),
        inView: revision === currentRevision,
      };
    }),
  };
}

function resolveTimeline(
  context: NavContext,
  page: PairPage,
): PageTimeline | null {
  const history = context.pageRevisions?.get(page.id);
  if (history && history.entries.length > 1) {
    return buildRevisionTimeline(context, history);
  }
  if (context.pageRevisions && page.revision !== undefined) return null;
  const byRound = buildRoundTimeline(context, page);
  return byRound.entries.length > 1 ? byRound : null;
}

function renderTimelineEntry(entry: TimelineEntry, active: boolean): string {
  const isCurrent = active && entry.inView;
  const at = escapeHtml(entry.at);
  const note = entry.note
    ? `<span class="pair-nav-ver-sub">${escapeHtml(entry.note)}</span>`
    : "";
  return `<li${isCurrent ? ' class="is-current"' : ""} data-key="v${entry.number}"><a class="pair-nav-ver-link" href="${entry.href}"${isCurrent ? ' aria-current="true"' : ""}><span class="pair-nav-ver-title"><span class="pair-nav-ver-name">${entry.label}</span><time class="pair-nav-ver-time" datetime="${at}" data-rev-rel-at="${at}">${formatCompactRelativeTime(entry.at)}</time></span>${note}</a></li>`;
}

function renderTimeline(options: {
  readonly page: PairPage;
  readonly index: number;
  readonly active: boolean;
  readonly timeline: PageTimeline;
}): { readonly button: string; readonly list: string } {
  const { page, index, active, timeline } = options;
  const { current, latest, noun, entries } = timeline;
  const id = escapeHtml(page.id);
  const listId = `pair-nav-vers-${index}`;
  const label = escapeHtml(`${page.title} history, ${entries.length} ${noun}`);
  const items = entries.map((entry) => renderTimelineEntry(entry, active));
  return {
    button: `<button type="button" class="pair-nav-ver${current === latest ? "" : " is-past"}" data-nav-ver="${id}" aria-expanded="${active}" aria-controls="${listId}" aria-label="${label}"><span>v${current}</span>${renderIcon("down")}</button>`,
    list: `<ol class="pair-nav-vers" id="${listId}" data-nav-vers="${id}"${active ? "" : " hidden"}>${items.join("")}</ol>`,
  };
}

function latestPageRevision(
  { pageRevisions }: NavContext,
  page: PairPage,
): number {
  return pageRevisions?.get(page.id)?.latestRevision ?? page.revision ?? 1;
}

function isUnseen(context: NavContext, page: PairPage): boolean {
  const { session, round, view } = context;
  if (view.kind === "page" && view.page.id === page.id) return false;
  return isPageUnseen({
    session,
    round,
    page,
    latestRevision: latestPageRevision(context, page),
  });
}

export function countUnseenPages(context: NavContext): number {
  return context.round.pages.filter((page) => isUnseen(context, page)).length;
}

function resolveEffectiveNavStatus(
  context: NavContext,
  page: PairPage,
): PairPage["status"] {
  if (
    page.status === "pending" &&
    context.live?.liveRuns?.[page.id]?.state === "running"
  ) {
    return "started";
  }
  return page.status;
}

function renderNavIndicator(
  context: NavContext,
  page: PairPage,
  effectiveStatus: PairPage["status"],
): string {
  if (effectiveStatus === "started") {
    return `<span class="pk-pulse" title="Building page"></span>`;
  }
  if (isUnseen(context, page)) {
    return `<span class="pair-new-tag" data-new-badge="${escapeHtml(page.id)}" title="New" aria-label="New"></span>`;
  }
  return "";
}

function renderPageRow(
  context: NavContext,
  page: PairPage,
  index: number,
): string {
  const { session, round, view } = context;
  const active = view.kind === "page" && view.page.id === page.id;
  const timeline = resolveTimeline(context, page);
  const history = timeline
    ? renderTimeline({ page, index, active, timeline })
    : { button: "", list: "" };
  const id = escapeHtml(page.id);
  const rev =
    page.status === "published"
      ? ` data-page-rev="${latestPageRevision(context, page)}"`
      : "";
  const effectiveStatus = resolveEffectiveNavStatus(context, page);
  const indicator = renderNavIndicator(context, page, effectiveStatus);
  const pendingCls = effectiveStatus === "pending" ? " is-pending" : "";
  const currentAttr = active ? ' aria-current="page"' : "";
  return `<div class="pair-nav-group" data-key="page:${id}" data-status="${effectiveStatus}"><div class="pair-nav-row${active ? " is-current" : ""}"><a class="pair-nav-item${pendingCls}" href="${roundRoute(session, round.number, page.id)}" data-page-id="${id}"${rev}${currentAttr}><span>${escapeHtml(page.title)}</span>${indicator}</a>${history.button}</div>${history.list}</div>`;
}

export function renderNavList(context: NavContext): string {
  const { session, round, view } = context;
  const current = (kind: ShellView["kind"]): string =>
    view.kind === kind ? ' aria-current="page"' : "";
  const pages = round.pages.map((page, index) =>
    renderPageRow(context, page, index),
  );
  const proposed = countProposedWorkItems(session.proposals);
  const badge =
    proposed > 0
      ? `<span class="pair-nav-count" data-work-proposed-count="${proposed}" title="${proposed} proposed">${proposed}</span>`
      : "";
  return `<span class="pair-nav-indicator" data-key="pair-nav-indicator" aria-hidden="true"></span><a class="pair-nav-item" href="${roundRoute(session, round.number)}" data-key="agreed"${current("agreed")}><span>Agreed</span></a>${pages.join("")}<div class="pair-nav-sep"></div><a class="pair-nav-item" href="${buildSessionRoute(session.id, { view: "work" })}" data-key="work"${current("work")}><span>Work</span>${badge}</a>`;
}

interface StripLink {
  readonly title: string;
  readonly href: string;
}

function renderStripLink(
  direction: "prev" | "next",
  target: StripLink | undefined,
): string {
  if (!target) return '<span class="pg-foot-spacer"></span>';
  const isPrev = direction === "prev";
  const title = `<span>${escapeHtml(target.title)}</span>`;
  const label = escapeHtml(
    isPrev ? `Previous: ${target.title} ([)` : `Next: ${target.title} (])`,
  );
  const inner = isPrev
    ? `${iconSvg("left")}${title}`
    : `${title}${iconSvg("right")}`;
  return `<a class="pg-foot-link ${direction}" href="${target.href}" data-pg-nav="${direction}" title="${label}" aria-label="${label}">${inner}</a>`;
}

/** Wraps a view between the previous and next links above and below it. */
export function wrapInPageStrips(context: NavContext, body: string): string {
  const { session, round, view } = context;
  const entries: StripLink[] = [
    { title: "Agreed", href: roundRoute(session, round.number) },
    ...round.pages.map((page) => ({
      title: page.title,
      href: roundRoute(session, round.number, page.id),
    })),
  ];
  if (round.number === session.round) {
    entries.push({
      title: "Work",
      href: buildSessionRoute(session.id, { view: "work" }),
    });
  }
  let index = 0;
  if (view.kind === "work") index = entries.length - 1;
  else if (view.kind === "page") {
    index = 1 + round.pages.findIndex((page) => page.id === view.page.id);
  }
  if (entries.length <= 1) return body;
  const strip = (cls: string): string =>
    `<nav class="${cls}" data-pair-ignore="1" aria-label="Page navigation">${renderStripLink("prev", entries[index - 1])}${renderStripLink("next", entries[index + 1])}</nav>`;
  return `${strip("pg-strip")}${body}${strip("pg-strip end")}`;
}

const SESSION_GROUPS = [
  ["live", "Live"],
  ["offline", "Offline"],
  ["archived", "Archived"],
] as const;

export function renderSessionPopover(
  sessions: readonly PairSessionSummary[],
  currentId: string,
): string {
  return SESSION_GROUPS.map(([liveness, label]) => {
    const isLive = liveness === "live";
    const rows = sessions
      .filter((session) => deriveLiveness(session) === liveness)
      .map(({ id, title, round }) => {
        const dot = isLive ? "" : '<span class="pair-dot"></span>';
        const sub = isLive ? "" : `<div class="pair-s">Round ${round}</div>`;
        const check = id === currentId ? renderIcon("check", "chk") : "";
        return `<a class="pair-pop-row" href="/s/${encodeURIComponent(id)}">${dot}<span class="pair-grow"><div class="pair-t">${escapeHtml(title)}</div>${sub}</span>${check}</a>`;
      });
    return rows.length > 0
      ? `<div class="pair-pop-h">${label}</div>${rows.join("")}`
      : "";
  }).join("");
}

export function formatRoundMeta(
  session: PairSession,
  round: PairRound,
): string {
  const fallback = round.number === session.round ? "Latest" : "";
  return round.label?.trim() || fallback;
}

export function renderRoundPopover(
  session: PairSession,
  activeRound: number,
): string {
  const latestHidden = activeRound === session.round ? " hidden" : "";
  const rows = session.rounds
    .toSorted((a, b) => b.number - a.number)
    .map((round) => {
      const firstPage =
        round.number === session.round ? undefined : round.pages[0];
      const meta =
        formatRoundMeta(session, round) ||
        countLabel(round.pages.length, "page");
      const check =
        round.number === activeRound ? renderIcon("check", "chk") : "";
      return `<a class="pair-pop-row" data-round="${round.number}" data-key="r${round.number}" href="${roundRoute(session, round.number, firstPage?.id)}"><span class="pair-grow"><div class="pair-t">Round ${round.number}</div></span><span class="pair-s">${escapeHtml(meta)}</span>${check}</a>`;
    });
  const exportHref = `/api/pair/sessions/${encodeURIComponent(session.id)}/export?round=${activeRound}`;
  return `<a class="pair-pop-row pair-pop-latest" id="pairGoLatest" data-key="latest" href="${buildSessionRoute(session.id, { view: "agreed" })}"${latestHidden}><span class="pair-grow"><div class="pair-t">Go to Latest (Round ${session.round})</div></span></a><div class="pair-pop-sep"${latestHidden}></div>${rows.join("")}<div class="pair-pop-sep"></div><a class="pair-pop-row pair-pop-export" id="pairExportRound" data-key="export" href="${exportHref}" download="${escapeHtml(`${session.id}-round-${activeRound}.html`)}"><span class="pair-grow"><div class="pair-t">Export round</div></span>${renderIcon("download")}</a>`;
}

export function renderRail(
  context: NavContext,
  allSessions: readonly PairSessionSummary[],
): string {
  const { session, round } = context;
  const isSnapshot = round.number !== session.round;
  const isLive = deriveLiveness(session) === "live";
  const meta = formatRoundMeta(session, round);
  return `<aside class="pair-rail" data-pair-ignore="1" aria-label="Session navigation">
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
          <span class="pair-round-text"><span id="pairRoundNum">Round ${round.number}</span><small class="pair-round-meta" id="pairRoundMeta"${meta ? "" : " hidden"}>${escapeHtml(meta)}</small></span>
          <span class="pair-snapshot-badge" id="pairSnapshotBadge"${isSnapshot ? "" : " hidden"}>Snapshot</span>
          ${renderIcon("down")}
        </button>
        <div class="pair-pop" id="pairRoundPop" hidden>${renderRoundPopover(session, round.number)}</div>
      </div>
      <div class="pair-rail-label">Pages</div>
      <nav class="pair-nav" id="pairNav" aria-label="Pages">${renderNavList(context)}</nav>
    </aside>`;
}

export interface OverlayContext extends NavContext {
  readonly outline?: OverlayOutlineConfig;
  readonly overlayPrefs?: OverlayConfig["overlayPrefs"];
  readonly overlayThemeCss?: string;
}

const SIDEBAR_DOCK_ACTION = {
  id: "pair-sidebar",
  label: "Toggle sidebar",
  icon: "sidebar",
  position: "start",
  eventName: "pair:toggle-sidebar",
  shortcut: "\\",
  priority: 90,
} as const;

const LAYOUT_SETTINGS = {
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
} as const;

export function buildSendIntents(session: PairSession): SendIntentOption[] {
  return [...getPhaseSendIntents(session.phase)];
}

/** An earlier round, or an earlier revision of a page, is read only. */
export function isReadOnlyView({
  session,
  round,
  outline,
}: OverlayContext): boolean {
  return (
    round.number !== session.round ||
    Boolean(outline && outline.currentRevision < outline.latestRevision)
  );
}

export function buildOverlayConfig(context: OverlayContext): OverlayConfig {
  const { session, round, view, outline, overlayPrefs } = context;
  const sendDisabledReason = resolvePairSendDisabledReason(session);
  const badge = countUnseenPages(context);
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
    readOnlyNotes: isReadOnlyView(context),
    scopeCommentsByRevision: view.kind === "agreed",
    suppressStatusPill: false,
    ignoreSelectors: ["[data-pair-ignore]"],
    dockActions: [{ ...SIDEBAR_DOCK_ACTION, ...(badge > 0 ? { badge } : {}) }],
    settingsSections: [
      { ...LAYOUT_SETTINGS, fields: [...LAYOUT_SETTINGS.fields] },
    ],
    sendIntents: buildSendIntents(session),
    liveness: deriveLiveness(session),
    handoffPrompt: buildOfflineHandoffPrompt(session),
    namespace: session.namespace,
    scopeLabel: "session",
    ...(sendDisabledReason ? { sendDisabledReason } : {}),
    ...(outline ? { outline } : {}),
    ...(overlayPrefs ? { overlayPrefs } : {}),
    ...(context.overlayThemeCss ? { themeCss: context.overlayThemeCss } : {}),
  };
}

const STATUS_HEIGHTS: Readonly<Record<string, number>> = {
  hidden: 0,
  active: 0,
  tucked: 22,
};

const COMPACT_DOCK_HEIGHT_PX = 49;

/** Reserves the compact dock and status bar space before the overlay loads. */
export function buildClearanceStyle(
  overlayPrefs: OverlayConfig["overlayPrefs"],
): string {
  const compact = overlayPrefs?.compact;
  const dockOnTop = compact?.dockSlot === "tc";
  const status = STATUS_HEIGHTS[compact?.statusVisibility ?? ""] ?? 44;
  return dockOnTop
    ? `--pair-ssr-dock-top:${COMPACT_DOCK_HEIGHT_PX}px;--pair-ssr-dock-bottom:0px;--pair-ssr-status-top:0px;--pair-ssr-status-bottom:${status}px;`
    : `--pair-ssr-dock-top:0px;--pair-ssr-dock-bottom:${COMPACT_DOCK_HEIGHT_PX}px;--pair-ssr-status-top:${status}px;--pair-ssr-status-bottom:0px;`;
}
