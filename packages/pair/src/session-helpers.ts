import { SearchDocumentSchema } from "@ryansaxe/pair-protocol";
import type {
  ArtifactKind,
  CollectionPage,
  LivenessState,
  SearchDocument,
  SearchTier,
} from "@ryansaxe/pair-protocol";
import { extractIndexableText } from "@ryansaxe/pair-server";
import { renderAgreedCard } from "./cards/pair-cards.ts";
import { PairPageSchema, UpsertPageInputSchema } from "./session-types.ts";
import type {
  PairAgreed,
  PairPage,
  PairPageStatus,
  PairProposalState,
  PairRound,
  PairSession,
  PairWorkStep,
  ProposalActionInput,
  UpsertPageInput,
} from "./session-types.ts";
import type { PlanBundle } from "./workflow.ts";

function toExtractKind(kind: ArtifactKind): "html" | "tsx" {
  return kind === "tsx" ? "tsx" : "html";
}

function stripNonMarkup(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
}

const ANONYMOUS_DECISION = Symbol("anonymous-decision");

function classifyDecisionTag(
  tag: string,
): string | typeof ANONYMOUS_DECISION | null {
  const groupAttr = /\bdata-choice-group\s*=\s*["']([^"']+)["']/i.exec(tag);
  if (groupAttr?.[1]) return groupAttr[1];
  const choiceAttr = /\bdata-choice\s*=\s*["']([^"']+)["']/i.exec(tag);
  if (choiceAttr?.[1]) return choiceAttr[1];
  if (/^<Decision(?:\s|\/|>)/.test(tag)) {
    const idAttr = /\bid\s*=\s*["']([^"']+)["']/.exec(tag);
    return idAttr?.[1] ?? ANONYMOUS_DECISION;
  }
  const hasBareChoice = /\bdata-choice(?:\s|\/|>|$)/i.test(tag);
  const hasDecisionClass =
    /\bclass\s*=\s*["'][^"']*\bdecision\b[^"']*["']/i.test(tag);
  return hasBareChoice || hasDecisionClass ? ANONYMOUS_DECISION : null;
}

export function countOpenDecisions(html: string): number {
  const cleaned = stripNonMarkup(html);
  const openTagRe = /<[a-zA-Z][^>]*>/g;
  const namedChoices = new Set<string>();
  let anonymousCount = 0;

  let match = openTagRe.exec(cleaned);
  while (match !== null) {
    const kind = classifyDecisionTag(match[0]);
    if (kind === ANONYMOUS_DECISION) {
      anonymousCount += 1;
    } else if (kind !== null) {
      namedChoices.add(kind);
    }
    match = openTagRe.exec(cleaned);
  }

  return namedChoices.size + anonymousCount;
}

export function countRoundOpenDecisions(round: PairRound): number {
  let total = 0;
  for (const page of round.pages) {
    total += countOpenDecisions(page.content);
  }
  return total;
}

export function renderAgreedStaticHtml(agreed: PairAgreed): string {
  return renderAgreedCard({
    task: agreed.task,
    items: agreed.items,
  });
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

export function buildPlanHandoffPrompt(
  session: PairSession,
  bundle: PlanBundle,
): string {
  const lines = [
    `Build from the approved pair Plan snapshot for "${bundle.title}" (Round ${bundle.round}).`,
    `Session ID: ${bundle.collectionId}`,
    `Open decisions: ${bundle.openDecisionCount} (all decisions are settled).`,
    "",
  ];
  if (session.agreed.task) {
    lines.push(`Task: ${session.agreed.task.title}`);
    if (session.agreed.task.summary) {
      lines.push(session.agreed.task.summary);
    }
    lines.push("");
  }
  if (session.agreed.items.length > 0) {
    lines.push("Agreed alignments:");
    for (const item of session.agreed.items) {
      const detail = item.detail ? `: ${item.detail}` : "";
      lines.push(`- ${item.title}${detail}`);
    }
    lines.push("");
  }
  lines.push("Plan pages:");
  for (const page of bundle.pages) {
    const preview = extractIndexableText(
      page.content,
      toExtractKind(page.kind),
    ).slice(0, 600);
    lines.push(`## ${page.title} (${page.id})`);
    lines.push(preview || "(empty)");
    lines.push("");
  }
  lines.push(
    "You have zero prior session context. Follow the settled plan above and verify every change before publishing a Build review round.",
  );
  return lines.join("\n");
}

export function livenessToSearchTier(liveness: LivenessState): SearchTier {
  if (liveness === "live") return "live";
  if (liveness === "archived") return "archived";
  return "recent";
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

export function buildAgreedSearchDoc(
  session: PairSession,
  tier: SearchTier,
): SearchDocument {
  const parts = [
    session.agreed.task?.title.trim() ?? "",
    session.agreed.task?.summary?.trim() ?? "",
    ...session.agreed.items.map((item) => {
      const title = item.title.trim();
      const detail = item.detail?.trim() ?? "";
      return detail ? `${title}: ${detail}` : title;
    }),
  ].filter((part) => part.length > 0);

  return SearchDocumentSchema.parse({
    id: `pair:${session.id}:agreed`,
    providerId: "pair",
    namespace: session.namespace,
    targetId: session.id,
    title: `${session.title}: Agreed`,
    subtitle: `Round ${session.round}`,
    body: parts.join(" · "),
    href: `/s/${session.id}/agreed`,
    tier,
    tags: ["pair", "agreed", session.phase],
    updatedAt: session.agreed.updatedAt,
  });
}

export function buildPageSearchDoc(options: {
  readonly session: PairSession;
  readonly page: PairPage;
  readonly tier: SearchTier;
}): SearchDocument {
  const { session, page, tier } = options;
  const extracted = extractIndexableText(
    page.content,
    toExtractKind(page.kind),
  );
  return SearchDocumentSchema.parse({
    id: `pair:${session.id}:page:${page.id}`,
    providerId: "pair",
    namespace: session.namespace,
    targetId: session.id,
    title: page.title,
    subtitle: `${session.title} · Round ${session.round}`,
    body: extracted || page.progressNote || page.title,
    href: `/s/${session.id}/p/${page.id}`,
    tier,
    tags: ["pair", "page", session.phase, page.status],
    updatedAt: page.updatedAt,
  });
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

export function buildWorkSearchDoc(
  session: PairSession,
  tier: SearchTier,
): SearchDocument {
  const visible = session.proposals.filter((prop) => !prop.savedDraft);
  const body = visible
    .map((prop) =>
      [
        prop.title.trim(),
        prop.delivers.trim(),
        ...prop.steps.map((s) => s.label.trim()),
      ]
        .filter((part) => part.length > 0)
        .join(" · "),
    )
    .filter((part) => part.length > 0)
    .join(" · ");
  return SearchDocumentSchema.parse({
    id: `pair:${session.id}:work`,
    providerId: "pair",
    namespace: session.namespace,
    targetId: session.id,
    title: `${session.title}: Work`,
    subtitle: `${visible.length} ${visible.length === 1 ? "proposal" : "proposals"}`,
    body: body || "Work and proposals",
    href: `/s/${session.id}/work`,
    tier,
    tags: ["pair", "work", session.phase],
    updatedAt: session.updatedAt,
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
  const startedAt = resolvePageStartedAt(parsed.status, timestamp, existing);
  const publishedAt = parsed.status === "published" ? timestamp : undefined;
  const progressLog = appendProgressLog(
    existing?.progressLog,
    parsed.progressNote,
    timestamp,
  );
  const nextData = resolvePageData(parsed.data, parsed.content, existing);
  return PairPageSchema.parse({
    id: safeId,
    title: parsed.title,
    kind: parsed.kind,
    status: parsed.status,
    content: parsed.content,
    ...(nextData === undefined ? {} : { data: nextData }),
    artifactId: parsed.artifactId ?? existing?.artifactId,
    progressNote: parsed.progressNote,
    startedAt,
    publishedAt,
    progressLog,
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
