import type { PageRevisionHistory } from "./page-revisions.ts";
import type { PairPage, PairRound, PairSession } from "./session-types.ts";
import { countProposedWorkItems } from "./work-tabs.ts";

export interface PageVersionEntry {
  readonly version: number;
  readonly roundNumber: number;
  readonly customLabel: string;
  readonly isLatestVersion: boolean;
  readonly href: string;
  readonly updatedAt: string;
}

export interface ShellNavRenderDeps {
  readonly escapeHtml: (text: string) => string;
  readonly renderDownIcon: () => string;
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
  readonly seen: boolean;
  readonly escapeHtml: (text: string) => string;
}): string {
  const { page, active, isLatest, seen, escapeHtml } = options;
  if (page.status === "started") {
    return '<span class="pk-pulse" title="Building page"></span>';
  }
  if (
    page.status === "published" &&
    page.updated &&
    !active &&
    isLatest &&
    !seen
  ) {
    return `<span class="pair-new-tag" data-new-badge="${escapeHtml(page.id)}">new</span>`;
  }
  return "";
}

function extractRoundCustomLabel(round: PairRound): string {
  const rawLabel = round.label?.trim() ?? "";
  return rawLabel && rawLabel.toLowerCase() !== "latest" ? rawLabel : "";
}

function buildPageVersionHistory(
  session: PairSession,
): Map<string, readonly PageVersionEntry[]> {
  const sid = encodeURIComponent(session.id);
  const chronological = session.rounds.toSorted((a, b) => a.number - b.number);
  const byPage = new Map<
    string,
    Array<{
      readonly roundNumber: number;
      readonly customLabel: string;
      readonly updatedAt: string;
    }>
  >();

  for (const round of chronological) {
    const customLabel = extractRoundCustomLabel(round);
    for (const page of round.pages) {
      if (page.status !== "published") continue;
      let list = byPage.get(page.id);
      if (!list) {
        list = [];
        byPage.set(page.id, list);
      }
      list.push({
        roundNumber: round.number,
        customLabel,
        updatedAt: page.publishedAt ?? page.updatedAt,
      });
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
          updatedAt: entry.updatedAt,
        };
      })
      .toReversed();
    history.set(pageId, versions);
  }
  return history;
}

function formatCompactRelativeTime(iso: string, nowMs: number): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return "";
  const secs = Math.floor(Math.max(0, nowMs - parsed) / 1000);
  if (secs < 60) return "Just now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function renderRelativeTimeTag(
  iso: string,
  nowMs: number,
  escapeHtml: (text: string) => string,
): string {
  const rel = formatCompactRelativeTime(iso, nowMs);
  if (!rel) return "";
  const safeIso = escapeHtml(iso);
  return `<time class="pair-nav-ver-time" datetime="${safeIso}" data-rev-rel-at="${safeIso}">${escapeHtml(rel)}</time>`;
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
  const nowMs = Date.now();
  const items = versions
    .map((entry) => {
      const isCur = activePage && entry.roundNumber === activeRoundNumber;
      const latestSuffix = entry.isLatestVersion ? ", latest" : "";
      const timeHtml = renderRelativeTimeTag(
        entry.updatedAt,
        nowMs,
        escapeHtml,
      );
      const titleHtml = `<span class="pair-nav-ver-name"><b>v${entry.version}</b> · Round ${entry.roundNumber}${latestSuffix}</span>${timeHtml}`;
      const subHtml = entry.customLabel
        ? `<span class="pair-nav-ver-sub">${escapeHtml(entry.customLabel)}</span>`
        : "";
      return `<li${isCur ? ' class="is-current"' : ""}><a class="pair-nav-ver-link" href="${entry.href}"${isCur ? ' aria-current="true"' : ""}><span class="pair-nav-ver-title">${titleHtml}</span>${subHtml}</a></li>`;
    })
    .join("");
  return `<ol class="pair-nav-vers" id="${listId}" data-nav-vers="${escapeHtml(pageId)}"${expanded ? "" : " hidden"}>${items}</ol>`;
}

function formatArtifactRevisionTitle(options: {
  readonly entry: PageRevisionHistory["entries"][number];
  readonly latestRevision: number;
  readonly isMultiRound: boolean;
}): string {
  const { entry, latestRevision, isMultiRound } = options;
  if (isMultiRound && typeof entry.round === "number") {
    const latestSuffix = entry.revision === latestRevision ? ", latest" : "";
    return `<b>v${entry.revision}</b> · Round ${entry.round}${latestSuffix}`;
  }
  return `<b>Rev ${entry.revision}</b>`;
}

function resolveArtifactRevisionSubtitle(options: {
  readonly entry: PageRevisionHistory["entries"][number];
  readonly roundLabels: ReadonlyMap<number, string>;
}): string {
  const summary = options.entry.summary?.trim();
  if (summary) return summary;
  if (typeof options.entry.round === "number") {
    const roundLabel = options.roundLabels.get(options.entry.round);
    if (roundLabel) return roundLabel;
  }
  return options.entry.revision === 1 ? "Initial revision" : "";
}

function renderArtifactRevisionTimeline(options: {
  readonly listId: string;
  readonly pageId: string;
  readonly revisions: PageRevisionHistory;
  readonly isMultiRound: boolean;
  readonly roundLabels: ReadonlyMap<number, string>;
  readonly activePage: boolean;
  readonly expanded: boolean;
  readonly escapeHtml: (text: string) => string;
}): string {
  const {
    listId,
    pageId,
    revisions,
    isMultiRound,
    roundLabels,
    activePage,
    expanded,
    escapeHtml,
  } = options;
  const nowMs = Date.now();
  const items = revisions.entries
    .map((entry) => {
      const isCur = activePage && entry.revision === revisions.currentRevision;
      const timeHtml = renderRelativeTimeTag(
        entry.createdAt,
        nowMs,
        escapeHtml,
      );
      const labelHtml = formatArtifactRevisionTitle({
        entry,
        latestRevision: revisions.latestRevision,
        isMultiRound,
      });
      const titleHtml = `<span class="pair-nav-ver-name">${labelHtml}</span>${timeHtml}`;
      const summary = resolveArtifactRevisionSubtitle({ entry, roundLabels });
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
  readonly isMultiRound: boolean;
  readonly roundLabels: ReadonlyMap<number, string>;
  readonly active: boolean;
  readonly seen: boolean;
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
    isMultiRound,
    roundLabels,
    active,
    seen,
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
    seen,
    escapeHtml,
  });
  const pageLink = `<a class="${itemCls}" href="${href}" data-page-id="${escapeHtml(page.id)}"${currentAttr}><span>${escapeHtml(page.title)}</span>${indicator}</a>`;
  const listId = `pair-nav-vers-${index}`;

  if (
    artifactRevisions &&
    artifactRevisions.entries.length > 1 &&
    artifactRevisions.entries.length >= versions.length
  ) {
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
        isMultiRound,
        roundLabels,
        activePage: active,
        expanded: active,
        escapeHtml,
      }),
      deps,
    });
  }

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

  return pageLink;
}

export function renderOutlineNavList(options: {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly activeView:
    | { readonly kind: "agreed" }
    | { readonly kind: "work" }
    | { readonly kind: "page"; readonly page: PairPage };
  readonly pageRevisions?: ReadonlyMap<string, PageRevisionHistory>;
  readonly deps: ShellNavRenderDeps;
}): string {
  const { session, round, activeView, pageRevisions, deps } = options;
  const isLatest = round.number === session.round;
  const sid = encodeURIComponent(session.id);
  const isMultiRound = session.rounds.length > 1;
  const roundLabels = new Map<number, string>();
  for (const r of session.rounds) {
    const custom = extractRoundCustomLabel(r);
    if (custom) roundLabels.set(r.number, custom);
  }
  const versionHistory = buildPageVersionHistory(session);
  const seenLatest = new Set(session.seenPages[String(session.round)] ?? []);

  const agreedHref = isLatest
    ? `/s/${sid}/agreed`
    : `/s/${sid}/r/${round.number}/agreed`;
  const agreedCurrent =
    activeView.kind === "agreed" ? ' aria-current="page"' : "";
  const agreedLink = `<a class="pair-nav-item" href="${agreedHref}"${agreedCurrent}><span>Agreed</span></a>`;

  const pageLinks = round.pages
    .map((page, index) =>
      renderNavPageRow({
        sid,
        page,
        index,
        roundNumber: round.number,
        isLatest,
        isMultiRound,
        roundLabels,
        active: activeView.kind === "page" && activeView.page.id === page.id,
        seen: isLatest && seenLatest.has(page.id),
        versions: versionHistory.get(page.id) ?? [],
        artifactRevisions: pageRevisions?.get(page.id),
        deps,
      }),
    )
    .join("");

  const workCurrent = activeView.kind === "work" ? ' aria-current="page"' : "";
  const proposedCount = countProposedWorkItems(session.proposals);
  const workBadge =
    proposedCount > 0
      ? `<span class="pair-nav-count" data-work-proposed-count="${proposedCount}" title="${proposedCount} proposed">${proposedCount}</span>`
      : "";
  const workLink = `<div class="pair-nav-sep"></div><a class="pair-nav-item" href="/s/${sid}/work"${workCurrent}><span>Work</span>${workBadge}</a>`;

  return `${agreedLink}${pageLinks}${workLink}`;
}
