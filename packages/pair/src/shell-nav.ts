import type { PageRevisionHistory } from "./page-revisions.ts";
import type { PairPage, PairRound, PairSession } from "./session-types.ts";
import { countProposedWorkItems } from "./work-tabs.ts";

export interface PageVersionEntry {
  readonly version: number;
  readonly roundNumber: number;
  readonly customLabel: string;
  readonly isLatestVersion: boolean;
  readonly href: string;
}

export interface ShellNavRenderDeps {
  readonly escapeHtml: (text: string) => string;
  readonly renderDownIcon: () => string;
  readonly hasActiveWork: (
    session: PairSession,
    round: PairRound,
    isLive: boolean,
  ) => boolean;
}

export function formatRoundMeta(
  session: PairSession,
  round: PairRound,
): string {
  const label = round.label?.trim();
  if (label) return label;
  if (round.number === session.round) return "Latest";
  return "";
}

export function formatRoundPopoverMeta(
  session: PairSession,
  round: PairRound,
): string {
  const label = formatRoundMeta(session, round);
  if (label) return label;
  const count = round.pages.length;
  return `${count} ${count === 1 ? "page" : "pages"}`;
}

function renderNavPageIndicator(options: {
  readonly page: PairPage;
  readonly active: boolean;
  readonly isLatest: boolean;
  readonly escapeHtml: (text: string) => string;
}): string {
  const { page, active, isLatest, escapeHtml } = options;
  if (page.status === "started") {
    return '<span class="pk-pulse" title="Building page"></span>';
  }
  if (page.status === "published" && page.updated && !active && isLatest) {
    return `<span class="pair-new-tag" data-new-badge="${escapeHtml(page.id)}">new</span>`;
  }
  return "";
}

function buildPageVersionHistory(
  session: PairSession,
): Map<string, readonly PageVersionEntry[]> {
  const sid = encodeURIComponent(session.id);
  const chronological = session.rounds.toSorted((a, b) => a.number - b.number);
  const byPage = new Map<
    string,
    Array<{ readonly roundNumber: number; readonly customLabel: string }>
  >();

  for (const round of chronological) {
    const rawLabel = round.label?.trim() ?? "";
    const customLabel =
      rawLabel && rawLabel.toLowerCase() !== "latest" ? rawLabel : "";
    for (const page of round.pages) {
      if (page.status !== "published") continue;
      let list = byPage.get(page.id);
      if (!list) {
        list = [];
        byPage.set(page.id, list);
      }
      list.push({ roundNumber: round.number, customLabel });
    }
  }

  const history = new Map<string, readonly PageVersionEntry[]>();
  for (const [pageId, entries] of byPage) {
    const pid = encodeURIComponent(pageId);
    const total = entries.length;
    const versions: PageVersionEntry[] = entries
      .map((entry, idx) => {
        const version = idx + 1;
        const href =
          entry.roundNumber === session.round
            ? `/s/${sid}/p/${pid}`
            : `/s/${sid}/r/${entry.roundNumber}/p/${pid}`;
        return {
          version,
          roundNumber: entry.roundNumber,
          customLabel: entry.customLabel,
          isLatestVersion: version === total,
          href,
        };
      })
      .toReversed();
    history.set(pageId, versions);
  }
  return history;
}

function renderPageVersionTimeline(options: {
  readonly listId: string;
  readonly pageId: string;
  readonly versions: readonly PageVersionEntry[];
  readonly activeRoundNumber: number;
  readonly activePage: boolean;
  readonly expanded: boolean;
  readonly escapeHtml: (text: string) => string;
}): string {
  const {
    listId,
    pageId,
    versions,
    activeRoundNumber,
    activePage,
    expanded,
    escapeHtml,
  } = options;
  const items = versions
    .map((entry) => {
      const isCur = activePage && entry.roundNumber === activeRoundNumber;
      const latestSuffix = entry.isLatestVersion ? ", latest" : "";
      const titleHtml = `<b>v${entry.version}</b> · Round ${entry.roundNumber}${latestSuffix}`;
      const subHtml = entry.customLabel
        ? `<span class="pair-nav-ver-sub">${escapeHtml(entry.customLabel)}</span>`
        : "";
      return `<li${isCur ? ' class="is-current"' : ""}><a class="pair-nav-ver-link" href="${entry.href}"${isCur ? ' aria-current="true"' : ""}><span class="pair-nav-ver-title">${titleHtml}</span>${subHtml}</a></li>`;
    })
    .join("");
  return `<ol class="pair-nav-vers" id="${listId}" data-nav-vers="${escapeHtml(pageId)}"${expanded ? "" : " hidden"}>${items}</ol>`;
}

function formatRevisionSuffix(isCur: boolean, isLatest: boolean): string {
  if (isCur) return " · Current";
  if (isLatest) return " · Latest";
  return "";
}

function renderArtifactRevisionTimeline(options: {
  readonly listId: string;
  readonly pageId: string;
  readonly revisions: PageRevisionHistory;
  readonly activePage: boolean;
  readonly expanded: boolean;
  readonly escapeHtml: (text: string) => string;
}): string {
  const { listId, pageId, revisions, activePage, expanded, escapeHtml } =
    options;
  const items = revisions.entries
    .map((entry) => {
      const isCur = activePage && entry.revision === revisions.currentRevision;
      const isLatest = entry.revision === revisions.latestRevision;
      const suffix = formatRevisionSuffix(isCur, isLatest);
      const titleHtml = `<b>Rev ${entry.revision}</b>${suffix}`;
      const summary =
        entry.summary?.trim() ||
        (entry.revision === 1 ? "Initial revision" : "");
      const subHtml = summary
        ? `<span class="pair-nav-ver-sub">${escapeHtml(summary)}</span>`
        : "";
      return `<li${isCur ? ' class="is-current"' : ""}><a class="pair-nav-ver-link" href="${entry.href}"${isCur ? ' aria-current="true"' : ""}><span class="pair-nav-ver-title">${titleHtml}</span>${subHtml}</a></li>`;
    })
    .join("");
  return `<ol class="pair-nav-vers" id="${listId}" data-nav-vers="${escapeHtml(pageId)}"${expanded ? "" : " hidden"}>${items}</ol>`;
}

function renderExpandableNavGroup(options: {
  readonly page: PairPage;
  readonly pageLink: string;
  readonly listId: string;
  readonly curVer: number;
  readonly isPastVer: boolean;
  readonly active: boolean;
  readonly ariaLabel: string;
  readonly timeline: string;
  readonly deps: ShellNavRenderDeps;
}): string {
  const {
    page,
    pageLink,
    listId,
    curVer,
    isPastVer,
    active,
    ariaLabel,
    timeline,
    deps,
  } = options;
  const verBtnCls = isPastVer ? "pair-nav-ver is-past" : "pair-nav-ver";
  const rowCls = active ? "pair-nav-row is-current" : "pair-nav-row";
  const verBtn = `<button type="button" class="${verBtnCls}" data-nav-ver="${deps.escapeHtml(page.id)}" aria-expanded="${active ? "true" : "false"}" aria-controls="${listId}" aria-label="${deps.escapeHtml(ariaLabel)}"><span>v${curVer}</span>${deps.renderDownIcon()}</button>`;
  return `<div class="pair-nav-group"><div class="${rowCls}">${pageLink}${verBtn}</div>${timeline}</div>`;
}

function renderNavPageRow(options: {
  readonly sid: string;
  readonly page: PairPage;
  readonly index: number;
  readonly roundNumber: number;
  readonly isLatest: boolean;
  readonly active: boolean;
  readonly versions: readonly PageVersionEntry[];
  readonly artifactRevisions?: PageRevisionHistory;
  readonly deps: ShellNavRenderDeps;
}): string {
  const {
    sid,
    page,
    index,
    roundNumber,
    isLatest,
    active,
    versions,
    artifactRevisions,
    deps,
  } = options;
  const { escapeHtml } = deps;
  const href = isLatest
    ? `/s/${sid}/p/${encodeURIComponent(page.id)}`
    : `/s/${sid}/r/${roundNumber}/p/${encodeURIComponent(page.id)}`;
  const currentAttr = active ? ' aria-current="page"' : "";
  const itemCls =
    page.status === "pending" ? "pair-nav-item is-pending" : "pair-nav-item";
  const indicator = renderNavPageIndicator({
    page,
    active,
    isLatest,
    escapeHtml,
  });
  const pageLink = `<a class="${itemCls}" href="${href}" data-page-id="${escapeHtml(page.id)}"${currentAttr}><span>${escapeHtml(page.title)}</span>${indicator}</a>`;
  const listId = `pair-nav-vers-${index}`;

  const latestEntry = versions[0];
  if (versions.length > 1 && latestEntry) {
    const currentEntry = versions.find(
      (entry) => entry.roundNumber === roundNumber,
    );
    const curVer = currentEntry ? currentEntry.version : latestEntry.version;
    return renderExpandableNavGroup({
      page,
      pageLink,
      listId,
      curVer,
      isPastVer: curVer !== latestEntry.version,
      active,
      ariaLabel: `${page.title} history, ${versions.length} versions`,
      timeline: renderPageVersionTimeline({
        listId,
        pageId: page.id,
        versions,
        activeRoundNumber: roundNumber,
        activePage: active,
        expanded: active,
        escapeHtml,
      }),
      deps,
    });
  }

  if (artifactRevisions && artifactRevisions.entries.length > 1) {
    const curVer = artifactRevisions.currentRevision;
    return renderExpandableNavGroup({
      page,
      pageLink,
      listId,
      curVer,
      isPastVer: curVer < artifactRevisions.latestRevision,
      active,
      ariaLabel: `${page.title} history, ${artifactRevisions.entries.length} revisions`,
      timeline: renderArtifactRevisionTimeline({
        listId,
        pageId: page.id,
        revisions: artifactRevisions,
        activePage: active,
        expanded: active,
        escapeHtml,
      }),
      deps,
    });
  }

  return pageLink;
}

export function renderOutlineNavList(options: {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly activeView:
    | { readonly kind: "agreed" }
    | { readonly kind: "work" }
    | { readonly kind: "page"; readonly page: PairPage };
  readonly isLive: boolean;
  readonly pageRevisions?: ReadonlyMap<string, PageRevisionHistory>;
  readonly deps: ShellNavRenderDeps;
}): string {
  const { session, round, activeView, isLive, pageRevisions, deps } = options;
  const isLatest = round.number === session.round;
  const sid = encodeURIComponent(session.id);
  const versionHistory = buildPageVersionHistory(session);

  const agreedCurrent =
    activeView.kind === "agreed" ? ' aria-current="page"' : "";
  const agreedLink = `<a class="pair-nav-item" href="/s/${sid}/agreed"${agreedCurrent}><span>Agreed</span></a>`;

  const pageLinks = round.pages
    .map((page, index) =>
      renderNavPageRow({
        sid,
        page,
        index,
        roundNumber: round.number,
        isLatest,
        active: activeView.kind === "page" && activeView.page.id === page.id,
        versions: versionHistory.get(page.id) ?? [],
        artifactRevisions: pageRevisions?.get(page.id),
        deps,
      }),
    )
    .join("");

  const workCurrent = activeView.kind === "work" ? ' aria-current="page"' : "";
  const workPulse = deps.hasActiveWork(session, round, isLive)
    ? '<span class="pk-pulse" title="Work is running"></span>'
    : "";
  const proposedCount = countProposedWorkItems(session.proposals);
  const workBadge =
    proposedCount > 0
      ? `<span class="pair-nav-count" data-work-proposed-count="${proposedCount}" title="${proposedCount} proposed">${proposedCount}</span>`
      : "";
  const workLink = `<div class="pair-nav-sep"></div><a class="pair-nav-item" href="/s/${sid}/work"${workCurrent}><span>Work</span>${workPulse}${workBadge}</a>`;

  return `${agreedLink}${pageLinks}${workLink}`;
}
