import { randomUUID } from "node:crypto";
import type {
  AgentLease,
  PluginCollectionMutationResult,
  PluginCollectionPageInput,
  PluginCollectionPageResult,
  PluginCreateCollectionInput,
  PluginFeedbackSubmittedInput,
  PluginUpdateCollectionInput,
  PluginUpsertCollectionPageInput,
  PluginValidateSubmissionInput,
  PluginValidateSubmissionResult,
} from "@ryansaxe/pair-protocol";
import type { PairStore } from "@ryansaxe/pair-server";
import { z } from "zod";
import type { PairMutationKind } from "./plugin-api.ts";
import { assertAgentProposalsAllowed } from "./proposal-helpers.ts";
import { PlanSnapshotError, countOpenDecisions } from "./session-store.ts";
import type { PairSessionStore } from "./session-store.ts";
import {
  PairAgreedItemSchema,
  PairAgreedTaskSchema,
  UpsertProposalInputSchema,
} from "./session-types.ts";
import type {
  CreateAgreedInput,
  PairPage,
  PairSession,
  UpsertPageInput,
  UpsertProposalInput,
} from "./session-types.ts";
import { SessionPhaseSchema } from "./workflow.ts";
import type { SessionPhase } from "./workflow.ts";

export interface PairCollectionHookDeps {
  readonly sessions: PairSessionStore;
  readonly getPairStore: () => PairStore | null;
  readonly onMutate: (
    kind: PairCollectionMutationKind,
    session: PairSession,
  ) => void;
}

export type PairCollectionMutationKind = PairMutationKind;

const AgreedMetadataSchema = z
  .object({
    task: PairAgreedTaskSchema.nullable().optional(),
    items: z.array(PairAgreedItemSchema).optional(),
    replace: z.boolean().optional(),
  })
  .strict();

const ProposalListMetadataSchema = z.array(UpsertProposalInputSchema);

const PairMetadataPatchSchema = z
  .object({
    phase: SessionPhaseSchema.optional(),
    agreed: AgreedMetadataSchema.optional(),
    proposals: ProposalListMetadataSchema.optional(),
    allowNewRound: z.boolean().optional(),
  })
  .passthrough();

interface PlanCandidatePage {
  readonly status: string;
  readonly content: string;
}

function toUpsertPageInputs(
  pages: readonly PluginCollectionPageInput[] | undefined,
  options?: {
    readonly round?: number;
    readonly artifactIds?: ReadonlyMap<string, string>;
  },
): UpsertPageInput[] {
  if (!pages) return [];
  const round = options?.round;
  const artifactIds = options?.artifactIds;
  return pages.map((page) => {
    const artifactId = artifactIds?.get(page.id);
    const out: UpsertPageInput = {
      id: page.id,
      title: page.title,
      kind: page.kind ?? "html",
      status: page.status ?? "published",
      content: page.content ?? "",
    };
    if (page.data !== undefined) out.data = page.data;
    if (artifactId) out.artifactId = artifactId;
    if (page.progressNote) out.progressNote = page.progressNote;
    if (page.updated !== undefined) out.updated = page.updated;
    if (round !== undefined) out.round = round;
    return out;
  });
}

function upsertSingleBackingArtifact(options: {
  readonly pairStore: PairStore;
  readonly targetId: string;
  readonly namespace: string;
  readonly lease: AgentLease | null;
  readonly round?: number;
  readonly page: PluginCollectionPageInput;
}): string | null {
  const { pairStore, targetId, namespace, lease, round, page } = options;
  const kind = page.kind === "tsx" ? "tsx" : "html";
  const content = page.content ?? "";
  const existingArt = pairStore.getArtifact(targetId);
  const art = existingArt
    ? pairStore.addRevision(existingArt.id, {
        title: page.title,
        kind,
        content,
        data: page.data,
        summary: page.summary,
        ...(typeof round === "number" ? { round } : {}),
      })
    : pairStore.createArtifact({
        id: targetId,
        title: page.title,
        kind,
        content,
        data: page.data,
        summary: page.summary,
        ...(typeof round === "number" ? { round } : {}),
        providerId: "pair",
        namespace,
        lease,
      });
  return art ? art.id : null;
}

function shouldSkipBackingArtifact(page: PluginCollectionPageInput): boolean {
  const status = page.status ?? "published";
  return status !== "published" && (page.content ?? "").trim().length === 0;
}

function upsertBackingArtifactsForPages(options: {
  readonly pairStore: PairStore | null;
  readonly sessionId: string;
  readonly namespace: string;
  readonly lease: AgentLease | null;
  readonly round?: number;
  readonly existingPages: readonly PairPage[];
  readonly pages: readonly PluginCollectionPageInput[] | undefined;
}): Map<string, string> {
  const artifactIds = new Map<string, string>();
  const {
    pairStore,
    sessionId,
    namespace,
    lease,
    round,
    existingPages,
    pages,
  } = options;
  if (!pairStore || !pages || pages.length === 0) return artifactIds;
  const existingById = new Map(existingPages.map((p) => [p.id, p]));
  for (const page of pages) {
    if (shouldSkipBackingArtifact(page)) continue;
    const targetId =
      existingById.get(page.id)?.artifactId ?? `${sessionId}--${page.id}`;
    const id = upsertSingleBackingArtifact({
      pairStore,
      targetId,
      namespace,
      lease,
      round,
      page,
    });
    if (id) artifactIds.set(page.id, id);
  }
  return artifactIds;
}

function mergeAgreedInput(
  existing: PairSession["agreed"],
  patch: z.output<typeof AgreedMetadataSchema>,
): CreateAgreedInput {
  let nextTask = existing.task;
  if (patch.task === null) {
    nextTask = undefined;
  } else if (patch.task !== undefined) {
    nextTask = patch.task;
  }
  let nextItems = existing.items;
  if (patch.items !== undefined) {
    nextItems =
      patch.replace === false
        ? [...existing.items, ...patch.items]
        : patch.items;
  }
  return {
    ...(nextTask ? { task: nextTask } : {}),
    items: nextItems,
  };
}

function assertCandidatePagesValidForPlan(options: {
  readonly pages: readonly PlanCandidatePage[];
  readonly roundNum: number;
  readonly currentPhase: SessionPhase;
}): void {
  const { pages, roundNum, currentPhase } = options;
  const published = pages.filter(
    (p) => p.status === "published" && p.content.trim().length > 0,
  );
  const inProgress = pages.filter(
    (p) => p.status === "started" || p.status === "pending",
  );
  if (published.length === 0 && inProgress.length === 0) {
    throw new PlanSnapshotError({
      message: `Cannot enter "plan" phase: Round ${roundNum} has no published pages.`,
      statusCode: 409,
      openDecisionCount: 0,
      phase: currentPhase,
    });
  }
  let openDecisionCount = 0;
  for (const page of pages) {
    openDecisionCount += countOpenDecisions(page.content);
  }
  if (openDecisionCount > 0) {
    throw new PlanSnapshotError({
      message: `Cannot enter "plan" phase: ${openDecisionCount} open decision control(s) remain in Round ${roundNum}. Remove all open Decision controls before entering plan phase.`,
      statusCode: 409,
      openDecisionCount,
      phase: currentPhase,
    });
  }
}

function toPlanCandidatePage(
  page: PluginCollectionPageInput,
): PlanCandidatePage {
  return {
    status: page.status ?? "published",
    content: page.content ?? "",
  };
}

function buildUpdatePlanCandidatePages(
  existing: PairSession,
  input: PluginUpdateCollectionInput,
  targetRoundNum: number,
): PlanCandidatePage[] {
  const incoming = input.pages ?? [];
  if (input.round && input.round > existing.round) {
    return incoming.map(toPlanCandidatePage);
  }
  const baseRound = existing.rounds.find((r) => r.number === targetRoundNum);
  const byId = new Map<string, PlanCandidatePage>();
  for (const page of baseRound?.pages ?? []) {
    byId.set(page.id, { status: page.status, content: page.content });
  }
  for (const page of incoming) {
    byId.set(page.id, toPlanCandidatePage(page));
  }
  return [...byId.values()];
}

function parsePairMetadata(
  raw: Record<string, unknown> | undefined,
): z.output<typeof PairMetadataPatchSchema> {
  return raw ? PairMetadataPatchSchema.parse(raw) : {};
}

function upsertProposalsOnSession(
  deps: PairCollectionHookDeps,
  session: PairSession,
  proposals: readonly UpsertProposalInput[] | undefined,
): PairSession {
  if (!proposals || proposals.length === 0) return session;
  let latest = session;
  for (const proposal of proposals) {
    const existed = Boolean(
      proposal.id && latest.proposals.some((p) => p.id === proposal.id),
    );
    const res = deps.sessions.upsertProposal(session.id, proposal);
    latest = res.session;
    deps.onMutate(
      existed ? "proposal:updated" : "proposal:created",
      res.session,
    );
  }
  return latest;
}

function extractInitialAgreed(
  patch: z.output<typeof AgreedMetadataSchema> | undefined,
): CreateAgreedInput | undefined {
  if (!patch) return undefined;
  return {
    ...(patch.task ? { task: patch.task } : {}),
    items: patch.items ?? [],
  };
}

function buildCollectionMutationResult(
  deps: PairCollectionHookDeps,
  session: PairSession,
  extra: Record<string, unknown>,
): PluginCollectionMutationResult {
  const pairStore = deps.getPairStore();
  return {
    collection: pairStore?.getCollection(session.id) ?? undefined,
    href: `/s/${encodeURIComponent(session.id)}/agreed`,
    extra,
  };
}

function buildPlanExtras(
  deps: PairCollectionHookDeps,
  session: PairSession,
): Record<string, unknown> {
  const planUrl = `/s/${encodeURIComponent(session.id)}/plan`;
  const currentRound = session.rounds.find((r) => r.number === session.round);
  const hasInProgressPages = (currentRound?.pages ?? []).some(
    (p) => p.status === "started" || p.status === "pending",
  );
  if (hasInProgressPages) {
    return { phase: "plan", planUrl, streaming: true };
  }
  const plan = deps.sessions.buildPlanBundle(session.id);
  return {
    phase: "plan",
    planBundle: plan.bundle,
    handoffPrompt: plan.handoffPrompt,
    planUrl,
  };
}

export function handlePairCreateCollection(
  deps: PairCollectionHookDeps,
  input: PluginCreateCollectionInput,
): PluginCollectionMutationResult {
  const meta = parsePairMetadata(input.metadata);
  const initialRound = input.round ?? 1;
  const initialPhase = meta.phase ?? "iterate";
  if (initialPhase === "plan") {
    assertCandidatePagesValidForPlan({
      pages: (input.pages ?? []).map((p) => ({
        status: p.status ?? "published",
        content: p.content ?? "",
      })),
      roundNum: initialRound,
      currentPhase: "iterate",
    });
  }
  const sessionId = input.id ?? `ses-${randomUUID().slice(0, 10)}`;
  const namespace = input.namespace ?? "pair";
  const lease = input.lease ?? null;
  const artifactIds = upsertBackingArtifactsForPages({
    pairStore: deps.getPairStore(),
    sessionId,
    namespace,
    lease,
    round: initialRound,
    existingPages: [],
    pages: input.pages,
  });
  let session = deps.sessions.createSession({
    id: sessionId,
    title: input.title,
    namespace,
    round: initialRound,
    phase: initialPhase,
    lease,
    agreed: extractInitialAgreed(meta.agreed),
    pages: toUpsertPageInputs(input.pages, { artifactIds }),
  });
  deps.onMutate("session:created", session);
  session = upsertProposalsOnSession(deps, session, meta.proposals);
  const extra =
    session.phase === "plan"
      ? buildPlanExtras(deps, session)
      : { phase: session.phase };
  return buildCollectionMutationResult(deps, session, extra);
}

function applyCollectionPagesUpdate(options: {
  readonly deps: PairCollectionHookDeps;
  readonly session: PairSession;
  readonly input: PluginUpdateCollectionInput;
}): PairSession {
  const { deps, input } = options;
  let session = options.session;
  const targetRound = input.round ?? session.round;
  const existingRoundPages =
    session.rounds.find((r) => r.number === targetRound)?.pages ?? [];
  const artifactIds = upsertBackingArtifactsForPages({
    pairStore: deps.getPairStore(),
    sessionId: session.id,
    namespace: session.namespace,
    lease: session.lease,
    round: targetRound,
    existingPages: existingRoundPages,
    pages: input.pages,
  });
  if (input.round && input.round > session.round) {
    session = deps.sessions.createRound(session.id, {
      number: input.round,
      pages: toUpsertPageInputs(input.pages, { artifactIds }),
    });
    deps.onMutate("round:created", session);
    return session;
  }
  if (input.pages) {
    for (const page of toUpsertPageInputs(input.pages, {
      round: targetRound,
      artifactIds,
    })) {
      session = deps.sessions.upsertPage(session.id, page);
    }
    deps.onMutate("page:upserted", session);
  }
  return session;
}

function applyPhaseTransition(options: {
  readonly deps: PairCollectionHookDeps;
  readonly session: PairSession;
  readonly phase: SessionPhase;
  readonly round?: number;
}): {
  readonly session: PairSession;
  readonly extra: Record<string, unknown>;
} {
  const { deps, session, phase, round } = options;
  const updated = deps.sessions.updatePhase(session.id, { phase, round });
  deps.onMutate("phase:updated", updated);
  if (phase === "plan") {
    return { session: updated, extra: buildPlanExtras(deps, updated) };
  }
  return { session: updated, extra: { phase } };
}

function applySessionMetaPatch(
  deps: PairCollectionHookDeps,
  session: PairSession,
  input: PluginUpdateCollectionInput,
): PairSession {
  const hasMetaChange =
    input.title !== undefined ||
    input.archived !== undefined ||
    input.lease !== undefined;
  if (!hasMetaChange) return session;
  return deps.sessions.updateSessionMeta(session.id, {
    title: input.title,
    archived: input.archived,
    lease: input.lease,
  });
}

export class RoundAdvanceError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = "RoundAdvanceError";
  }
}

function assertCanAdvanceRound(options: {
  readonly pairStore: PairStore | null;
  readonly session: PairSession;
  readonly nextRound: number;
  readonly allowNewRound: boolean;
}): void {
  const { pairStore, session, nextRound, allowNewRound } = options;
  if (allowNewRound) return;
  const currentRound = session.rounds.find((r) => r.number === session.round);
  const roundCreatedAt = currentRound?.createdAt ?? session.createdAt;
  const batches = pairStore?.listFeedback(session.id) ?? [];
  const hasFeedbackForRound = batches.some(
    (batch) =>
      batch.revision >= session.round || batch.createdAt > roundCreatedAt,
  );
  if (!hasFeedbackForRound) {
    throw new RoundAdvanceError(
      `Cannot advance to round ${nextRound} before the reviewer clicks Send. Update round ${session.round} in place, or pass metadata.allowNewRound: true if the reviewer explicitly requested a new round.`,
    );
  }
}

export function handlePairUpdateCollection(
  deps: PairCollectionHookDeps,
  input: PluginUpdateCollectionInput,
): PluginCollectionMutationResult {
  const existing = deps.sessions.getSession(input.collectionId);
  if (!existing) {
    throw new Error(`Session "${input.collectionId}" not found.`);
  }
  const meta = parsePairMetadata(input.metadata);
  if (input.round !== undefined && input.round > existing.round) {
    assertCanAdvanceRound({
      pairStore: deps.getPairStore(),
      session: existing,
      nextRound: input.round,
      allowNewRound: meta.allowNewRound === true,
    });
  }
  const targetRound = input.round ?? existing.round;
  const effectivePhase = meta.phase ?? existing.phase;
  if (effectivePhase === "plan") {
    const candidatePages = buildUpdatePlanCandidatePages(
      existing,
      input,
      targetRound,
    );
    assertCandidatePagesValidForPlan({
      pages: candidatePages,
      roundNum: targetRound,
      currentPhase: existing.phase,
    });
  }
  assertAgentProposalsAllowed(existing, meta.proposals);

  let session = applySessionMetaPatch(deps, existing, input);
  session = applyCollectionPagesUpdate({ deps, session, input });
  if (meta.agreed) {
    session = deps.sessions.updateAgreed(
      session.id,
      mergeAgreedInput(session.agreed, meta.agreed),
    );
    deps.onMutate("agreed:updated", session);
  }
  session = upsertProposalsOnSession(deps, session, meta.proposals);

  if (meta.phase) {
    const transitioned = applyPhaseTransition({
      deps,
      session,
      phase: meta.phase,
      round: input.round,
    });
    return buildCollectionMutationResult(
      deps,
      transitioned.session,
      transitioned.extra,
    );
  }
  return buildCollectionMutationResult(deps, session, { phase: session.phase });
}

function assertCanUpsertSessionPage(
  deps: PairCollectionHookDeps,
  existing: PairSession,
  input: PluginUpsertCollectionPageInput,
): void {
  if (input.round !== undefined && input.round > existing.round) {
    assertCanAdvanceRound({
      pairStore: deps.getPairStore(),
      session: existing,
      nextRound: input.round,
      allowNewRound: false,
    });
  }
  const targetRoundNum = input.round ?? existing.round;
  const targetRound = existing.rounds.find((r) => r.number === targetRoundNum);
  const roundPhase = targetRound?.phase ?? existing.phase;
  if (roundPhase !== "plan") return;
  const openDecisionCount = countOpenDecisions(input.content);
  if (openDecisionCount > 0) {
    throw new PlanSnapshotError({
      message: `Cannot publish page "${input.pageId}" into "plan" phase: ${openDecisionCount} open decision control(s) remain.`,
      statusCode: 409,
      openDecisionCount,
      phase: existing.phase,
    });
  }
}

export function resolvePairSendDisabledReason(
  session: PairSession,
): string | undefined {
  const latestRound = session.rounds.find((r) => r.number === session.round);
  if (!latestRound) return undefined;
  const remaining = latestRound.pages.filter(
    (p) => p.status === "started" || p.status === "pending",
  ).length;
  if (remaining > 0) {
    return remaining === 1
      ? `Wait for 1 remaining page in Round ${session.round} to finish before sending.`
      : `Wait for ${remaining} remaining pages in Round ${session.round} to finish before sending.`;
  }
  if (latestRound.pages.length === 0 && session.round > 1) {
    return `Round ${session.round} is being prepared. Wait for the agent to publish before sending.`;
  }
  return undefined;
}

const WORK_ONLY_SUBMISSION_INTENTS = new Set([
  "start-proposal",
  "decline-proposal",
]);

export function handlePairValidateSubmission(
  deps: PairCollectionHookDeps,
  input: PluginValidateSubmissionInput,
): PluginValidateSubmissionResult | undefined {
  if (input.intent && WORK_ONLY_SUBMISSION_INTENTS.has(input.intent)) {
    return { allowed: true };
  }
  const session = deps.sessions.getSession(input.collection.id);
  if (!session) return undefined;
  const reason = resolvePairSendDisabledReason(session);
  if (!reason) return { allowed: true };
  return { allowed: false, statusCode: 409, reason };
}

export function handlePairFeedbackSubmitted(
  deps: PairCollectionHookDeps,
  input: PluginFeedbackSubmittedInput,
): void {
  if (
    input.batch.intent &&
    WORK_ONLY_SUBMISSION_INTENTS.has(input.batch.intent)
  ) {
    return;
  }
  const session = deps.sessions.getSession(input.collection.id);
  if (!session) return;
  const latestRound = session.rounds.find((r) => r.number === session.round);
  if (!latestRound || latestRound.pages.length === 0) return;
  const nextSession = deps.sessions.createRound(
    session.id,
    {
      number: session.round + 1,
      pages: [],
    },
    { preserveContentUpdatedAt: true },
  );
  deps.onMutate("round:created", nextSession);
}

export function handlePairUpsertCollectionPage(
  deps: PairCollectionHookDeps,
  input: PluginUpsertCollectionPageInput,
): PluginCollectionPageResult {
  const existing = deps.sessions.getSession(input.collectionId);
  if (existing) {
    assertCanUpsertSessionPage(deps, existing, input);
  }
  const updated = deps.sessions.upsertPage(input.collectionId, {
    id: input.pageId,
    title: input.title,
    kind: input.kind,
    content: input.content,
    ...(input.data === undefined ? {} : { data: input.data }),
    status: input.status ?? "published",
    round: input.round,
    artifactId: input.artifactId,
  });
  deps.onMutate("page:upserted", updated);
  const targetRound = updated.rounds.find(
    (r) => r.number === (input.round ?? updated.round),
  );
  const persistedPage = targetRound?.pages.find((p) => p.id === input.pageId);
  return {
    href: `/s/${encodeURIComponent(input.collectionId)}/p/${encodeURIComponent(input.pageId)}`,
    round: updated.round,
    ...(persistedPage?.artifactId
      ? { artifactId: persistedPage.artifactId }
      : {}),
    ...(persistedPage?.revision === undefined
      ? {}
      : { revision: persistedPage.revision }),
  };
}
