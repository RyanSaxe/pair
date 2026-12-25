/**
 * Isomorphic Work tab definitions, proposal action copy, and shell bootstrap
 * types shared by Node SSR and the browser shell client.
 */
export type WorkTabId = "running" | "proposed" | "done";

export interface WorkTabDefinition {
  readonly id: WorkTabId;
  readonly label: string;
  readonly empty: string;
}

export const WORK_TABS: readonly WorkTabDefinition[] = [
  {
    id: "running",
    label: "Active",
    empty: "No active work in this session.",
  },
  {
    id: "proposed",
    label: "Proposed",
    empty: "No proposed work.",
  },
  {
    id: "done",
    label: "Done",
    empty: "No work is done yet.",
  },
] as const;

export const WORK_TAB_ORDER: readonly WorkTabId[] = [
  "running",
  "proposed",
  "done",
] as const;

export const WORK_EMPTY_MESSAGES: Readonly<Record<WorkTabId, string>> = {
  running: "No active work in this session.",
  proposed: "No proposed work.",
  done: "No work is done yet.",
};

export type WorkCardStatusKind =
  | "running"
  | "awaiting-plan"
  | "idle"
  | "sub"
  | "agent"
  | "done"
  | "error";

export const WORK_CARD_STATUS_LABELS: Readonly<
  Record<WorkCardStatusKind, string>
> = {
  running: "Running",
  "awaiting-plan": "Awaiting plan approval",
  idle: "Idle",
  sub: "In a sub-session",
  agent: "In a new agent",
  done: "Done",
  error: "Error",
};

const PLAN_PENDING_PHASES = new Set(["plan", "iterate"]);

export function resolveWorkCardStatus(input: {
  readonly state: ProposalPrimaryAction;
  readonly planItFirst: boolean;
  readonly sessionPhase: string;
  readonly hasRunningStep: boolean;
  readonly hasAnySessionRunRunning: boolean;
  readonly workRunState?: "running" | "done" | "error";
}): WorkCardStatusKind {
  if (input.workRunState === "running") return "running";
  if (input.state !== "here") {
    return input.workRunState === "error" ? "error" : input.state;
  }
  if (input.hasRunningStep && input.hasAnySessionRunRunning) return "running";
  if (input.planItFirst && PLAN_PENDING_PHASES.has(input.sessionPhase)) {
    return "awaiting-plan";
  }
  return input.workRunState === "error" ? "error" : "idle";
}

export function resolveWorkCardBadgeClass(status: WorkCardStatusKind): string {
  if (status === "running") return "pair-running-pill";
  if (status === "done") return "pair-done-pill";
  if (status === "awaiting-plan") return "pair-status-pill is-plan";
  if (status === "error") return "pair-status-pill is-error";
  return "pair-status-pill";
}

export function isWorkTabId(
  value: string | null | undefined,
): value is WorkTabId {
  return value === "running" || value === "proposed" || value === "done";
}

export type ProposalPrimaryAction = "here" | "sub" | "agent";

export function isProposalPrimaryAction(
  value: unknown,
): value is ProposalPrimaryAction {
  return value === "here" || value === "sub" || value === "agent";
}

export const PROPOSAL_PRIMARY_LABELS: Readonly<
  Record<ProposalPrimaryAction, readonly [string, string]>
> = {
  here: ["Start here", "Plan here"],
  sub: ["Start sub-session", "Plan in sub-session"],
  agent: ["Start new agent", "Plan with new agent"],
};

export interface ProposalMenuOption {
  readonly action: ProposalPrimaryAction;
  readonly title: string;
  readonly description: string;
  readonly planTitle: string;
  readonly planDescription: string;
}

export const PROPOSAL_MENU_OPTIONS: readonly ProposalMenuOption[] = [
  {
    action: "here",
    title: "Start here",
    description: "This agent builds it in this session.",
    planTitle: "Plan here",
    planDescription: "This agent writes the plan in this session.",
  },
  {
    action: "sub",
    title: "Start a sub-session",
    description: "A child agent builds it separately.",
    planTitle: "Plan in a sub-session",
    planDescription: "A child agent writes the plan separately.",
  },
  {
    action: "agent",
    title: "Start a new agent",
    description: "A fresh agent builds it on its own.",
    planTitle: "Plan with a new agent",
    planDescription: "A fresh agent writes the plan on its own.",
  },
] as const;

export interface RoundProgressSummary {
  readonly active: boolean;
  readonly title: string;
  readonly done: number;
  readonly total: number;
}

export interface ShellClientBootstrap {
  readonly sessionId: string;
  readonly route?: string;
  readonly round: number;
  readonly latestRound?: number;
  readonly isSnapshot?: boolean;
  readonly seenPages?: Readonly<Record<string, number>>;
  readonly pageRevision?: number | null;
  readonly tsxModuleUrl?: string | null;
  readonly htmlHash?: string | null;
  readonly roundProgress?: RoundProgressSummary | null;
  readonly shellVersion?: string;
}

/**
 * Isomorphic duration and relative-age formatters shared by Node SSR cards,
 * sidebar revision timelines, and browser live-time tickers.
 */
export function formatDurationMs(durationMs: number): string {
  const safeMs = Math.max(0, durationMs);
  if (safeMs < 1000) return "< 1s";
  const totalSec = Math.round(safeMs / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs === 0 ? `${mins}m` : `${mins}m ${secs}s`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins === 0 ? `${hours}h` : `${hours}h ${remMins}m`;
}

export function formatElapsedMs(ms: number): string {
  const mins = Math.floor(Math.max(0, ms) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins === 0 ? `${hours} h` : `${hours} h ${remMins} min`;
}

export function formatRelativeAge(iso: string, nowMs = Date.now()): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return "";
  const deltaSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (deltaSec < 5) return "just now";
  if (deltaSec < 60) return `${deltaSec}s ago`;
  const mins = Math.floor(deltaSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function formatCompactRelativeTime(
  iso: string,
  nowMs = Date.now(),
): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return "";
  const secs = Math.floor(Math.max(0, nowMs - parsed) / 1000);
  if (secs < 60) return "Just now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
