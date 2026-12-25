/** Builds the version picker entries for a page from its hub snapshots. */
import type { SnapshotSummary } from "@ryansaxe/pair-protocol/overlay-types";
import { isOriginRelativeHref } from "../state/notifications.ts";
import type { PageVersionEntry, WorkbenchPageItem } from "./workbenchModel.ts";

type VersionRow = Pick<SnapshotSummary, "revision" | "updatedAt"> & {
  readonly summary?: string;
  readonly href?: string;
};

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function buildSnapshotsUrl(targetBase: string, href: string): string {
  const pathname = href.split(/[?#]/, 1)[0] ?? "";
  const pageId = /^(?:\/s\/[^/]+(?:\/r\/\d+)?)?\/p\/([^/]+)/.exec(
    pathname,
  )?.[1];
  if (pageId) {
    return `${targetBase}/snapshots?pageId=${encodeURIComponent(safeDecode(pageId))}`;
  }
  return pathname.startsWith("/s/")
    ? `${targetBase}/snapshots?route=${encodeURIComponent(pathname)}`
    : `${targetBase}/snapshots`;
}

function buildVersionHref(
  href: string,
  revision: number,
  isLatest: boolean,
): string {
  const [pathname = "", search = ""] = (href.split("#", 1)[0] ?? "").split("?");
  const round = /^(\/s\/[^/]+)\/r\/\d+(\/.*)?$/.exec(pathname);
  if (round) {
    return `${round[1]}${isLatest ? "" : `/r/${revision}`}${round[2] ?? ""}`;
  }
  const params = new URLSearchParams(search);
  if (isLatest) params.delete("rev");
  else params.set("rev", String(revision));
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

/** Newest first, one row per revision, topped up to a newer live revision. */
function toVersionRows(
  snapshots: readonly SnapshotSummary[],
  item: WorkbenchPageItem,
  latestRev: number,
): VersionRow[] {
  const byRevision = new Map<number, VersionRow>();
  for (const { revision, updatedAt, summary, title, href } of snapshots) {
    if (byRevision.has(revision)) continue;
    const renamed =
      title.trim().toLowerCase() !== item.title.trim().toLowerCase();
    byRevision.set(revision, {
      revision,
      updatedAt,
      summary: summary?.trim() || (renamed ? title.trim() : ""),
      href,
    });
  }
  const rows = Array.from(byRevision.values()).toSorted(
    (a, b) => b.revision - a.revision,
  );
  const top = rows[0]?.revision;
  return item.isCurrent && top !== undefined && latestRev > top
    ? [{ revision: latestRev, updatedAt: item.updatedAt }, ...rows]
    : rows;
}

/** `snapshots` is null when the hub could not answer. */
export function buildPageVersions(opts: {
  readonly snapshots: readonly SnapshotSummary[] | null;
  readonly item: WorkbenchPageItem;
  readonly latestRev: number;
  readonly hasPrevious: boolean;
}): PageVersionEntry[] {
  const { snapshots, item, latestRev } = opts;
  let rows: VersionRow[] = [];
  if (snapshots) rows = toVersionRows(snapshots, item, latestRev);
  else if (item.isCurrent && opts.hasPrevious && latestRev > 1) {
    rows = Array.from({ length: latestRev }, (_, idx) => ({
      revision: latestRev - idx,
      updatedAt: idx === 0 ? item.updatedAt : "",
    }));
  }
  return rows.map(({ revision, updatedAt, summary = "", href }, idx) => ({
    revision,
    updatedAt,
    summary,
    href:
      href && isOriginRelativeHref(href)
        ? href
        : buildVersionHref(item.href, revision, idx === 0),
    isLatest: idx === 0,
  }));
}
