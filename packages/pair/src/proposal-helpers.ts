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
  ProposalActionInput,
  UpsertProposalInput,
  WorkItemPlace,
} from "./session-types.ts";
import {
  buildUpdatedProposalSteps,
  mapActionToProposalState,
  maxSeenPageRevision,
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
    if (p.result) entry.result = p.result;
    if (p.threadId) entry.threadId = p.threadId;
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

function resolveAgentEditableFields(
  existing: PairProposal,
  input: ReturnType<typeof UpsertProposalInputSchema.parse>,
): Pick<PairProposal, "title" | "delivers" | "recommend"> {
  if (existing.origin === "reviewer") {
    return {
      title: existing.title,
      delivers: existing.delivers,
      recommend: existing.recommend,
    };
  }
  return {
    title: input.title ?? existing.title,
    delivers: input.delivers ?? existing.delivers,
    recommend: input.recommend ?? existing.recommend,
  };
}

export function mergeAgentUpsertProposal(options: {
  readonly existing: PairProposal;
  readonly rawInput: UpsertProposalInput;
  readonly timestamp: string;
}): PairProposal {
  const { existing, timestamp } = options;
  const input = UpsertProposalInputSchema.parse(options.rawInput);
  assertAgentProposalMutationAllowed(existing, input);
  return PairProposalSchema.parse({
    ...existing,
    ...resolveAgentEditableFields(existing, input),
    steps:
      input.steps === undefined ? existing.steps : normalizeSteps(input.steps),
    planItFirst: input.planItFirst ?? existing.planItFirst,
    state: input.state ?? existing.state,
    result: input.result ?? existing.result,
    threadId: input.threadId ?? existing.threadId,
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

const MAX_SESSION_NOTIFICATIONS = 50;

export function proposalGroupKey(proposalId: string): string {
  return `proposal:${proposalId}`;
}

export function roundReadyGroupKey(roundNumber: number): string {
  return `round:${roundNumber}`;
}

export function roundReadyNotificationId(
  sessionId: string,
  roundNumber: number,
): string {
  return `round-ready-r${roundNumber}-${sessionId.slice(0, 96)}`;
}

const PROPOSAL_STATE_LABELS: Readonly<Record<PairProposalState, string>> = {
  open: "Proposed",
  here: "Started",
  sub: "Started",
  agent: "Started",
  done: "Done",
  declined: "Declined",
};

const PROPOSAL_NOTIFICATION_MODES = {
  proposed: {
    prefix: "Proposal",
    category: "proposal",
    attention: "review",
    statusLabel: "Proposed",
  },
  done: {
    prefix: "Done",
    category: "work-done",
    attention: "quiet",
    statusLabel: "Done",
  },
} as const;

function buildProposalNotification(options: {
  readonly sessionId: string;
  readonly proposal: PairProposal;
  readonly id: string;
  readonly timestamp: string;
  readonly mode: "proposed" | "done";
  readonly unread: boolean;
}): PairSessionNotification {
  const { sessionId, proposal, id, timestamp, mode, unread } = options;
  const meta = PROPOSAL_NOTIFICATION_MODES[mode];
  const workHref = `/s/${sessionId}/work`;
  const summary =
    mode === "done"
      ? proposal.result?.trim() || proposal.delivers || proposal.title
      : proposal.delivers || proposal.title;
  return {
    id,
    title: `${meta.prefix}: ${proposal.title}`,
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

function isLiveProposalNotification(
  notif: PairSessionNotification,
  groupKey: string,
): boolean {
  return (
    notif.groupKey === groupKey &&
    (notif.attention === "review" || notif.unread)
  );
}

function settleProposalGroup(options: {
  readonly notifications: readonly PairSessionNotification[];
  readonly proposal: PairProposal;
}): {
  readonly notifications: PairSessionNotification[];
  readonly settledIds: string[];
} {
  const { notifications, proposal } = options;
  const groupKey = proposalGroupKey(proposal.id);
  const statusLabel = PROPOSAL_STATE_LABELS[proposal.state];
  const settledIds: string[] = [];
  const next: PairSessionNotification[] = [];
  for (const n of notifications) {
    if (!isLiveProposalNotification(n, groupKey)) {
      next.push(n);
      continue;
    }
    settledIds.push(n.id);
    next.push({
      ...n,
      attention: "quiet",
      statusLabel,
      threadId: proposal.threadId ?? n.threadId,
      unread: false,
    });
  }
  return { notifications: next, settledIds };
}

function refreshOpenProposalGroup(options: {
  readonly notifications: readonly PairSessionNotification[];
  readonly proposal: PairProposal;
}): {
  readonly notifications: PairSessionNotification[];
  readonly updatedIds: string[];
} {
  const { notifications, proposal } = options;
  const groupKey = proposalGroupKey(proposal.id);
  const updatedIds: string[] = [];
  const next: PairSessionNotification[] = [];
  for (const n of notifications) {
    if (n.groupKey !== groupKey || n.attention !== "review") {
      next.push(n);
      continue;
    }
    updatedIds.push(n.id);
    next.push({
      ...n,
      title: `Proposal: ${proposal.title}`,
      summary: proposal.delivers || proposal.title,
      threadId: proposal.threadId ?? n.threadId,
    });
  }
  return { notifications: next, updatedIds };
}

function buildTransitionFollowUpNotification(options: {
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
    const refreshed = refreshOpenProposalGroup({
      notifications: session.notifications,
      proposal: next,
    });
    return {
      notifications: refreshed.notifications,
      notificationIds: refreshed.updatedIds,
    };
  }
  const settled = settleProposalGroup({
    notifications: session.notifications,
    proposal: next,
  });
  const followUp = buildTransitionFollowUpNotification({
    sessionId: session.id,
    previous,
    next,
    notificationId,
    timestamp,
    byAgent,
  });
  const createdList = followUp ? [followUp] : [];
  return {
    notifications: [...createdList, ...settled.notifications].slice(
      0,
      MAX_SESSION_NOTIFICATIONS,
    ),
    notificationIds: [...settled.settledIds, ...createdList.map((n) => n.id)],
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
  const id = roundReadyNotificationId(session.id, targetRound);
  if (session.notifications.some((n) => n.id === id)) {
    return { notifications: session.notifications };
  }
  const firstPage =
    nextRound.pages.find((p) => p.updated) ?? nextRound.pages[0];
  if (!firstPage) return { notifications: session.notifications };
  const summary = nextRound.pages.map((p) => p.title).join(" · ");
  const notif: PairSessionNotification = {
    id,
    title: `Round ${targetRound} is ready`,
    summary: summary || firstPage.title,
    category: "round-ready",
    attention: "review",
    groupKey: roundReadyGroupKey(targetRound),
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

function areRoundUpdatedPagesSeen(
  seenPages: PairSession["seenPages"],
  round: PairRound,
): boolean {
  const publishedUpdated = round.pages.filter(
    (p) => p.status === "published" && p.updated,
  );
  const pagesToCheck =
    publishedUpdated.length > 0
      ? publishedUpdated
      : round.pages.filter((p) => p.status === "published");
  return pagesToCheck.every(
    (page) => maxSeenPageRevision(seenPages, page.id) >= (page.revision ?? 1),
  );
}

function parseRoundNumberFromGroupKey(
  groupKey: string | undefined,
): number | null {
  if (!groupKey?.startsWith("round:")) return null;
  const parsed = Number(groupKey.slice("round:".length));
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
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
    if (
      notif.category !== "round-ready" ||
      (notif.attention !== "review" && !notif.unread)
    ) {
      return notif;
    }
    const roundNum = parseRoundNumberFromGroupKey(notif.groupKey);
    const round =
      roundNum === null
        ? undefined
        : session.rounds.find((r) => r.number === roundNum);
    if (!round || !areRoundUpdatedPagesSeen(nextSeenPages, round)) {
      return notif;
    }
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
