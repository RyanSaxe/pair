import {
  NotificationItemSchema,
  SearchDocumentSchema,
  deriveLiveness,
} from "@ryansaxe/pair-protocol";
import type {
  ArtifactKind,
  CollectionPage,
  NotificationItem,
  PluginCollectionPageInput,
  PluginUpdateCollectionInput,
  SearchDocument,
  SearchTier,
} from "@ryansaxe/pair-protocol";
import {
  extractIndexableText,
  scanHtmlOpenTags,
  scanJsxSource,
} from "@ryansaxe/pair-server";
import type { PairIndexDb, PairStore } from "@ryansaxe/pair-server";
import { renderAgreedCard } from "./cards/pair-cards.ts";
import type { PairSyncScope } from "./round-state.ts";
import { PlanBundleSchema } from "./session-types.ts";
import type {
  PairAgreed,
  PairPage,
  PairRound,
  PairSession,
  PairSessionNotification,
  PlanBundle,
  SessionPhase,
} from "./session-types.ts";

// ---- Open decision scanning (reuses @ryansaxe/pair-server js-scan) ----

const ANONYMOUS_DECISION = Symbol("anonymous-decision");
type DecisionTagResult = string | typeof ANONYMOUS_DECISION | null;

function isDecisionTag(
  tagName: string,
  getAttr: (name: string) => string | null,
): boolean {
  return (
    tagName === "Decision" ||
    getAttr("data-pair-kind")?.toLowerCase() === "decision"
  );
}

function classifyDecision(
  tagName: string,
  getAttr: (name: string) => string | null,
  hasAttr: (name: string) => boolean,
): DecisionTagResult {
  const named = getAttr("data-choice-group") || getAttr("data-choice");
  if (named) return named;
  if (isDecisionTag(tagName, getAttr)) {
    return getAttr("id") || ANONYMOUS_DECISION;
  }
  if (hasAttr("data-choice")) return ANONYMOUS_DECISION;
  const cls = getAttr("class") ?? getAttr("className") ?? "";
  return /\bdecision\b/i.test(cls) ? ANONYMOUS_DECISION : null;
}

function looksLikeTsxSource(source: string): boolean {
  if (/(?:<!doctype\b|<!--|<script\b|<style\b)/i.test(source)) return false;
  return (
    /\b(?:import|export|function|const|let|var|return)\b/.test(source) ||
    /\/\*|\/\//.test(source) ||
    /<[A-Z]/.test(source)
  );
}

export function countOpenDecisions(
  source: string,
  kind?: ArtifactKind,
): number {
  const named = new Set<string>();
  let anonymous = 0;
  const record = (res: DecisionTagResult): void => {
    if (res === ANONYMOUS_DECISION) anonymous += 1;
    else if (res !== null) named.add(res);
  };
  const isTsx =
    kind === "tsx" || (kind === undefined && looksLikeTsxSource(source));
  if (isTsx) {
    scanJsxSource(source, {
      onOpenTag: ({ tagName, attrs }) =>
        record(
          classifyDecision(
            tagName,
            (k) => attrs.get(k)?.stringValue ?? null,
            (k) => attrs.has(k),
          ),
        ),
    });
  } else {
    scanHtmlOpenTags(source, (tagName, attrs) =>
      record(
        classifyDecision(
          tagName,
          (k) => attrs.get(k) ?? null,
          (k) => attrs.has(k),
        ),
      ),
    );
  }
  return named.size + anonymous;
}

export function countRoundOpenDecisions(round: PairRound): number {
  return round.pages.reduce(
    (total, page) => total + countOpenDecisions(page.content, page.kind),
    0,
  );
}

// ---- Seen-page & collection-page helpers ----

export function maxSeenPageRevision(
  seenPages: PairSession["seenPages"],
  pageId: string,
): number {
  let max = 0;
  for (const roundSeen of Object.values(seenPages)) {
    const rev = roundSeen[pageId] ?? 0;
    if (rev > max) max = rev;
  }
  return max;
}

export function mergeSeenPagesAcrossRounds(
  seenPages: PairSession["seenPages"],
): Record<string, number> {
  const merged: Record<string, number> = {};
  for (const roundSeen of Object.values(seenPages)) {
    for (const [pageId, rev] of Object.entries(roundSeen)) {
      if (rev > (merged[pageId] ?? 0)) merged[pageId] = rev;
    }
  }
  return merged;
}

export function isPageUnseen(options: {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly page: PairPage;
  readonly latestRevision?: number;
}): boolean {
  const { session, round, page, latestRevision } = options;
  if (
    page.status !== "published" ||
    !page.updated ||
    round.number !== session.round
  ) {
    return false;
  }
  return (
    maxSeenPageRevision(session.seenPages, page.id) <
    (latestRevision ?? page.revision ?? 1)
  );
}

export function toCollectionPages(session: PairSession): CollectionPage[] {
  const round = session.rounds.find((r) => r.number === session.round);
  if (!round) return [];
  const out: CollectionPage[] = [];
  for (const page of round.pages) {
    out.push({
      id: page.id,
      title: page.title,
      artifactId: page.artifactId ?? `${session.id}--${page.id}`,
      href: `/s/${session.id}/p/${page.id}`,
      status: page.status,
      unseen: isPageUnseen({ session, round, page }),
      ...(page.progressNote ? { progressNote: page.progressNote } : {}),
    });
  }
  return out;
}

export function patchCollectionPagesUnseen(
  session: PairSession,
  existingPages: readonly CollectionPage[],
): CollectionPage[] | null {
  const round = session.rounds.find((r) => r.number === session.round);
  if (!round) return null;
  const pageById = new Map(round.pages.map((p) => [p.id, p]));
  let didChange = false;
  const next = existingPages.map((colPage) => {
    const page = pageById.get(colPage.id);
    if (!page) return colPage;
    const unseen = isPageUnseen({ session, round, page });
    if (colPage.unseen === unseen) return colPage;
    didChange = true;
    return { ...colPage, unseen };
  });
  return didChange ? next : null;
}

export function resolvePairSendDisabledReason(
  session: PairSession,
): string | undefined {
  const { round: number } = session;
  const round = session.rounds.find((r) => r.number === number);
  if (!round) return undefined;
  const remaining = round.pages.filter((p) => p.status !== "published").length;
  if (remaining > 0) {
    return `Wait for ${remaining} remaining ${remaining === 1 ? "page" : "pages"} in Round ${number} to finish before sending.`;
  }
  return round.pages.length === 0 && number > 1
    ? `Round ${number} is being prepared. Wait for the agent to publish before sending.`
    : undefined;
}

// ---- Plan snapshots, round guards & handoff prompts ----

export class PlanSnapshotError extends Error {
  readonly statusCode: number;
  readonly openDecisionCount: number;
  readonly phase: SessionPhase;

  constructor(options: {
    readonly message: string;
    readonly statusCode?: number;
    readonly openDecisionCount?: number;
    readonly phase: SessionPhase;
  }) {
    super(options.message);
    this.name = "PlanSnapshotError";
    this.statusCode = options.statusCode ?? 409;
    this.openDecisionCount = options.openDecisionCount ?? 0;
    this.phase = options.phase;
  }
}

export class RoundAdvanceError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = "RoundAdvanceError";
  }
}

export interface PlanBundleResult {
  readonly bundle: PlanBundle;
  readonly handoffPrompt: string;
}

function renderAgreedStaticHtml(agreed: PairAgreed): string {
  return renderAgreedCard({ task: agreed.task, items: agreed.items });
}

export function buildOfflineHandoffPrompt(session: PairSession): string {
  const lines = [
    `Continue the pair session "${session.title}".`,
    `Collection ID: ${session.id} (use pair-mcp read_feedback and read_thread).`,
    `Current round: ${session.round} (${session.phase} phase).`,
  ];
  if (session.agreed.task) lines.push(`Task: ${session.agreed.task.title}`);
  if (session.agreed.items.length > 0) {
    lines.push(`Agreed items: ${session.agreed.items.length}`);
  }
  lines.push("Read Agreed and all pending reviewer notes before acting.");
  return lines.join("\n");
}

function buildPlanHandoffPrompt(
  session: PairSession,
  bundle: PlanBundle,
): string {
  const { task, items } = session.agreed;
  const lines = [
    `Build from the approved pair Plan snapshot for "${bundle.title}" (Round ${bundle.round}).`,
    `Session ID: ${bundle.collectionId}`,
    `Open decisions: ${bundle.openDecisionCount} (all decisions are settled).`,
    "",
  ];
  if (task) {
    lines.push(`Task: ${task.title}`);
    if (task.summary) lines.push(task.summary);
    lines.push("");
  }
  if (items.length > 0) {
    lines.push("Agreed alignments:");
    for (const { title, detail } of items) {
      lines.push(detail ? `- ${title}: ${detail}` : `- ${title}`);
    }
    lines.push("");
  }
  lines.push("Plan pages:");
  for (const page of bundle.pages) {
    const text = extractIndexableText(
      page.content,
      page.kind === "tsx" ? "tsx" : "html",
    );
    lines.push(
      `## ${page.title} (${page.id})`,
      text.slice(0, 600) || "(empty)",
      "",
    );
  }
  lines.push(
    "You have zero prior session context. Follow the settled plan above and verify every change before publishing a Build review round.",
  );
  return lines.join("\n");
}

export function buildPlanBundle(session: PairSession): PlanBundleResult {
  const { phase, round: roundNumber } = session;
  if (phase !== "plan") {
    throw new PlanSnapshotError({
      message: `Session "${session.id}" is in "${phase}" phase, not "plan" phase.`,
      phase,
    });
  }
  const round = session.rounds.find((r) => r.number === roundNumber);
  const pages = (round?.pages ?? []).filter(
    (p) => p.status === "published" && p.content.trim().length > 0,
  );
  if (!round || pages.length === 0) {
    throw new PlanSnapshotError({
      message: `Plan round ${roundNumber} has no published pages.`,
      phase,
    });
  }
  const openDecisionCount = countRoundOpenDecisions(round);
  if (openDecisionCount > 0) {
    throw new PlanSnapshotError({
      message: `Plan snapshot refused: ${openDecisionCount} open decision control(s) remain in Round ${roundNumber}.`,
      openDecisionCount,
      phase,
    });
  }
  const bundle = PlanBundleSchema.parse({
    collectionId: session.id,
    title: session.title,
    round: roundNumber,
    agreedHtml: renderAgreedStaticHtml(session.agreed),
    pages,
    openDecisionCount,
    generatedAt: new Date().toISOString(),
  });
  return { bundle, handoffPrompt: buildPlanHandoffPrompt(session, bundle) };
}

/** Work decisions reach the agent as feedback, but they do not answer the round. */
export const WORK_ONLY_SUBMISSION_INTENTS = new Set([
  "start-proposal",
  "decline-proposal",
]);

export function assertCanAdvanceRound(options: {
  readonly pairStore: PairStore | null;
  readonly session: PairSession;
  readonly nextRound: number | undefined;
}): void {
  const { pairStore, session, nextRound } = options;
  if (nextRound === undefined || nextRound <= session.round) return;
  const current = session.rounds.find((r) => r.number === session.round);
  const openedAt = current?.createdAt ?? session.createdAt;
  const answered = pairStore
    ?.listFeedback(session.id)
    .some(
      (batch) =>
        !WORK_ONLY_SUBMISSION_INTENTS.has(batch.intent ?? "") &&
        (batch.revision >= session.round || batch.createdAt > openedAt),
    );
  if (!answered) {
    throw new RoundAdvanceError(
      `Cannot advance to round ${nextRound} before the reviewer clicks Send. Update round ${session.round} in place.`,
    );
  }
}

type CandidatePage = Pick<
  PluginCollectionPageInput,
  "status" | "content" | "kind"
>;

export function assertPagesReadyForPlan(options: {
  readonly pages: readonly CandidatePage[];
  readonly round: number;
  readonly currentPhase: SessionPhase;
}): void {
  const { pages, round, currentPhase: phase } = options;
  const hasPage = pages.some(
    ({ status = "published", content = "" }) =>
      status !== "published" || content.trim().length > 0,
  );
  if (!hasPage) {
    throw new PlanSnapshotError({
      message: `Cannot enter "plan" phase: Round ${round} has no published pages.`,
      phase,
    });
  }
  const openDecisionCount = pages.reduce(
    (total, page) => total + countOpenDecisions(page.content ?? "", page.kind),
    0,
  );
  if (openDecisionCount > 0) {
    throw new PlanSnapshotError({
      message: `Cannot enter "plan" phase: ${openDecisionCount} open decision control(s) remain in Round ${round}. Remove all open Decision controls before entering plan phase.`,
      openDecisionCount,
      phase,
    });
  }
}

export function mergeCandidatePages(
  session: PairSession,
  input: PluginUpdateCollectionInput,
): readonly CandidatePage[] {
  const incoming = input.pages ?? [];
  const target = input.round ?? session.round;
  if (target > session.round || input.replacePages) return incoming;
  const round = session.rounds.find((r) => r.number === target);
  const byId = new Map<string, CandidatePage>();
  for (const page of [...(round?.pages ?? []), ...incoming]) {
    byId.set(page.id, page);
  }
  return [...byId.values()];
}

// ---- Search document & notification indexing ----

function searchTier(session: PairSession): SearchTier {
  const liveness = deriveLiveness({
    archived: session.archived,
    scratch: session.scratch,
    lease: session.lease,
  });
  if (liveness === "live") return session.scratch ? "recent" : "live";
  return liveness === "archived" ? "archived" : "recent";
}

function joinParts(parts: readonly (string | undefined)[]): string {
  return parts
    .map((p) => p?.trim() ?? "")
    .filter((p) => p.length > 0)
    .join(" · ");
}

function buildSearchDoc(
  session: PairSession,
  doc: {
    readonly path: string;
    readonly route: string;
    readonly title: string;
    readonly subtitle: string;
    readonly body: string;
    readonly tags: readonly string[];
    readonly updatedAt: string;
  },
): SearchDocument {
  return SearchDocumentSchema.parse({
    id: `pair:${session.id}:${doc.path}`,
    providerId: "pair",
    namespace: session.namespace,
    targetId: session.id,
    title: doc.title,
    subtitle: doc.subtitle,
    body: doc.body,
    href: `/s/${session.id}/${doc.route}`,
    tier: searchTier(session),
    tags: ["pair", ...doc.tags],
    updatedAt: doc.updatedAt,
  });
}

function buildAgreedDoc(session: PairSession): SearchDocument {
  const { task, items, updatedAt } = session.agreed;
  return buildSearchDoc(session, {
    path: "agreed",
    route: "agreed",
    title: `${session.title}: Agreed`,
    subtitle: `Round ${session.round}`,
    body: joinParts([
      task?.title,
      task?.summary,
      ...items.map(({ title, detail }) =>
        detail?.trim() ? `${title.trim()}: ${detail.trim()}` : title,
      ),
    ]),
    tags: ["agreed", session.phase],
    updatedAt,
  });
}

function buildPageDoc(session: PairSession, page: PairPage): SearchDocument {
  const text = extractIndexableText(
    page.content,
    page.kind === "tsx" ? "tsx" : "html",
  );
  return buildSearchDoc(session, {
    path: `page:${page.id}`,
    route: `p/${page.id}`,
    title: page.title,
    subtitle: `${session.title} · Round ${session.round}`,
    body: text || page.progressNote || page.title,
    tags: ["page", session.phase, page.status],
    updatedAt: page.updatedAt,
  });
}

function buildWorkDoc(session: PairSession): SearchDocument | null {
  const visible = session.proposals.filter((prop) => !prop.savedDraft);
  if (visible.length === 0) return null;
  const parts: string[] = [];
  for (const { title, delivers, steps } of visible) {
    parts.push(title, delivers);
    for (const s of steps) parts.push(s.label);
  }
  return buildSearchDoc(session, {
    path: "work",
    route: "work",
    title: `${session.title}: Work`,
    subtitle: `${visible.length} ${visible.length === 1 ? "proposal" : "proposals"}`,
    body: joinParts(parts),
    tags: ["work", session.phase],
    updatedAt: session.updatedAt,
  });
}

export function toNotificationItem(
  target: { readonly id: string; readonly namespace?: string },
  notif: PairSessionNotification,
): NotificationItem {
  return NotificationItemSchema.parse({
    ...notif,
    title:
      notif.category === "proposal"
        ? notif.title.replace(/^Proposal:\s*/i, "")
        : notif.title,
    providerId: "pair",
    namespace: target.namespace ?? "pair",
    targetId: target.id,
  });
}

export function indexNotificationIds(
  indexDb: PairIndexDb,
  session: PairSession,
  ids: readonly string[] | undefined,
): void {
  for (const id of ids ?? []) {
    const notif = session.notifications.find((n) => n.id === id);
    if (notif) indexDb.upsertNotification(toNotificationItem(session, notif));
  }
}

function indexPages(
  indexDb: PairIndexDb,
  session: PairSession,
  pages: readonly PairPage[],
): void {
  for (const page of pages) {
    indexDb.deleteDocument(
      `artifact:${page.artifactId ?? `${session.id}--${page.id}`}`,
    );
    indexDb.upsertDocument(buildPageDoc(session, page));
  }
}

function indexWorkDoc(indexDb: PairIndexDb, session: PairSession): void {
  const doc = buildWorkDoc(session);
  if (doc) indexDb.upsertDocument(doc);
  else indexDb.deleteDocument(`pair:${session.id}:work`);
}

export function syncSessionIndexScope(
  indexDb: PairIndexDb,
  session: PairSession,
  scope: PairSyncScope,
): void {
  const pages =
    session.rounds.find((r) => r.number === session.round)?.pages ?? [];
  switch (scope.kind) {
    case "agreed":
      indexDb.upsertDocument(buildAgreedDoc(session));
      return;
    case "page":
      indexPages(
        indexDb,
        session,
        pages.filter((p) => p.id === scope.pageId),
      );
      indexNotificationIds(indexDb, session, scope.notificationIds);
      return;
    case "work":
      indexWorkDoc(indexDb, session);
      indexNotificationIds(indexDb, session, scope.notificationIds);
      return;
    case "full":
      indexDb.upsertDocument(buildAgreedDoc(session));
      indexPages(indexDb, session, pages);
      indexWorkDoc(indexDb, session);
      indexNotificationIds(
        indexDb,
        session,
        session.notifications.map((n) => n.id),
      );
      return;
    default:
  }
}

export function buildSessionSearchDocuments(
  session: PairSession,
): SearchDocument[] {
  const pages =
    session.rounds.find((r) => r.number === session.round)?.pages ?? [];
  const docs = pages.map((page) => buildPageDoc(session, page));
  docs.push(buildAgreedDoc(session));
  const work = buildWorkDoc(session);
  if (work) docs.push(work);
  return docs;
}
