import { maxSeenPageRevision } from "./session-rules.ts";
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
  PairRound,
  PairSession,
  PairSessionNotification,
  PairWorkStep,
  ProposalActionInput,
  UpsertProposalInput,
  WorkItemPlace,
} from "./session-types.ts";

export class ReviewerProposalError extends Error {
  readonly statusCode = 409;

  constructor(message: string) {
    super(message);
    this.name = "ReviewerProposalError";
  }
}

export function normalizeSteps(
  steps: readonly (string | PairWorkStep)[],
): PairWorkStep[] {
  return steps.map((step, index) =>
    typeof step === "string"
      ? { id: `step-${index + 1}`, label: step, status: "queued" }
      : {
          id: step.id ?? `step-${index + 1}`,
          label: step.label,
          status: step.status,
        },
  );
}

const WORK_PLACE_RECOMMEND: Readonly<
  Record<WorkItemPlace, PairProposalRecommend>
> = { here: "here", sub: "sub-session", agent: "new-agent" };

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
    if (p.result) entry.result = p.result;
    if (p.threadId) entry.threadId = p.threadId;
    if (p.images.length > 0) entry.images = p.images;
    out.push(entry);
  }
  return out;
}

function mutatesReviewerOwnedFields(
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

function assertAgentProposalMutationAllowed(
  existing: PairProposal,
  rawInput: UpsertProposalInput,
): void {
  if (existing.origin !== "reviewer") return;
  const input = UpsertProposalInputSchema.parse(rawInput);
  if (existing.savedDraft || mutatesReviewerOwnedFields(existing, input)) {
    throw new ReviewerProposalError(
      `The reviewer wrote proposal "${existing.id}", so an agent cannot revise, overwrite, or decline it.`,
    );
  }
}

export function assertAgentProposalsAllowed(
  session: PairSession,
  proposals: readonly UpsertProposalInput[] | undefined,
): void {
  for (const incoming of proposals ?? []) {
    if (!incoming.id) continue;
    const existing = session.proposals.find((p) => p.id === incoming.id);
    if (existing) assertAgentProposalMutationAllowed(existing, incoming);
  }
}

export function buildReviewerWorkItemProposal(options: {
  readonly id: string;
  readonly rawInput: CreateWorkItemInput;
  readonly timestamp: string;
}): PairProposal {
  const input = CreateWorkItemInputSchema.parse(options.rawInput);
  const isStart = input.mode === "start";
  return PairProposalSchema.parse({
    id: options.id,
    title: input.title,
    delivers: input.delivers,
    steps: [],
    recommend: WORK_PLACE_RECOMMEND[input.place],
    planItFirst: input.planItFirst,
    state: isStart ? input.place : "open",
    origin: "reviewer",
    savedDraft: !isStart,
    images: input.images,
    ...(isStart ? { startedWords: input.delivers || input.title } : {}),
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
  const editable =
    existing.origin === "reviewer"
      ? {}
      : {
          title: input.title ?? existing.title,
          delivers: input.delivers ?? existing.delivers,
          recommend: input.recommend ?? existing.recommend,
        };
  return PairProposalSchema.parse({
    ...existing,
    ...editable,
    steps:
      input.steps === undefined ? existing.steps : normalizeSteps(input.steps),
    planItFirst: input.planItFirst ?? existing.planItFirst,
    state: input.state ?? existing.state,
    result: input.result ?? existing.result,
    threadId: input.threadId ?? existing.threadId,
    updatedAt: timestamp,
  });
}

function updateStepsForState(
  steps: readonly PairWorkStep[],
  nextState: PairProposalState,
): PairWorkStep[] {
  if (nextState === "done") return steps.map((step) => ({ ...step }));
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

function mapActionToState(
  action: ProposalActionInput["action"],
  current: PairProposalState,
): PairProposalState {
  if (!action || action === "toggle-plan") return current;
  if (action === "decline") return "declined";
  return action === "undo" ? "open" : action;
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
  const { action, planItFirst } = ProposalActionInputSchema.parse(
    options.rawInput,
  );
  const nextState = mapActionToState(action, existing.state);
  const starting =
    nextState === "here" || nextState === "sub" || nextState === "agent";
  const startedWords = resolveStartedWords(existing, starting);
  return {
    ...existing,
    state: nextState,
    planItFirst:
      planItFirst ??
      (action === "toggle-plan" ? !existing.planItFirst : existing.planItFirst),
    savedDraft: starting ? false : existing.savedDraft,
    ...(startedWords ? { startedWords } : {}),
    steps: updateStepsForState(existing.steps, nextState),
    updatedAt: timestamp,
  };
}

// ---- Session notification reconciliation ----

const MAX_SESSION_NOTIFICATIONS = 50;

export function proposalGroupKey(proposalId: string): string {
  return `proposal:${proposalId}`;
}

const PROPOSAL_STATE_LABELS: Readonly<Record<PairProposalState, string>> = {
  open: "Proposed",
  here: "Started",
  sub: "Started",
  agent: "Started",
  done: "Done",
  declined: "Declined",
};

const PROPOSAL_NOTIF_META = {
  proposed: {
    prefix: "",
    category: "proposal" as const,
    attention: "review" as const,
    statusLabel: "Proposed",
  },
  done: {
    prefix: "Done: ",
    category: "work-done" as const,
    attention: "quiet" as const,
    statusLabel: "Done",
  },
};

function buildProposalNotification(options: {
  readonly sessionId: string;
  readonly proposal: PairProposal;
  readonly id: string;
  readonly timestamp: string;
  readonly mode: "proposed" | "done";
  readonly unread: boolean;
}): PairSessionNotification {
  const { sessionId, proposal, id, timestamp, mode, unread } = options;
  const meta = PROPOSAL_NOTIF_META[mode];
  const workHref = `/s/${sessionId}/work`;
  const summary =
    mode === "done"
      ? proposal.result?.trim() || proposal.delivers || proposal.title
      : proposal.delivers || proposal.title;
  return {
    id,
    title: `${meta.prefix}${proposal.title}`,
    summary,
    category: meta.category,
    attention: meta.attention,
    groupKey: proposalGroupKey(proposal.id),
    ...(proposal.threadId ? { threadId: proposal.threadId } : {}),
    statusLabel: meta.statusLabel,
    href: `${workHref}#proposal=${encodeURIComponent(proposal.id)}`,
    fallbackHref: workHref,
    unread,
    createdAt: timestamp,
  };
}

function buildFollowUpProposalNotification(options: {
  readonly sessionId: string;
  readonly previous: PairProposal;
  readonly next: PairProposal;
  readonly notificationId?: string;
  readonly timestamp: string;
  readonly byAgent: boolean;
}): PairSessionNotification | null {
  const { sessionId, previous, next, notificationId, timestamp, byAgent } =
    options;
  if (!notificationId) return null;
  if (previous.state !== "done" && next.state === "done") {
    return buildProposalNotification({
      sessionId,
      proposal: next,
      id: notificationId,
      timestamp,
      mode: "done",
      unread: false,
    });
  }
  if (
    previous.state === "declined" &&
    next.state === "open" &&
    next.origin === "agent"
  ) {
    return buildProposalNotification({
      sessionId,
      proposal: next,
      id: notificationId,
      timestamp,
      mode: "proposed",
      unread: byAgent,
    });
  }
  return null;
}

function mapProposalGroupNotifications(
  notifications: readonly PairSessionNotification[],
  groupKey: string,
  transform: (notif: PairSessionNotification) => PairSessionNotification | null,
): {
  readonly notifications: PairSessionNotification[];
  readonly changedIds: string[];
} {
  const changedIds: string[] = [];
  const next = notifications.map((notif) => {
    if (notif.groupKey !== groupKey) return notif;
    const updated = transform(notif);
    if (!updated) return notif;
    changedIds.push(notif.id);
    return updated;
  });
  return { notifications: next, changedIds };
}

export function reconcileProposalNotifications(options: {
  readonly session: PairSession;
  readonly previous?: PairProposal;
  readonly next: PairProposal;
  readonly notificationId?: string;
  readonly timestamp: string;
  readonly byAgent: boolean;
}): {
  readonly notifications: PairSessionNotification[];
  readonly notificationIds: string[];
} {
  const { session, previous, next, notificationId, timestamp, byAgent } =
    options;
  const groupKey = proposalGroupKey(next.id);
  if (!previous) {
    if (next.origin !== "agent" || next.state !== "open" || !notificationId) {
      return { notifications: session.notifications, notificationIds: [] };
    }
    const created = buildProposalNotification({
      sessionId: session.id,
      proposal: next,
      id: notificationId,
      timestamp,
      mode: "proposed",
      unread: true,
    });
    return {
      notifications: [created, ...session.notifications].slice(
        0,
        MAX_SESSION_NOTIFICATIONS,
      ),
      notificationIds: [created.id],
    };
  }
  if (previous.state === "open" && next.state === "open") {
    const refreshed = mapProposalGroupNotifications(
      session.notifications,
      groupKey,
      (n) =>
        n.attention === "review"
          ? {
              ...n,
              title: next.title,
              summary: next.delivers || next.title,
              threadId: next.threadId ?? n.threadId,
            }
          : null,
    );
    return {
      notifications: refreshed.notifications,
      notificationIds: refreshed.changedIds,
    };
  }
  const statusLabel = PROPOSAL_STATE_LABELS[next.state];
  const settled = mapProposalGroupNotifications(
    session.notifications,
    groupKey,
    (n) =>
      n.attention === "review" || n.unread
        ? {
            ...n,
            attention: "quiet",
            statusLabel,
            threadId: next.threadId ?? n.threadId,
            unread: false,
          }
        : null,
  );
  const followUp = buildFollowUpProposalNotification({
    sessionId: session.id,
    previous,
    next,
    notificationId,
    timestamp,
    byAgent,
  });
  const list = followUp
    ? [followUp, ...settled.notifications]
    : settled.notifications;
  const ids = followUp
    ? [...settled.changedIds, followUp.id]
    : settled.changedIds;
  return {
    notifications: list.slice(0, MAX_SESSION_NOTIFICATIONS),
    notificationIds: ids,
  };
}

function isRoundAllPublished(round: PairRound | undefined): boolean {
  return (
    round !== undefined &&
    round.pages.length > 0 &&
    round.pages.every((page) => page.status === "published")
  );
}

export function reconcileRoundReadyNotification(options: {
  readonly session: PairSession;
  readonly nextRounds: readonly PairRound[];
  readonly targetRound: number;
  readonly timestamp: string;
}): {
  readonly notifications: PairSessionNotification[];
  readonly createdId?: string;
} {
  const { session, nextRounds, targetRound, timestamp } = options;
  const prevRound = session.rounds.find((r) => r.number === targetRound);
  const nextRound = nextRounds.find((r) => r.number === targetRound);
  if (isRoundAllPublished(prevRound) || !isRoundAllPublished(nextRound)) {
    return { notifications: session.notifications };
  }
  if (!nextRound) return { notifications: session.notifications };
  const id = `round-ready-r${targetRound}-${session.id.slice(0, 96)}`;
  const firstPage =
    nextRound.pages.find((p) => p.updated) ?? nextRound.pages[0];
  if (!firstPage || session.notifications.some((n) => n.id === id)) {
    return { notifications: session.notifications };
  }
  const notif: PairSessionNotification = {
    id,
    title: `Round ${targetRound} is ready`,
    summary: nextRound.pages.map((p) => p.title).join(" · ") || firstPage.title,
    category: "round-ready",
    groupKey: `round:${targetRound}`,
    statusLabel: "Ready",
    href: `/s/${session.id}/p/${encodeURIComponent(firstPage.id)}`,
    fallbackHref: `/s/${session.id}/agreed`,
    unread: true,
    createdAt: timestamp,
  };
  return {
    notifications: [notif, ...session.notifications].slice(
      0,
      MAX_SESSION_NOTIFICATIONS,
    ),
    createdId: notif.id,
  };
}

function shouldSettleRoundNotif(
  session: PairSession,
  notif: PairSessionNotification,
  nextSeenPages: PairSession["seenPages"],
): boolean {
  if (
    notif.category !== "round-ready" ||
    (notif.attention !== "review" && !notif.unread) ||
    !notif.groupKey?.startsWith("round:")
  ) {
    return false;
  }
  const roundNum = Number(notif.groupKey.slice("round:".length));
  const round =
    Number.isInteger(roundNum) && roundNum > 0
      ? session.rounds.find((r) => r.number === roundNum)
      : undefined;
  if (!round) return false;
  const published = round.pages.filter((p) => p.status === "published");
  const updated = published.filter((p) => p.updated);
  const toCheck = updated.length > 0 ? updated : published;
  return toCheck.some(
    (page) =>
      maxSeenPageRevision(nextSeenPages, page.id) >= (page.revision ?? 1),
  );
}

export function settleSeenRoundNotifications(
  session: PairSession,
  nextSeenPages: PairSession["seenPages"],
): {
  readonly notifications: PairSessionNotification[];
  readonly settledIds: string[];
} {
  const settledIds: string[] = [];
  const notifications = session.notifications.map((notif) => {
    if (!shouldSettleRoundNotif(session, notif, nextSeenPages)) return notif;
    settledIds.push(notif.id);
    return {
      ...notif,
      attention: "quiet" as const,
      statusLabel: "Seen",
      unread: false,
    };
  });
  return { notifications, settledIds };
}
