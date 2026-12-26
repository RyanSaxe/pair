/**
 * Pure shared formatting and serialization helpers used across the compiler,
 * HTTP server, feedback transitions, and browser overlay: HTML entity escaping
 * and deterministic sorted-key JSON serialization.
 */

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value)
    .filter(([, val]) => val !== undefined)
    .toSorted(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
}

export interface ThreadActiveStatusRun {
  readonly label: string;
  readonly state: string;
  readonly updatedAt?: string;
  readonly steps: ReadonlyArray<{ readonly text: string }>;
}

export interface ThreadActiveStatusInput {
  readonly threadId: string;
  readonly artifactId?: string;
  readonly lastAuthor?: "agent" | "reviewer";
  readonly lastMessageAt?: string;
  readonly lastDeliveryState?: string;
  readonly status?: {
    readonly targetId: string;
    readonly text: string;
    readonly state?: "running" | "done" | "error";
    readonly updatedAt?: string;
  };
  readonly runs?: Readonly<Record<string, ThreadActiveStatusRun>>;
}

function resolveRunStepText(
  run: ThreadActiveStatusRun,
  fallback: string,
): string {
  for (let i = run.steps.length - 1; i >= 0; i -= 1) {
    const text = run.steps[i]?.text.trim();
    if (text) return text;
  }
  return run.label.trim() || fallback;
}

function resolveRunningStep(
  run: ThreadActiveStatusRun | undefined,
): string | undefined {
  if (!run || run.state !== "running") return undefined;
  return resolveRunStepText(run, "Working");
}

function resolveErrorStep(
  run: ThreadActiveStatusRun | undefined,
): string | undefined {
  if (!run || run.state !== "error") return undefined;
  return resolveRunStepText(run, "Error");
}

function isNewerReviewerMessage(
  input: ThreadActiveStatusInput,
  completedAt: string | undefined,
): boolean {
  if (input.lastAuthor !== "reviewer") return false;
  if (!input.lastMessageAt || !completedAt) return false;
  const msgMs = Date.parse(input.lastMessageAt);
  const doneMs = Date.parse(completedAt);
  return Number.isFinite(msgMs) && Number.isFinite(doneMs) && msgMs > doneMs;
}

function isThreadMarkedDone(
  input: ThreadActiveStatusInput,
  run: ThreadActiveStatusRun | undefined,
): boolean {
  if (run?.state === "done" && !isNewerReviewerMessage(input, run.updatedAt)) {
    return true;
  }
  return (
    input.status?.targetId === input.threadId &&
    input.status.state === "done" &&
    !isNewerReviewerMessage(input, input.status.updatedAt)
  );
}

function matchesArtifactStatus(
  input: ThreadActiveStatusInput,
  status: NonNullable<ThreadActiveStatusInput["status"]>,
): boolean {
  return (
    input.artifactId !== undefined &&
    status.state === "running" &&
    status.targetId === input.artifactId &&
    input.lastAuthor === "reviewer"
  );
}

function resolveDirectStatus(
  input: ThreadActiveStatusInput,
): string | undefined {
  const { status, lastAuthor } = input;
  if (!status || lastAuthor === "agent") return undefined;
  if (status.state !== undefined && status.state !== "running") {
    return undefined;
  }
  const matches =
    status.targetId === input.threadId || matchesArtifactStatus(input, status);
  return matches ? status.text.trim() || undefined : undefined;
}

export function isDeliveredReviewerFallback(
  lastAuthor?: "agent" | "reviewer",
  lastDeliveryState?: string,
): boolean {
  return (
    lastAuthor === "reviewer" &&
    (lastDeliveryState === "delivered" || lastDeliveryState === "waking")
  );
}

export function resolveThreadActiveStatus(
  input: ThreadActiveStatusInput,
): string | undefined {
  const run = input.runs?.[`thread:${input.threadId}`];
  const runText = resolveRunningStep(run);
  if (runText) return runText;
  const errorText = resolveErrorStep(run);
  if (errorText) return errorText;
  if (isThreadMarkedDone(input, run)) return undefined;
  const direct = resolveDirectStatus(input);
  if (direct) return direct;
  return isDeliveredReviewerFallback(input.lastAuthor, input.lastDeliveryState)
    ? "Sent to agent"
    : undefined;
}
