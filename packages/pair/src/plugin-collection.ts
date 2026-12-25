import { randomUUID } from "node:crypto";
import type {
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
import { PlanSnapshotError } from "./plan-bundle.ts";
import type { PairMutationKind } from "./plugin-context.ts";
import { assertAgentProposalsAllowed } from "./proposal-helpers.ts";
import {
  assertCanAdvanceRound,
  assertPagesReadyForPlan,
  mergeCandidatePages,
  resolvePairSendDisabledReason,
} from "./round-guards.ts";
import { countOpenDecisions } from "./session-helpers.ts";
import type { PairSessionStore } from "./session-store.ts";
import {
  PairAgreedItemSchema,
  PairAgreedTaskSchema,
  UpsertProposalInputSchema,
} from "./session-types.ts";
import type {
  CreateAgreedInput,
  PairSession,
  UpsertPageInput,
  UpsertProposalInput,
} from "./session-types.ts";
import { SessionPhaseSchema } from "./workflow.ts";

export interface PairCollectionHookDeps {
  readonly sessions: PairSessionStore;
  readonly getPairStore: () => PairStore | null;
  readonly onMutate: (kind: PairMutationKind, session: PairSession) => void;
}

const AgreedMetadataSchema = z
  .object({
    task: PairAgreedTaskSchema.nullable().optional(),
    items: z.array(PairAgreedItemSchema).optional(),
    replace: z.boolean().optional(),
  })
  .strict();

const PairMetadataPatchSchema = z
  .object({
    phase: SessionPhaseSchema.optional(),
    agreed: AgreedMetadataSchema.optional(),
    proposals: z.array(UpsertProposalInputSchema).optional(),
    allowNewRound: z.boolean().optional(),
  })
  .passthrough();

function toUpsertPageInput(
  page: PluginCollectionPageInput,
  round?: number,
): UpsertPageInput {
  return {
    id: page.id,
    title: page.title,
    kind: page.kind,
    status: page.status,
    content: page.content,
    data: page.data,
    summary: page.summary,
    progressNote: page.progressNote || undefined,
    updated: page.updated,
    round,
  };
}

function mergeAgreedInput(
  existing: PairSession["agreed"],
  patch: z.output<typeof AgreedMetadataSchema>,
): CreateAgreedInput {
  const items = patch.items ?? existing.items;
  return {
    task: patch.task === undefined ? existing.task : (patch.task ?? undefined),
    items:
      patch.items && patch.replace === false
        ? [...existing.items, ...items]
        : items,
  };
}

function upsertProposals(
  deps: PairCollectionHookDeps,
  session: PairSession,
  proposals: readonly UpsertProposalInput[] = [],
): PairSession {
  let latest = session;
  for (const proposal of proposals) {
    const existed = latest.proposals.some((p) => p.id === proposal.id);
    latest = deps.sessions.upsertProposal(session.id, proposal).session;
    deps.onMutate(existed ? "proposal:updated" : "proposal:created", latest);
  }
  return latest;
}

function buildPlanExtras(
  deps: PairCollectionHookDeps,
  session: PairSession,
): Record<string, unknown> {
  const planUrl = `/s/${encodeURIComponent(session.id)}/plan`;
  const round = session.rounds.find((r) => r.number === session.round);
  if (round?.pages.some((p) => p.status !== "published")) {
    return { phase: "plan", planUrl, streaming: true };
  }
  const { bundle, handoffPrompt } = deps.sessions.buildPlanBundle(session.id);
  return { phase: "plan", planBundle: bundle, handoffPrompt, planUrl };
}

function buildMutationResult(
  deps: PairCollectionHookDeps,
  session: PairSession,
  enteredPlan: boolean,
): PluginCollectionMutationResult {
  const collection = deps.getPairStore()?.getCollection(session.id);
  return {
    collection: collection ?? undefined,
    href: `/s/${encodeURIComponent(session.id)}/agreed`,
    extra: enteredPlan
      ? buildPlanExtras(deps, session)
      : { phase: session.phase },
  };
}

export function handlePairCreateCollection(
  deps: PairCollectionHookDeps,
  input: PluginCreateCollectionInput,
): PluginCollectionMutationResult {
  const meta = PairMetadataPatchSchema.parse(input.metadata ?? {});
  const round = input.round ?? 1;
  const phase = meta.phase ?? "iterate";
  if (phase === "plan") {
    assertPagesReadyForPlan({
      pages: input.pages ?? [],
      round,
      currentPhase: "iterate",
    });
  }
  const created = deps.sessions.createSession({
    id: input.id ?? `ses-${randomUUID().slice(0, 10)}`,
    title: input.title,
    namespace: input.namespace,
    round,
    phase,
    lease: input.lease,
    agreed: meta.agreed && {
      task: meta.agreed.task ?? undefined,
      items: meta.agreed.items,
    },
    pages: input.pages?.map((page) => toUpsertPageInput(page)),
  });
  deps.onMutate("session:created", created);
  const session = upsertProposals(deps, created, meta.proposals);
  return buildMutationResult(deps, session, phase === "plan");
}

function applyMeta(
  deps: PairCollectionHookDeps,
  session: PairSession,
  { title, archived, lease }: PluginUpdateCollectionInput,
): PairSession {
  return title === undefined && archived === undefined && lease === undefined
    ? session
    : deps.sessions.updateSessionMeta(session.id, { title, archived, lease });
}

function applyPages(
  deps: PairCollectionHookDeps,
  session: PairSession,
  { round = session.round, pages }: PluginUpdateCollectionInput,
): PairSession {
  if (round > session.round) {
    const next = deps.sessions.createRound(session.id, {
      number: round,
      pages: pages?.map((page) => toUpsertPageInput(page)),
    });
    deps.onMutate("round:created", next);
    return next;
  }
  if (!pages) return session;
  let latest = session;
  for (const page of pages) {
    latest = deps.sessions.upsertPage(
      session.id,
      toUpsertPageInput(page, round),
    );
  }
  deps.onMutate("page:upserted", latest);
  return latest;
}

export function handlePairUpdateCollection(
  deps: PairCollectionHookDeps,
  input: PluginUpdateCollectionInput,
): PluginCollectionMutationResult {
  const existing = deps.sessions.getSession(input.collectionId);
  if (!existing) throw new Error(`Session "${input.collectionId}" not found.`);
  const meta = PairMetadataPatchSchema.parse(input.metadata ?? {});
  assertCanAdvanceRound({
    pairStore: deps.getPairStore(),
    session: existing,
    nextRound: input.round,
    allowNewRound: meta.allowNewRound,
  });
  if ((meta.phase ?? existing.phase) === "plan") {
    assertPagesReadyForPlan({
      pages: mergeCandidatePages(existing, input),
      round: input.round ?? existing.round,
      currentPhase: existing.phase,
    });
  }
  assertAgentProposalsAllowed(existing, meta.proposals);

  let session = applyPages(deps, applyMeta(deps, existing, input), input);
  if (meta.agreed) {
    session = deps.sessions.updateAgreed(
      session.id,
      mergeAgreedInput(session.agreed, meta.agreed),
    );
    deps.onMutate("agreed:updated", session);
  }
  session = upsertProposals(deps, session, meta.proposals);
  if (meta.phase) {
    session = deps.sessions.updatePhase(session.id, {
      phase: meta.phase,
      round: input.round,
    });
    deps.onMutate("phase:updated", session);
  }
  return buildMutationResult(deps, session, meta.phase === "plan");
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
  return reason
    ? { allowed: false, statusCode: 409, reason }
    : { allowed: true };
}

/** Send opens the next round, unless the current one is still empty. */
export function handlePairFeedbackSubmitted(
  deps: PairCollectionHookDeps,
  { batch, collection }: PluginFeedbackSubmittedInput,
): void {
  if (batch.intent && WORK_ONLY_SUBMISSION_INTENTS.has(batch.intent)) return;
  const session = deps.sessions.getSession(collection.id);
  const round = session?.rounds.find((r) => r.number === session.round);
  if (!session || !round || round.pages.length === 0) return;
  const next = deps.sessions.createRound(
    session.id,
    { number: session.round + 1 },
    { preserveContentUpdatedAt: true },
  );
  deps.onMutate("round:created", next);
}

function assertCanPublishPage(
  deps: PairCollectionHookDeps,
  session: PairSession,
  input: PluginUpsertCollectionPageInput,
): void {
  assertCanAdvanceRound({
    pairStore: deps.getPairStore(),
    session,
    nextRound: input.round,
  });
  const target = input.round ?? session.round;
  const round = session.rounds.find((r) => r.number === target);
  if ((round?.phase ?? session.phase) !== "plan") return;
  const openDecisionCount = countOpenDecisions(input.content, input.kind);
  if (openDecisionCount > 0) {
    throw new PlanSnapshotError({
      message: `Cannot publish page "${input.pageId}" into "plan" phase: ${openDecisionCount} open decision control(s) remain.`,
      openDecisionCount,
      phase: session.phase,
    });
  }
}

export function handlePairUpsertCollectionPage(
  deps: PairCollectionHookDeps,
  input: PluginUpsertCollectionPageInput,
): PluginCollectionPageResult {
  const { collectionId, pageId } = input;
  const existing = deps.sessions.getSession(collectionId);
  if (existing) assertCanPublishPage(deps, existing, input);
  const updated = deps.sessions.upsertPage(collectionId, {
    id: pageId,
    title: input.title,
    kind: input.kind,
    content: input.content,
    data: input.data,
    summary: input.summary,
    status: input.status,
    round: input.round,
    artifactId: input.artifactId,
  });
  deps.onMutate("page:upserted", updated);
  const page = updated.rounds
    .find((r) => r.number === (input.round ?? updated.round))
    ?.pages.find((p) => p.id === pageId);
  return {
    href: `/s/${encodeURIComponent(collectionId)}/p/${encodeURIComponent(pageId)}`,
    round: updated.round,
    ...(page?.artifactId ? { artifactId: page.artifactId } : {}),
    ...(page?.revision === undefined ? {} : { revision: page.revision }),
  };
}
