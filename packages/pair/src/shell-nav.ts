import { escapeHtml } from "@ryansaxe/pair-protocol/format";
import { iconSvg } from "./cards/markup.ts";
import type { IconName } from "./cards/markup.ts";
import type { PageRevisionHistory } from "./page-revisions.ts";
import type { PairPage, PairRound, PairSession } from "./session-types.ts";
import { buildSessionRoute, roundRoute } from "./shared/routes.ts";
import { formatCompactRelativeTime } from "./shared/time-format.ts";
import { countProposedWorkItems } from "./work-tabs.ts";

export type ShellView =
  | { readonly kind: "agreed" }
  | { readonly kind: "work" }
  | { readonly kind: "page"; readonly page: PairPage };

export interface NavContext {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly view: ShellView;
  readonly pageRevisions?: ReadonlyMap<string, PageRevisionHistory>;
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

/** One version per round that published the page. */
function buildRoundTimeline(
  { session, round }: NavContext,
  page: PairPage,
): PageTimeline {
  const published = session.rounds
    .toSorted((a, b) => a.number - b.number)
    .flatMap((r) => {
      const match = r.pages.find((p) => p.id === page.id);
      return match?.status === "published" ? [{ round: r, page: match }] : [];
    });
  const latest = published.length;
  const entries = published.map((item, index) => ({
    number: index + 1,
    label: versionLabel(index + 1, item.round.number, latest),
    href: roundRoute(session, item.round.number, page.id),
    at: item.page.publishedAt ?? item.page.updatedAt,
    note: customRoundLabel(item.round),
    inView: item.round.number === round.number,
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
  const byRound = buildRoundTimeline(context, page);
  const timeline =
    history &&
    history.entries.length > 1 &&
    history.entries.length >= byRound.entries.length
      ? buildRevisionTimeline(context, history)
      : byRound;
  return timeline.entries.length > 1 ? timeline : null;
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
  if (
    page.status !== "published" ||
    !page.updated ||
    round.number !== session.round ||
    (view.kind === "page" && view.page.id === page.id)
  ) {
    return false;
  }
  const seen = session.seenPages[String(session.round)]?.[page.id] ?? 0;
  return seen < latestPageRevision(context, page);
}

export function countUnseenPages(context: NavContext): number {
  return context.round.pages.filter((page) => isUnseen(context, page)).length;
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
  let indicator = "";
  if (page.status === "started") {
    indicator = `<span class="pk-pulse" title="Building page"></span>`;
  } else if (isUnseen(context, page)) {
    indicator = `<span class="pair-new-tag" data-new-badge="${id}">new</span>`;
  }
  return `<div class="pair-nav-group" data-key="page:${id}" data-status="${page.status}"><div class="pair-nav-row${active ? " is-current" : ""}"><a class="pair-nav-item${page.status === "pending" ? " is-pending" : ""}" href="${roundRoute(session, round.number, page.id)}" data-page-id="${id}"${rev}${active ? ' aria-current="page"' : ""}><span>${escapeHtml(page.title)}</span>${indicator}</a>${history.button}</div>${history.list}</div>`;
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
  return `<a class="pair-nav-item" href="${roundRoute(session, round.number)}" data-key="agreed"${current("agreed")}><span>Agreed</span></a>${pages.join("")}<div class="pair-nav-sep"></div><a class="pair-nav-item" href="${buildSessionRoute(session.id, { view: "work" })}" data-key="work"${current("work")}><span>Work</span>${badge}</a>`;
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
