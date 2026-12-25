import {
  ReviewerProposalError,
  assertCanDeleteSavedWorkItem,
  buildProposalAfterAction,
  buildReviewerWorkItemProposal,
  mergeAgentUpsertProposal,
} from "./proposal-helpers.ts";
import { normalizeSteps } from "./session-helpers.ts";
import {
  CreateProposalInputSchema,
  PairProposalSchema,
  UpsertProposalInputSchema,
} from "./session-types.ts";
import type {
  PairProposal,
  PairSession,
  PairSessionNotification,
} from "./session-types.ts";
import { assertSafeSessionId, changed, unchanged } from "./state-events.ts";
import type {
  PairStateEvent,
  PairStateTransitionResult,
  TransitionTable,
} from "./state-events.ts";

function withProposal(
  session: PairSession,
  proposal: PairProposal,
  timestamp: string,
): PairStateTransitionResult {
  const exists = session.proposals.some((p) => p.id === proposal.id);
  const proposals = exists
    ? session.proposals.map((p) => (p.id === proposal.id ? proposal : p))
    : [...session.proposals, proposal];
  return {
    ...changed(session, { proposals, updatedAt: timestamp }, { kind: "work" }),
    proposal,
  };
}

function requireProposal(session: PairSession, id: string): PairProposal {
  const existing = session.proposals.find((p) => p.id === id);
  if (!existing) {
    throw new Error(`Proposal "${id}" not found in session "${session.id}".`);
  }
  return existing;
}

function applyCreateProposal(
  session: PairSession,
  event: PairStateEvent<"create_proposal">,
): PairStateTransitionResult {
  const { timestamp } = event;
  const input = CreateProposalInputSchema.parse(event.input);
  const proposal = PairProposalSchema.parse({
    ...input,
    id: assertSafeSessionId(event.id, "proposalId"),
    steps: normalizeSteps(input.steps),
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const notif: PairSessionNotification = {
    id: event.notificationId,
    title: `Proposal: ${proposal.title}`,
    summary: proposal.delivers,
    category: "proposal",
    href: `/s/${session.id}/work#proposal=${encodeURIComponent(proposal.id)}`,
    fallbackHref: `/s/${session.id}/work`,
    unread: true,
    createdAt: timestamp,
  };
  return {
    ...changed(
      session,
      {
        proposals: [...session.proposals, proposal],
        notifications: [notif, ...session.notifications].slice(0, 50),
        updatedAt: timestamp,
      },
      { kind: "work", notificationId: notif.id },
    ),
    proposal,
  };
}

function applyUpsertProposal(
  session: PairSession,
  event: PairStateEvent<"upsert_proposal">,
): PairStateTransitionResult {
  const { timestamp } = event;
  const input = UpsertProposalInputSchema.parse(event.input);
  const existing = session.proposals.find((p) => p.id === input.id);
  if (existing) {
    return withProposal(
      session,
      mergeAgentUpsertProposal({ existing, rawInput: input, timestamp }),
      timestamp,
    );
  }
  return applyCreateProposal(session, {
    type: "create_proposal",
    input,
    id: input.id ?? event.idIfCreated,
    notificationId: event.notificationIdIfCreated,
    timestamp,
  });
}

function applyCreateWorkItem(
  session: PairSession,
  event: PairStateEvent<"create_work_item">,
): PairStateTransitionResult {
  const { timestamp } = event;
  const id = assertSafeSessionId(event.id, "proposalId");
  if (session.proposals.some((p) => p.id === id)) {
    throw new ReviewerProposalError(
      `Session "${session.id}" already has work item "${id}".`,
    );
  }
  return withProposal(
    session,
    buildReviewerWorkItemProposal({ id, rawInput: event.input, timestamp }),
    timestamp,
  );
}

function applyDeleteSavedWorkItem(
  session: PairSession,
  { proposalId, timestamp }: PairStateEvent<"delete_saved_work_item">,
): PairStateTransitionResult {
  assertCanDeleteSavedWorkItem(requireProposal(session, proposalId));
  return changed(
    session,
    {
      proposals: session.proposals.filter((p) => p.id !== proposalId),
      updatedAt: timestamp,
    },
    { kind: "work" },
  );
}

function applyProposalActionTransition(
  session: PairSession,
  { proposalId, input, timestamp }: PairStateEvent<"apply_proposal_action">,
): PairStateTransitionResult {
  const existing = requireProposal(session, proposalId);
  return withProposal(
    session,
    buildProposalAfterAction({ existing, rawInput: input, timestamp }),
    timestamp,
  );
}

function applyMarkNotificationRead(
  session: PairSession,
  { notificationId }: PairStateEvent<"mark_notification_read">,
): PairStateTransitionResult {
  if (!session.notifications.some((n) => n.id === notificationId)) {
    return unchanged(session);
  }
  const notifications = session.notifications.map((n) =>
    n.id === notificationId ? { ...n, unread: false } : n,
  );
  return changed(
    session,
    { notifications },
    { kind: "notification", notificationId },
  );
}

export const PROPOSAL_TRANSITIONS: TransitionTable<
  | "create_proposal"
  | "upsert_proposal"
  | "create_work_item"
  | "delete_saved_work_item"
  | "apply_proposal_action"
  | "mark_notification_read"
> = {
  create_proposal: applyCreateProposal,
  upsert_proposal: applyUpsertProposal,
  create_work_item: applyCreateWorkItem,
  delete_saved_work_item: applyDeleteSavedWorkItem,
  apply_proposal_action: applyProposalActionTransition,
  mark_notification_read: applyMarkNotificationRead,
};
