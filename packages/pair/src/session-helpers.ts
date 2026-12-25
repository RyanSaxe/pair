import type { ArtifactKind, CollectionPage } from "@ryansaxe/pair-protocol";
import { scanOpenDecisions } from "./decision-scan.ts";
import { PairPageSchema, UpsertPageInputSchema } from "./session-types.ts";
import type {
  PairPage,
  PairPageStatus,
  PairProposalState,
  PairRound,
  PairSession,
  PairWorkStep,
  ProposalActionInput,
  UpsertPageInput,
} from "./session-types.ts";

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
      ...(page.progressNote ? { progressNote: page.progressNote } : {}),
    });
  }
  return pages;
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
