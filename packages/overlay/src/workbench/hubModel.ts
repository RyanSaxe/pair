import type { LivenessState } from "@ryansaxe/pair-protocol";
import type { ArtifactIndexEntry } from "@ryansaxe/pair-protocol/overlay-types";
import { useSyncExternalStore } from "react";

export type HubStatusFilter = "all" | LivenessState;

export type HubSection = "live" | "offline" | "scratch" | "archived";

/** Sections that start closed; a search or filter opens them. */
export const COLLAPSIBLE_HUB_SECTIONS: ReadonlySet<HubSection> = new Set([
  "scratch",
  "archived",
]);

export function resolveHubLiveness(item: ArtifactIndexEntry): LivenessState {
  if (item.archived || item.liveness === "archived") return "archived";
  return item.liveness === "offline" ? "offline" : "live";
}

export function resolveHubSection(item: ArtifactIndexEntry): HubSection {
  const liveness = resolveHubLiveness(item);
  if (liveness === "archived") return "archived";
  return item.scratch ? "scratch" : liveness;
}

/** Bulk archive skips hubs with unread replies, unsent drafts, or the active page. */
export function pickBulkArchivable(
  section: HubSection,
  items: readonly ArtifactIndexEntry[],
  opts: { readonly currentArtifactId: string; readonly isSearching: boolean },
): readonly ArtifactIndexEntry[] {
  if (section === "archived") return [];
  if (section === "live" && !opts.isSearching) return [];
  return items.filter(
    (item) =>
      item.artifactId !== opts.currentArtifactId &&
      item.unreadCount === 0 &&
      item.draftCount === 0,
  );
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

const HUB_SECTION_ORDER: readonly HubSection[] = [
  "live",
  "offline",
  "scratch",
  "archived",
];

function isTopLevelActiveHub(item: ArtifactIndexEntry): boolean {
  return (
    !item.parentTargetId &&
    !item.scratch &&
    resolveHubLiveness(item) !== "archived"
  );
}

function resolveOpenHubSections(
  isFiltered: boolean,
  expandedSections: readonly HubSection[],
): HubSection[] {
  return HUB_SECTION_ORDER.filter(
    (section) =>
      isFiltered ||
      !COLLAPSIBLE_HUB_SECTIONS.has(section) ||
      expandedSections.includes(section),
  );
}

function appendHubToGroup(
  groups: Record<HubSection, ArtifactIndexEntry[]>,
  item: ArtifactIndexEntry,
  promotedId: string | null,
): void {
  const section = resolveHubSection(item);
  if (item.artifactId === promotedId && section !== "archived") {
    groups[section].unshift(item);
  } else {
    groups[section].push(item);
  }
}

export function deriveHubs(opts: {
  readonly hubs: readonly ArtifactIndexEntry[];
  readonly currentArtifactId: string;
  readonly lastVisitedId: string | null;
  readonly query: string;
  readonly statusFilter: HubStatusFilter;
  readonly selectedKind: string | null;
  readonly selectedHubId: string | null;
  readonly expandedSections: readonly HubSection[];
}) {
  const needle = opts.query.trim().toLowerCase();
  const isSearching = needle !== "";
  const promotedId = isSearching ? null : opts.lastVisitedId;
  const statusCounts = { all: 0, live: 0, offline: 0, archived: 0 };
  const kinds = new Map<string, number>();
  const groups: Record<HubSection, ArtifactIndexEntry[]> = {
    live: [],
    offline: [],
    scratch: [],
    archived: [],
  };
  const visiblePool = isSearching
    ? opts.hubs
    : opts.hubs.filter((item) => !item.parentTargetId);
  for (const item of visiblePool) {
    if (!matchesHubQuery(item, needle)) continue;
    const liveness = resolveHubLiveness(item);
    const kind = formatHubKind(item);
    statusCounts.all += 1;
    statusCounts[liveness] += 1;
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    const shown =
      ["all", liveness].includes(opts.statusFilter) &&
      [null, kind].includes(opts.selectedKind);
    if (shown) appendHubToGroup(groups, item, promotedId);
  }
  const isFiltered =
    isSearching || opts.statusFilter !== "all" || opts.selectedKind !== null;
  const openSections = resolveOpenHubSections(
    isFiltered,
    opts.expandedSections,
  );
  const ordered = openSections.flatMap((section) => groups[section]);
  return {
    groups,
    openSections,
    ordered,
    statusCounts,
    kindCounts: Array.from(kinds, ([label, count]) => ({
      label,
      count,
    })).toSorted((a, b) => a.label.localeCompare(b.label)),
    isFiltered,
    isSearching,
    activeCount: opts.hubs.filter(isTopLevelActiveHub).length,
    selectedHub: pickSelectedHub(ordered, opts),
  };
}

export function createTopic<T>(initial: T) {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  const get = (): T => snapshot;
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return (): void => {
      listeners.delete(listener);
    };
  };
  return {
    get,
    hasListeners: (): boolean => listeners.size > 0,
    patch: (partial: Partial<T>): void => {
      snapshot = { ...snapshot, ...partial };
      for (const listener of listeners) listener();
    },
    useSnapshot: (): T => useSyncExternalStore(subscribe, get, get),
  };
}

interface HubResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly body: unknown;
}

export async function requestHub(
  url: string,
  method: "GET" | "POST" | "PATCH" = "GET",
  payload?: object,
): Promise<HubResponse> {
  try {
    const res = await fetch(url, {
      method,
      cache: "no-store",
      ...(payload && {
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }),
    });
    const body: unknown = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, body };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

// Hub seen/unseen state lives in `state/seenStore.ts`.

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

export function buildVersionHref(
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

export function applyArchivedIds(
  hubs: readonly ArtifactIndexEntry[],
  changedIds: ReadonlySet<string>,
  archived: boolean,
): ArtifactIndexEntry[] {
  return hubs.map((entry) => {
    if (!changedIds.has(entry.artifactId)) return entry;
    const restored =
      entry.liveness === "archived" ? "offline" : (entry.liveness ?? "offline");
    return {
      ...entry,
      archived,
      liveness: archived ? "archived" : restored,
      ...(!archived && entry.scratch ? { scratch: false } : {}),
    };
  });
}
