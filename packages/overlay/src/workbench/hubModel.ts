/** Pure Hub liveness, labels, and one-pass grouping for the Hubs tab. */
import type { LivenessState } from "@ryansaxe/pair-protocol";
import type { ArtifactIndexEntry } from "@ryansaxe/pair-protocol/overlay-types";

export type HubStatusFilter = "all" | LivenessState;

export interface HubArchiveToast {
  readonly item: ArtifactIndexEntry;
  readonly archived: boolean;
}

export function resolveHubLiveness(item: ArtifactIndexEntry): LivenessState {
  if (item.archived || item.liveness === "archived") return "archived";
  return item.liveness === "offline" ? "offline" : "live";
}

export const isHubWorking = (item: ArtifactIndexEntry): boolean =>
  resolveHubLiveness(item) === "live" && (item.activeRunCount ?? 0) > 0;

export function formatProxyHost(proxyTarget: string | undefined): string {
  if (!proxyTarget) return "";
  try {
    const { host, pathname } = new URL(proxyTarget);
    return `${host}${pathname === "/" ? "" : pathname}`;
  } catch {
    return proxyTarget;
  }
}

export const isHubCollection = (item: ArtifactIndexEntry): boolean =>
  item.targetKind === "collection" ||
  item.url.startsWith("/s/") ||
  item.pageCount !== undefined;

export function formatHubKind(item: ArtifactIndexEntry): string {
  if (item.format === "proxy") return "Proxied app";
  if (item.kindLabel) return item.kindLabel;
  if (isHubCollection(item)) return "Collection";
  return item.format === "tsx" ? "TSX" : "HTML";
}

/** The proxy host, page count, or version that tells two hubs apart. */
export function formatHubContext(item: ArtifactIndexEntry): string {
  if (item.format === "proxy") return formatProxyHost(item.proxyTarget);
  if (!isHubCollection(item)) return `v${item.revision}`;
  if (item.pageCount === undefined) return "";
  return item.pageCount === 1 ? "1 page" : `${item.pageCount} pages`;
}

export function formatHubSubtitle(item: ArtifactIndexEntry): string {
  const context = formatHubContext(item);
  if (!context) return formatHubKind(item);
  const kind = item.format === "proxy" ? "App" : formatHubKind(item);
  return `${kind} · ${context}`;
}

function matchesHubQuery(item: ArtifactIndexEntry, needle: string): boolean {
  if (!needle) return true;
  return [
    item.title,
    item.artifactId,
    item.format === "proxy" ? "App" : formatHubKind(item),
    resolveHubLiveness(item),
    isHubWorking(item) ? "working active" : "",
    item.statusText ?? "",
    formatProxyHost(item.proxyTarget),
  ].some((field) => field.toLowerCase().includes(needle));
}

function pickSelectedHub(
  ordered: readonly ArtifactIndexEntry[],
  opts: {
    readonly selectedHubId: string | null;
    readonly lastVisitedId: string | null;
    readonly currentArtifactId: string;
  },
): ArtifactIndexEntry | null {
  const active = ordered.filter((i) => resolveHubLiveness(i) !== "archived");
  return (
    ordered.find((i) => i.artifactId === opts.selectedHubId) ??
    active.find((i) => i.artifactId === opts.lastVisitedId) ??
    active.find((i) => i.artifactId !== opts.currentArtifactId) ??
    ordered[0] ??
    null
  );
}

export function deriveHubs(opts: {
  readonly hubs: readonly ArtifactIndexEntry[];
  readonly currentArtifactId: string;
  readonly lastVisitedId: string | null;
  readonly query: string;
  readonly statusFilter: HubStatusFilter;
  readonly selectedKind: string | null;
  readonly selectedHubId: string | null;
}) {
  const needle = opts.query.trim().toLowerCase();
  const promotedId = needle ? null : opts.lastVisitedId;
  const statusCounts = { all: 0, live: 0, offline: 0, archived: 0 };
  const kinds = new Map<string, number>();
  const isShown = (liveness: LivenessState, kind: string): boolean =>
    ["all", liveness].includes(opts.statusFilter) &&
    [null, kind].includes(opts.selectedKind);
  const groups: Record<LivenessState, ArtifactIndexEntry[]> = {
    live: [],
    offline: [],
    archived: [],
  };
  for (const item of opts.hubs) {
    if (!matchesHubQuery(item, needle)) continue;
    const liveness = resolveHubLiveness(item);
    const kind = formatHubKind(item);
    statusCounts.all += 1;
    statusCounts[liveness] += 1;
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    if (!isShown(liveness, kind)) continue;
    if (item.artifactId === promotedId && liveness !== "archived") {
      groups[liveness].unshift(item);
    } else groups[liveness].push(item);
  }
  const ordered = [...groups.live, ...groups.offline, ...groups.archived];
  return {
    groups,
    ordered,
    statusCounts,
    kindCounts: Array.from(kinds, ([label, count]) => ({
      label,
      count,
    })).toSorted((a, b) => a.label.localeCompare(b.label)),
    isFiltered:
      needle !== "" ||
      opts.statusFilter !== "all" ||
      opts.selectedKind !== null,
    activeCount: opts.hubs.filter((i) => resolveHubLiveness(i) !== "archived")
      .length,
    selectedHub: pickSelectedHub(ordered, opts),
  };
}
