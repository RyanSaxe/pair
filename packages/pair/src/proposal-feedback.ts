import {
  resolveConfigDir,
  updateTargetStatus,
  wakeTargetWithMessage,
} from "@ryansaxe/pair-server";
import type { PairStore } from "@ryansaxe/pair-server";
import type { PluginState } from "./plugin-context.ts";
import type { PairProposal, PairSession } from "./session-types.ts";

const PROPOSAL_DECISION_VALUES: Readonly<Record<string, string>> = {
  here: "start-here",
  sub: "start-sub-session",
  agent: "start-new-agent",
  decline: "declined",
};

function formatSummary(action: string, proposal: PairProposal): string {
  const name = `proposal "${proposal.title}" (${proposal.id})`;
  if (action === "decline") return `Reviewer declined ${name}.`;
  const planNote = proposal.planItFirst ? " [plan first]" : "";
  const base = `Reviewer started ${name} via ${action}${planNote}`;
  const words =
    proposal.origin === "reviewer"
      ? (proposal.startedWords ?? proposal.delivers).trim()
      : "";
  return words && words !== proposal.title ? `${base}: ${words}` : `${base}.`;
}

async function wakeAgent(
  state: PluginState,
  pairStore: PairStore,
  options: { readonly session: PairSession; readonly summary: string },
): Promise<void> {
  const { session, summary } = options;
  const env = state.env ?? process.env;
  const { result } = await wakeTargetWithMessage(
    {
      store: pairStore,
      configDir: state.configDir ?? resolveConfigDir(env),
      env,
    },
    {
      targetId: session.id,
      lease: session.lease,
      message: `${summary} Read with read_feedback({ targetId: "${session.id}" }) and respond with reply_feedback.`,
    },
  );
  if (
    state.sse &&
    result?.ok &&
    pairStore.getTargetLiveness(session.id) === "live"
  ) {
    updateTargetStatus({ store: pairStore, sse: state.sse }, session.id, {
      text: "Sent to agent",
      state: "running",
      runId: "main",
    });
  }
}

/** Files a start or decline as reviewer feedback and wakes the agent. */
export async function notifyAgentOfProposalDecision(
  state: PluginState,
  decision: {
    readonly session: PairSession;
    readonly proposal: PairProposal;
    readonly action: string;
  },
): Promise<void> {
  const { session, proposal, action } = decision;
  const { pairStore } = state;
  const value = PROPOSAL_DECISION_VALUES[action];
  if (!value || !pairStore) return;
  const summary = formatSummary(action, proposal);
  const attachments = proposal.images.flatMap(
    (img) => pairStore.getAttachment(session.id, img.id) ?? [],
  );
  const feedback = pairStore.createFeedback(session.id, {
    revision: session.round,
    intent: action === "decline" ? "decline-proposal" : "start-proposal",
    summary,
    ...(attachments.length > 0 ? { attachments } : {}),
    items: [
      {
        id: `proposal-${proposal.id}-${Date.now()}`,
        kind: "decision",
        label: `Proposal: ${proposal.title} (${proposal.id})`,
        value,
        text: summary,
      },
    ],
  });
  state.sse?.broadcast("feedback:created", { targetId: session.id, feedback });
  await wakeAgent(state, pairStore, { session, summary });
}
