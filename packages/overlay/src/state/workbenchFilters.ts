/**
 * Pure generic filtering helpers for the Split Command Workbench: local-scope
 * filtering, revision filtering, dynamic kind counting, and Scope dropdown <->
 * `in:<ns>` query string synchronization.
 */
import type {
  WorkbenchItem,
  WorkbenchPageItem,
} from "../hooks/workbenchTypes.ts";

export interface WorkbenchFilterState {
  readonly localOnly: boolean;
  readonly selectedKinds: readonly string[];
  readonly revisionFilter: number | null;
  readonly revisionLabel?: string;
}

export interface RevisionFilterOptions {
  readonly artifactId?: string;
  readonly revisionLabel?: string;
}

export interface KindCountOption {
  readonly label: string;
  readonly plural: string;
  readonly count: number;
}

const PLURAL_LABELS: Readonly<Record<string, string>> = {
  Ask: "Questions",
};

const KIND_ORDER = ["Thread", "Ask", "Note", "Page"];

export function pluralizeKind(label: string): string {
  return PLURAL_LABELS[label] ?? `${label}s`;
}

export function isAttachedUrlPage(item: WorkbenchPageItem): boolean {
  if (item.hubHit?.document.tags.includes("url")) return true;
  return /^url\s+rev\s+\d+\b/i.test(item.subtitle?.trim() ?? "");
}

export function isStandaloneArtifactPage(item: WorkbenchPageItem): boolean {
  if (isAttachedUrlPage(item)) return true;
  if (item.docId.startsWith("artifact:")) return true;
  if (item.hubHit?.document.providerId === "artifact") return true;
  return /^(?:html|tsx|markdown|md)\s+rev\s+\d+\b/i.test(
    item.subtitle?.trim() ?? "",
  );
}

export function isItemInLocalScope(
  item: WorkbenchItem,
  artifactId: string,
): boolean {
  if (item.kind === "note") return true;
  if (item.kind === "thread") {
    return item.isLocal || item.targetId === artifactId;
  }
  if (item.kind === "page") {
    return item.targetId === artifactId;
  }
  return item.notification.targetId === artifactId;
}

function isPageExcludedFromRevision(
  item: WorkbenchPageItem,
  isRoundFilter: boolean,
  artifactId?: string,
): boolean {
  if (isAttachedUrlPage(item)) return true;
  if (isRoundFilter) {
    return isStandaloneArtifactPage(item) || item.href.startsWith("/a/");
  }
  return (
    isStandaloneArtifactPage(item) &&
    artifactId !== undefined &&
    item.targetId !== artifactId
  );
}

function isExcludedFromRevisionFilter(
  item: WorkbenchItem,
  options?: RevisionFilterOptions,
): boolean {
  const isRoundFilter =
    options?.revisionLabel?.trim().toLowerCase() === "round";
  if (item.kind === "page") {
    return isPageExcludedFromRevision(item, isRoundFilter, options?.artifactId);
  }
  if (item.kind === "thread") {
    return (
      isRoundFilter &&
      !item.isLocal &&
      Boolean(item.sourceHref?.startsWith("/a/"))
    );
  }
  return false;
}

function itemRevision(
  item: WorkbenchItem,
  options?: RevisionFilterOptions,
): number | null {
  if (isExcludedFromRevisionFilter(item, options)) return null;
  if (item.kind === "page" || item.kind === "thread") {
    return item.revision;
  }
  return null;
}

export function collectAvailableRevisions(
  items: readonly WorkbenchItem[],
  options?: RevisionFilterOptions,
): number[] {
  const revs = new Set<number>();
  for (const item of items) {
    const rev = itemRevision(item, options);
    if (rev !== null) revs.add(rev);
  }
  return Array.from(revs).toSorted((a, b) => b - a);
}

export function filterItemsByScopeAndRevision(
  items: readonly WorkbenchItem[],
  filter: Pick<
    WorkbenchFilterState,
    "localOnly" | "revisionFilter" | "revisionLabel"
  >,
  artifactId: string,
): WorkbenchItem[] {
  const revOpts: RevisionFilterOptions = {
    artifactId,
    revisionLabel: filter.revisionLabel,
  };
  return items.filter((item) => {
    if (filter.localOnly && !isItemInLocalScope(item, artifactId)) {
      return false;
    }
    if (filter.revisionFilter !== null) {
      if (itemRevision(item, revOpts) !== filter.revisionFilter) {
        return false;
      }
    }
    return true;
  });
}

export function filterWorkbenchItems(
  items: readonly WorkbenchItem[],
  filter: WorkbenchFilterState,
  artifactId: string,
): WorkbenchItem[] {
  const scoped = filterItemsByScopeAndRevision(items, filter, artifactId);
  if (filter.selectedKinds.length === 0) return scoped;
  const allowed = new Set(filter.selectedKinds);
  return scoped.filter((item) => allowed.has(item.typeLabel));
}

export function collectKindCounts(
  items: readonly WorkbenchItem[],
): KindCountOption[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item.typeLabel, (counts.get(item.typeLabel) ?? 0) + 1);
  }
  const labels = Array.from(counts.keys()).toSorted((a, b) => {
    const ia = KIND_ORDER.indexOf(a);
    const ib = KIND_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });
  return labels.map((label) => ({
    label,
    plural: pluralizeKind(label),
    count: counts.get(label) ?? 0,
  }));
}

export function hasNamespaceToken(rawQuery: string): boolean {
  return /(?:^|\s)in:/i.test(rawQuery);
}

export function setNamespaceInQuery(
  rawQuery: string,
  namespace: string | null,
): string {
  const stripped = rawQuery
    .replace(/(?:^|\s)in:[^\s]*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!namespace) return stripped;
  return stripped ? `in:${namespace} ${stripped}` : `in:${namespace}`;
}
