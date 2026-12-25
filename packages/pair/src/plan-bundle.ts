import { extractIndexableText } from "@ryansaxe/pair-server";
import { renderAgreedCard } from "./cards/pair-cards.ts";
import { countRoundOpenDecisions, toIndexableKind } from "./session-helpers.ts";
import type { PairAgreed, PairSession } from "./session-types.ts";
import { PlanBundleSchema } from "./workflow.ts";
import type { PlanBundle, SessionPhase } from "./workflow.ts";

export class PlanSnapshotError extends Error {
  readonly statusCode: number;
  readonly openDecisionCount: number;
  readonly phase: SessionPhase;

  constructor(options: {
    readonly message: string;
    readonly statusCode?: number;
    readonly openDecisionCount?: number;
    readonly phase: SessionPhase;
  }) {
    super(options.message);
    this.name = "PlanSnapshotError";
    this.statusCode = options.statusCode ?? 409;
    this.openDecisionCount = options.openDecisionCount ?? 0;
    this.phase = options.phase;
  }
}

export interface PlanBundleResult {
  readonly bundle: PlanBundle;
  readonly handoffPrompt: string;
}

export function renderAgreedStaticHtml(agreed: PairAgreed): string {
  return renderAgreedCard({ task: agreed.task, items: agreed.items });
}

export function buildPlanHandoffPrompt(
  session: PairSession,
  bundle: PlanBundle,
): string {
  const { task, items } = session.agreed;
  const lines = [
    `Build from the approved pair Plan snapshot for "${bundle.title}" (Round ${bundle.round}).`,
    `Session ID: ${bundle.collectionId}`,
    `Open decisions: ${bundle.openDecisionCount} (all decisions are settled).`,
    "",
  ];
  if (task) {
    lines.push(`Task: ${task.title}`);
    if (task.summary) lines.push(task.summary);
    lines.push("");
  }
  if (items.length > 0) {
    lines.push("Agreed alignments:");
    for (const { title, detail } of items) {
      lines.push(detail ? `- ${title}: ${detail}` : `- ${title}`);
    }
    lines.push("");
  }
  lines.push("Plan pages:");
  for (const page of bundle.pages) {
    const text = extractIndexableText(page.content, toIndexableKind(page.kind));
    lines.push(
      `## ${page.title} (${page.id})`,
      text.slice(0, 600) || "(empty)",
      "",
    );
  }
  lines.push(
    "You have zero prior session context. Follow the settled plan above and verify every change before publishing a Build review round.",
  );
  return lines.join("\n");
}

export function buildPlanBundle(session: PairSession): PlanBundleResult {
  const { phase, round: roundNumber } = session;
  if (phase !== "plan") {
    throw new PlanSnapshotError({
      message: `Session "${session.id}" is in "${phase}" phase, not "plan" phase.`,
      phase,
    });
  }
  const round = session.rounds.find((r) => r.number === roundNumber);
  const pages = (round?.pages ?? []).filter(
    (p) => p.status === "published" && p.content.trim().length > 0,
  );
  if (!round || pages.length === 0) {
    throw new PlanSnapshotError({
      message: `Plan round ${roundNumber} has no published pages.`,
      phase,
    });
  }
  const openDecisionCount = countRoundOpenDecisions(round);
  if (openDecisionCount > 0) {
    throw new PlanSnapshotError({
      message: `Plan snapshot refused: ${openDecisionCount} open decision control(s) remain in Round ${roundNumber}.`,
      openDecisionCount,
      phase,
    });
  }
  const bundle = PlanBundleSchema.parse({
    collectionId: session.id,
    title: session.title,
    round: roundNumber,
    agreedHtml: renderAgreedStaticHtml(session.agreed),
    pages,
    openDecisionCount,
    generatedAt: new Date().toISOString(),
  });
  return { bundle, handoffPrompt: buildPlanHandoffPrompt(session, bundle) };
}
