import type {
  ArtifactKind,
  CollectionPage,
  PluginCollectionPageInput,
  PluginUpdateCollectionInput,
} from "@ryansaxe/pair-protocol";
import { extractIndexableText } from "@ryansaxe/pair-server";
import type { PairStore } from "@ryansaxe/pair-server";
import { renderAgreedCard } from "./cards/pair-cards.ts";
import { scanOpenDecisions } from "./decision-scan.ts";
import {
  CreateAgreedInputSchema,
  PairPageSchema,
  PairRoundSchema,
  PlanBundleSchema,
  UpsertPageInputSchema,
} from "./session-types.ts";
import type {
  CreateAgreedInput,
  PairAgreed,
  PairPage,
  PairPageStatus,
  PairProposalState,
  PairRound,
  PairSession,
  PairWorkStep,
  PlanBundle,
  ProposalActionInput,
  SessionPhase,
  UpsertPageInput,
} from "./session-types.ts";

const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function assertSafeSessionId(raw: string, label: string): string {
  if (!SAFE_ID_RE.test(raw)) throw new Error(`Invalid ${label}: "${raw}".`);
  return raw;
}

export function findLatestRound(session: PairSession): PairRound | null {
  return (
    session.rounds.find((r) => r.number === session.round) ??
    session.rounds.at(-1) ??
    null
  );
}

export function findFallbackRoundForPage(
  session: PairSession,
  pageId: string,
): PairRound | null {
  const newestFirst = session.rounds.toSorted((a, b) => b.number - a.number);
  return (
    newestFirst.find((round) => round.pages.some((p) => p.id === pageId)) ??
    null
  );
}

export function findLatestRoundWithPage(
  session: PairSession,
  pageId: string,
): PairRound | null {
  const latest = findLatestRound(session);
  if (latest?.pages.some((p) => p.id === pageId)) return latest;
  return findFallbackRoundForPage(session, pageId) ?? latest;
}

export function createValidatedPage(
  input: UpsertPageInput,
  timestamp: string,
  existing?: PairPage,
): PairPage {
  const safeId = assertSafeSessionId(input.id, "pageId");
  return buildPageFromInput({ input, safeId, timestamp, existing });
}

export function createRoundRecord(options: {
  readonly number: number;
  readonly phase: SessionPhase;
  readonly label?: string;
  readonly pages: readonly PairPage[];
  readonly agreed: PairAgreed;
  readonly timestamp: string;
}): PairRound {
  const { timestamp, pages } = options;
  return PairRoundSchema.parse({
    number: options.number,
    phase: options.phase,
    label: options.label ?? "Latest",
    pages,
    agreed: structuredClone(options.agreed),
    ...buildRoundTimestamps(pages, timestamp),
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

export function buildAgreedRecord(
  input: CreateAgreedInput,
  timestamp: string,
): PairAgreed {
  const parsed = CreateAgreedInputSchema.parse(input);
  return {
    ...(parsed.task ? { task: parsed.task } : {}),
    items: parsed.items,
    updatedAt: timestamp,
  };
}

export function freezePreviousRound(
  session: PairSession,
  nextRoundNum: number,
  snapshotInputs: Record<string, unknown> | undefined,
): PairRound[] {
  if (snapshotInputs === undefined || nextRoundNum <= session.round) {
    return session.rounds;
  }
  const out: PairRound[] = [];
  for (const round of session.rounds) {
    out.push(
      round.number === session.round && round.snapshotInputs === undefined
        ? { ...round, snapshotInputs: { ...snapshotInputs } }
        : round,
    );
  }
  return out;
}

export function updateRoundWithPage(
  round: PairRound,
  input: UpsertPageInput,
  timestamp: string,
): PairRound {
  const existing = round.pages.find((p) => p.id === input.id);
  const page = createValidatedPage(input, timestamp, existing);
  const pages = existing
    ? round.pages.map((p) => (p.id === page.id ? page : p))
    : [...round.pages, page];
  return PairRoundSchema.parse({
    ...round,
    phase: input.phase ?? round.phase,
    pages,
    completedAt: undefined,
    ...buildRoundTimestamps(pages, timestamp, round),
    updatedAt: timestamp,
  });
}

/** Updates the target round in place, or appends it when it does not exist. */
export function upsertRoundInList(
  rounds: readonly PairRound[],
  number: number,
  change: {
    readonly update: (round: PairRound) => PairRound;
    readonly create: () => PairRound;
  },
): PairRound[] {
  const next = rounds.some((r) => r.number === number)
    ? rounds.map((r) => (r.number === number ? change.update(r) : r))
    : [...rounds, change.create()];
  return normalizeLatestRoundLabels(next);
}

export function toIndexableKind(kind: ArtifactKind): "html" | "tsx" {
  return kind === "tsx" ? "tsx" : "html";
}

export function countOpenDecisions(
  source: string,
  kind?: ArtifactKind,
): number {
  return scanOpenDecisions(source, kind);
}

export function countRoundOpenDecisions(round: PairRound): number {
  let total = 0;
  for (const page of round.pages) {
    total += countOpenDecisions(page.content, page.kind);
  }
  return total;
}

export function buildOfflineHandoffPrompt(session: PairSession): string {
  const lines = [
    `Continue the pair session "${session.title}".`,
    `Collection ID: ${session.id} (use pair-mcp read_feedback and read_thread).`,
    `Current round: ${session.round} (${session.phase} phase).`,
  ];
  if (session.agreed.task) {
    lines.push(`Task: ${session.agreed.task.title}`);
  }
  if (session.agreed.items.length > 0) {
    lines.push(`Agreed items: ${session.agreed.items.length}`);
  }
  lines.push("Read Agreed and all pending reviewer notes before acting.");
  return lines.join("\n");
}

/** Highest revision of `pageId` seen across all rounds. */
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

/** Merged seen map across all rounds: highest revision seen per pageId. */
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

/** Whether a published page in the active round has an unseen revision. */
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
  const rev = latestRevision ?? page.revision ?? 1;
  return maxSeenPageRevision(session.seenPages, page.id) < rev;
}

export function toCollectionPages(session: PairSession): CollectionPage[] {
  const round = session.rounds.find((r) => r.number === session.round);
  if (!round) return [];
  const pages: CollectionPage[] = [];
  for (const page of round.pages) {
    pages.push({
      id: page.id,
      title: page.title,
      artifactId: page.artifactId ?? `${session.id}--${page.id}`,
      href: `/s/${session.id}/p/${page.id}`,
      status: page.status,
      unseen: isPageUnseen({ session, round, page }),
      ...(page.progressNote ? { progressNote: page.progressNote } : {}),
    });
  }
  return pages;
}

/** Updates only `unseen` flags on existing collection pages, or null if unchanged. */
export function patchCollectionPagesUnseen(
  session: PairSession,
  existingPages: readonly CollectionPage[],
): CollectionPage[] | null {
  const round = session.rounds.find((r) => r.number === session.round);
  if (!round) return null;
  const pageById = new Map(round.pages.map((p) => [p.id, p]));
  let changed = false;
  const next = existingPages.map((colPage) => {
    const page = pageById.get(colPage.id);
    if (!page) return colPage;
    const unseen = isPageUnseen({ session, round, page });
    if (colPage.unseen === unseen) return colPage;
    changed = true;
    return { ...colPage, unseen };
  });
  return changed ? next : null;
}

export function normalizeSteps(
  steps: readonly (string | PairWorkStep)[],
): PairWorkStep[] {
  return steps.map((step, index) => {
    if (typeof step === "string") {
      return { id: `step-${index + 1}`, label: step, status: "queued" };
    }
    return {
      id: step.id ?? `step-${index + 1}`,
      label: step.label,
      status: step.status,
    };
  });
}

export function mapActionToProposalState(
  action: ProposalActionInput["action"],
  current: PairProposalState,
): PairProposalState {
  if (!action || action === "toggle-plan") return current;
  if (action === "decline") return "declined";
  if (action === "undo") return "open";
  return action;
}

export function buildUpdatedProposalSteps(
  steps: readonly PairWorkStep[],
  nextState: PairProposalState,
): PairWorkStep[] {
  if (nextState === "done") {
    return steps.map((step) => ({ ...step }));
  }
  if (nextState === "open" || nextState === "declined") {
    return steps.map((step) => ({
      ...step,
      status: step.status === "done" ? "done" : "queued",
    }));
  }
  let promoted = false;
  return steps.map((step) => {
    if (step.status === "done") return step;
    if (!promoted) {
      promoted = true;
      return { ...step, status: "running" };
    }
    return { ...step, status: "queued" };
  });
}

const MAX_PROGRESS_LOG_ENTRIES = 25;

function appendProgressLog(
  existing:
    | readonly { readonly at: string; readonly note: string }[]
    | undefined,
  note: string | undefined,
  timestamp: string,
): { at: string; note: string }[] | undefined {
  const list = existing ? existing.map((item) => ({ ...item })) : [];
  const trimmed = note?.trim();
  if (trimmed) {
    const prev = list[list.length - 1];
    if (!prev || prev.note !== trimmed || prev.at !== timestamp) {
      list.push({ at: timestamp, note: trimmed });
    }
  }
  if (list.length === 0) return undefined;
  return list.slice(-MAX_PROGRESS_LOG_ENTRIES);
}

function resolvePageStartedAt(
  status: PairPageStatus,
  timestamp: string,
  existing?: PairPage,
): string | undefined {
  if (existing?.startedAt) return existing.startedAt;
  if (status === "started" || status === "published") return timestamp;
  return undefined;
}

function resolvePageData(
  incoming: unknown,
  content: string,
  existing?: PairPage,
): unknown {
  if (incoming !== undefined) return incoming;
  if (existing && content === existing.content) return existing.data;
  return undefined;
}

export function buildPageFromInput(options: {
  readonly input: UpsertPageInput;
  readonly safeId: string;
  readonly timestamp: string;
  readonly existing?: PairPage;
}): PairPage {
  const { safeId, timestamp, existing } = options;
  const parsed = UpsertPageInputSchema.parse(options.input);
  const nextData = resolvePageData(parsed.data, parsed.content, existing);
  return PairPageSchema.parse({
    id: safeId,
    title: parsed.title,
    kind: parsed.kind,
    status: parsed.status,
    content: parsed.content,
    data: nextData,
    summary: parsed.summary,
    artifactId: parsed.artifactId ?? existing?.artifactId,
    revision: parsed.revision ?? existing?.revision,
    progressNote: parsed.progressNote,
    startedAt: resolvePageStartedAt(parsed.status, timestamp, existing),
    publishedAt: parsed.status === "published" ? timestamp : undefined,
    progressLog: appendProgressLog(
      existing?.progressLog,
      parsed.progressNote,
      timestamp,
    ),
    updated: parsed.updated ?? parsed.status === "published",
    updatedAt: timestamp,
  });
}

export function buildRoundTimestamps(
  pages: readonly PairPage[],
  timestamp: string,
  existing?: PairRound,
): { readonly startedAt: string; readonly completedAt?: string } {
  const startedAt = existing?.startedAt ?? existing?.createdAt ?? timestamp;
  const allPublished =
    pages.length > 0 && pages.every((p) => p.status === "published");
  if (!allPublished) {
    return { startedAt };
  }
  return { startedAt, completedAt: timestamp };
}

export function normalizeLatestRoundLabels(
  rounds: readonly PairRound[],
): PairRound[] {
  const sorted = rounds.toSorted((a, b) => a.number - b.number);
  const highest = sorted[sorted.length - 1]?.number ?? 0;
  const out: PairRound[] = [];
  for (const round of sorted) {
    if (round.number === highest) {
      out.push(round.label ? round : { ...round, label: "Latest" });
    } else if (round.label === "Latest") {
      out.push({ ...round, label: undefined });
    } else {
      out.push(round);
    }
  }
  return out;
}

export function mergeRoundIntoList(
  existing: readonly PairRound[],
  nextRound: PairRound,
): PairRound[] {
  const filtered = existing.filter(
    (round) => round.number !== nextRound.number,
  );
  filtered.push(nextRound);
  return normalizeLatestRoundLabels(filtered);
}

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

export interface PlanBundleResult {
  readonly bundle: PlanBundle;
  readonly handoffPrompt: string;
}

export function renderAgreedStaticHtml(agreed: PairAgreed): string {
  return renderAgreedCard({ task: agreed.task, items: agreed.items });
}

export function buildPlanHandoffPrompt(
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
    const text = extractIndexableText(page.content, toIndexableKind(page.kind));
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

export class RoundAdvanceError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = "RoundAdvanceError";
  }
}

export function assertCanAdvanceRound(options: {
  readonly pairStore: PairStore | null;
  readonly session: PairSession;
  readonly nextRound: number | undefined;
  readonly allowNewRound?: boolean;
}): void {
  const { pairStore, session, nextRound, allowNewRound } = options;
  if (nextRound === undefined || nextRound <= session.round || allowNewRound) {
    return;
  }
  const current = session.rounds.find((r) => r.number === session.round);
  const openedAt = current?.createdAt ?? session.createdAt;
  const answered = pairStore
    ?.listFeedback(session.id)
    .some(
      (batch) => batch.revision >= session.round || batch.createdAt > openedAt,
    );
  if (!answered) {
    throw new RoundAdvanceError(
      `Cannot advance to round ${nextRound} before the reviewer clicks Send. Update round ${session.round} in place, or pass metadata.allowNewRound: true if the reviewer explicitly requested a new round.`,
    );
  }
}

type CandidatePage = Pick<
  PluginCollectionPageInput,
  "status" | "content" | "kind"
>;

/** A plan needs at least one page, and no decision may still be open on it. */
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

/** The pages the round will hold once this update is applied. */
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

export function resolvePairSendDisabledReason(
  session: PairSession,
): string | undefined {
  const { round: number } = session;
  const round = session.rounds.find((r) => r.number === number);
  if (!round) return undefined;
  const remaining = round.pages.filter((p) => p.status !== "published").length;
  if (remaining > 0) {
    const noun = remaining === 1 ? "page" : "pages";
    return `Wait for ${remaining} remaining ${noun} in Round ${number} to finish before sending.`;
  }
  return round.pages.length === 0 && number > 1
    ? `Round ${number} is being prepared. Wait for the agent to publish before sending.`
    : undefined;
}
