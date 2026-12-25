import {
  CreateWorkItemInputSchema,
  PairProposalSchema,
  ProposalActionInputSchema,
  UpsertProposalInputSchema,
} from "./session-types.ts";
import type {
  CreateWorkItemInput,
  PairProposal,
  PairProposalRecommend,
  PairProposalState,
  PairSession,
  ProposalActionInput,
  UpsertProposalInput,
  WorkItemPlace,
} from "./session-types.ts";
import {
  buildUpdatedProposalSteps,
  mapActionToProposalState,
  normalizeSteps,
} from "./session-helpers.ts";

export class ReviewerProposalError extends Error {
  readonly statusCode = 409;

  constructor(message: string) {
    super(message);
    this.name = "ReviewerProposalError";
  }
}

export function recommendFromWorkPlace(
  place: WorkItemPlace,
): PairProposalRecommend {
  if (place === "sub") return "sub-session";
  if (place === "agent") return "new-agent";
  return "here";
}

export function buildSyncedProposalsMetadata(
  proposals: readonly PairProposal[],
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const p of proposals) {
    if (p.savedDraft) continue;
    const entry: Record<string, unknown> = {
      id: p.id,
      title: p.title,
      delivers: p.delivers,
      state: p.state,
      recommend: p.recommend,
      planItFirst: p.planItFirst,
      origin: p.origin,
      steps: p.steps,
    };
    if (p.startedWords) entry.startedWords = p.startedWords;
    if (p.images.length > 0) entry.images = p.images;
    out.push(entry);
  }
  return out;
}

function changesReviewerOwnedFields(
  existing: PairProposal,
  input: ReturnType<typeof UpsertProposalInputSchema.parse>,
): boolean {
  if (input.title !== undefined && input.title !== existing.title) return true;
  if (input.delivers !== undefined && input.delivers !== existing.delivers) {
    return true;
  }
  if (input.recommend !== undefined && input.recommend !== existing.recommend) {
    return true;
  }
  return (
    input.state !== undefined &&
    input.state !== existing.state &&
    input.state !== "done"
  );
}

export function assertAgentProposalMutationAllowed(
  existing: PairProposal,
  rawInput: UpsertProposalInput,
): void {
  if (existing.origin !== "reviewer") return;
  const input = UpsertProposalInputSchema.parse(rawInput);
  if (existing.savedDraft || changesReviewerOwnedFields(existing, input)) {
    throw new ReviewerProposalError(
      `The reviewer wrote proposal "${existing.id}", so an agent cannot revise, overwrite, or decline it.`,
    );
  }
}

export function assertAgentProposalsAllowed(
  session: PairSession,
  proposals: readonly UpsertProposalInput[] | undefined,
): void {
  if (!proposals || proposals.length === 0) return;
  for (const incoming of proposals) {
    if (!incoming.id) continue;
    const existing = session.proposals.find((p) => p.id === incoming.id);
    if (existing) {
      assertAgentProposalMutationAllowed(existing, incoming);
    }
  }
}

export function buildReviewerWorkItemProposal(options: {
  readonly id: string;
  readonly rawInput: CreateWorkItemInput;
  readonly timestamp: string;
}): PairProposal {
  const input = CreateWorkItemInputSchema.parse(options.rawInput);
  const isStart = input.mode === "start";
  const words = input.delivers || input.title;
  return PairProposalSchema.parse({
    id: options.id,
    title: input.title,
    delivers: input.delivers,
    steps: [],
    recommend: recommendFromWorkPlace(input.place),
    planItFirst: input.planItFirst,
    state: isStart ? input.place : "open",
    origin: "reviewer",
    savedDraft: !isStart,
    images: input.images,
    ...(isStart ? { startedWords: words } : {}),
    createdAt: options.timestamp,
    updatedAt: options.timestamp,
  });
}

export function assertCanDeleteSavedWorkItem(proposal: PairProposal): void {
  if (proposal.origin !== "reviewer" || !proposal.savedDraft) {
    throw new ReviewerProposalError(
      `Proposal "${proposal.id}" cannot be deleted because it is not a saved reviewer draft.`,
    );
  }
}

export function mergeAgentUpsertProposal(options: {
  readonly existing: PairProposal;
  readonly rawInput: UpsertProposalInput;
  readonly timestamp: string;
}): PairProposal {
  const { existing, timestamp } = options;
  const input = UpsertProposalInputSchema.parse(options.rawInput);
  assertAgentProposalMutationAllowed(existing, input);
  const keepReviewer = existing.origin === "reviewer";
  return PairProposalSchema.parse({
    ...existing,
    title: keepReviewer ? existing.title : (input.title ?? existing.title),
    delivers: keepReviewer
      ? existing.delivers
      : (input.delivers ?? existing.delivers),
    steps:
      input.steps === undefined ? existing.steps : normalizeSteps(input.steps),
    recommend: keepReviewer
      ? existing.recommend
      : (input.recommend ?? existing.recommend),
    planItFirst: input.planItFirst ?? existing.planItFirst,
    state: input.state ?? existing.state,
    updatedAt: timestamp,
  });
}

function isStartedProposalState(state: PairProposalState): boolean {
  return state === "here" || state === "sub" || state === "agent";
}

function resolveStartedWords(
  existing: PairProposal,
  starting: boolean,
): string | undefined {
  if (!starting || existing.origin !== "reviewer" || existing.startedWords) {
    return existing.startedWords;
  }
  return existing.delivers.trim() || existing.title;
}

export function buildProposalAfterAction(options: {
  readonly existing: PairProposal;
  readonly rawInput: ProposalActionInput;
  readonly timestamp: string;
}): PairProposal {
  const { existing, timestamp } = options;
  const input = ProposalActionInputSchema.parse(options.rawInput);
  const nextState = mapActionToProposalState(input.action, existing.state);
  const nextPlanItFirst =
    input.planItFirst ??
    (input.action === "toggle-plan"
      ? !existing.planItFirst
      : existing.planItFirst);
  const starting = isStartedProposalState(nextState);
  const startedWords = resolveStartedWords(existing, starting);
  return {
    ...existing,
    state: nextState,
    planItFirst: nextPlanItFirst,
    savedDraft: starting ? false : existing.savedDraft,
    ...(startedWords ? { startedWords } : {}),
    steps: buildUpdatedProposalSteps(existing.steps, nextState),
    updatedAt: timestamp,
  };
}
