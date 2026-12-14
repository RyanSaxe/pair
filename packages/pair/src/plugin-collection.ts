import type {
  PluginCollectionMutationResult,
  PluginCollectionPageInput,
  PluginCollectionPageResult,
  PluginCreateCollectionInput,
  PluginUpdateCollectionInput,
  PluginUpsertCollectionPageInput,
} from "@ryansaxe/pair-protocol";
import type { PairStore } from "@ryansaxe/pair-server";
import { z } from "zod";
import { PlanSnapshotError, countRoundOpenDecisions } from "./session-store.ts";
import type { PairSessionStore } from "./session-store.ts";
import {
  CreateProposalInputSchema,
  PairAgreedItemSchema,
  PairAgreedTaskSchema,
} from "./session-types.ts";
import type {
  CreateAgreedInput,
  CreateProposalInput,
  PairSession,
  UpsertPageInput,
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

export type PairCollectionMutationKind =
  | "session:created"
  | "agreed:updated"
  | "round:created"
  | "page:upserted"
  | "phase:updated"
  | "proposal:created"
  | "proposal:updated";

const AgreedMetadataSchema = z
  .object({
    task: PairAgreedTaskSchema.nullable().optional(),
    items: z.array(PairAgreedItemSchema).optional(),
    replace: z.boolean().optional(),
  })
  .strict();

const ProposalListMetadataSchema = z.array(CreateProposalInputSchema);

const PairMetadataPatchSchema = z
  .object({
    phase: SessionPhaseSchema.optional(),
    agreed: AgreedMetadataSchema.optional(),
    proposals: ProposalListMetadataSchema.optional(),
  })
  .passthrough();

function toUpsertPageInputs(
  pages: readonly PluginCollectionPageInput[] | undefined,
  round?: number,
): UpsertPageInput[] {
  if (!pages) return [];
  return pages.map((page) => ({
    id: page.id,
    title: page.title,
    kind: page.kind ?? "html",
    status: page.status ?? "published",
    content: page.content ?? "",
    ...(page.progressNote ? { progressNote: page.progressNote } : {}),
    ...(page.updated === undefined ? {} : { updated: page.updated }),
    ...(round === undefined ? {} : { round }),
  }));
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

function assertPlanTransitionAllowed(
  session: PairSession,
  targetRoundNum: number,
): void {
  const targetRound = session.rounds.find((r) => r.number === targetRoundNum);
  const published = (targetRound?.pages ?? []).filter(
    (p) => p.status === "published" && p.content.trim().length > 0,
  );
  if (published.length === 0) {
    throw new PlanSnapshotError({
      message: `Cannot enter "plan" phase: Round ${targetRoundNum} has no published pages.`,
      statusCode: 409,
      openDecisionCount: 0,
      phase: session.phase,
    });
  }
  const openDecisionCount = targetRound
    ? countRoundOpenDecisions(targetRound)
    : 0;
  if (openDecisionCount > 0) {
    throw new PlanSnapshotError({
      message: `Cannot enter "plan" phase: ${openDecisionCount} open decision control(s) remain in Round ${targetRoundNum}. Remove all open Decision or data-choice controls before entering plan phase.`,
      statusCode: 409,
      openDecisionCount,
      phase: session.phase,
    });
  }
}

function parsePairMetadata(
  raw: Record<string, unknown> | undefined,
): z.output<typeof PairMetadataPatchSchema> {
  return raw ? PairMetadataPatchSchema.parse(raw) : {};
}

function upsertProposalsOnSession(
  deps: PairCollectionHookDeps,
  session: PairSession,
  proposals: readonly CreateProposalInput[] | undefined,
): PairSession {
  if (!proposals || proposals.length === 0) return session;
  let latest = session;
  for (const proposal of proposals) {
    const res = deps.sessions.upsertProposal(session.id, proposal);
    latest = res.session;
    deps.onMutate("proposal:updated", res.session);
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

export function handlePairCreateCollection(
  deps: PairCollectionHookDeps,
  input: PluginCreateCollectionInput,
): PluginCollectionMutationResult {
  const meta = parsePairMetadata(input.metadata);
  let session = deps.sessions.createSession({
    id: input.id,
    title: input.title,
    namespace: input.namespace ?? "pair",
    phase: meta.phase ?? "iterate",
    lease: input.lease ?? null,
    agreed: extractInitialAgreed(meta.agreed),
    pages: toUpsertPageInputs(input.pages),
  });
  deps.onMutate("session:created", session);
  session = upsertProposalsOnSession(deps, session, meta.proposals);
  return buildCollectionMutationResult(deps, session, { phase: session.phase });
}

function applyCollectionPagesUpdate(options: {
  readonly deps: PairCollectionHookDeps;
  readonly session: PairSession;
  readonly input: PluginUpdateCollectionInput;
}): PairSession {
  const { deps, input } = options;
  let session = options.session;
  const targetRound = input.round ?? session.round;
  if (input.round && input.round > session.round) {
    session = deps.sessions.createRound(session.id, {
      number: input.round,
      pages: toUpsertPageInputs(input.pages),
    });
    deps.onMutate("round:created", session);
    return session;
  }
  if (input.pages) {
    for (const page of toUpsertPageInputs(input.pages, targetRound)) {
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
  const targetRound = round ?? session.round;
  if (phase === "plan") {
    assertPlanTransitionAllowed(session, targetRound);
    const updated = deps.sessions.updatePhase(session.id, {
      phase: "plan",
      round,
    });
    deps.onMutate("phase:updated", updated);
    const plan = deps.sessions.buildPlanBundle(session.id);
    return {
      session: updated,
      extra: {
        phase: "plan",
        planBundle: plan.bundle,
        handoffPrompt: plan.handoffPrompt,
        planUrl: `/s/${encodeURIComponent(session.id)}/plan`,
      },
    };
  }
  const updated = deps.sessions.updatePhase(session.id, { phase, round });
  deps.onMutate("phase:updated", updated);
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

export function handlePairUpdateCollection(
  deps: PairCollectionHookDeps,
  input: PluginUpdateCollectionInput,
): PluginCollectionMutationResult {
  const existing = deps.sessions.getSession(input.collectionId);
  if (!existing) {
    throw new Error(`Session "${input.collectionId}" not found.`);
  }
  const meta = parsePairMetadata(input.metadata);

  let session = applySessionMetaPatch(deps, existing, input);
  if (meta.agreed) {
    session = deps.sessions.updateAgreed(
      session.id,
      mergeAgreedInput(session.agreed, meta.agreed),
    );
    deps.onMutate("agreed:updated", session);
  }

  session = applyCollectionPagesUpdate({ deps, session, input });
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

export function handlePairUpsertCollectionPage(
  deps: PairCollectionHookDeps,
  input: PluginUpsertCollectionPageInput,
): PluginCollectionPageResult {
  const updated = deps.sessions.upsertPage(input.collectionId, {
    id: input.pageId,
    title: input.title,
    kind: input.kind,
    content: input.content,
    status: input.status ?? "published",
    round: input.round,
    artifactId: input.artifactId,
  });
  deps.onMutate("page:upserted", updated);
  return {
    href: `/s/${encodeURIComponent(input.collectionId)}/p/${encodeURIComponent(input.pageId)}`,
    round: updated.round,
  };
}
