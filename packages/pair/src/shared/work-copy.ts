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
    label: "Running",
    empty: "No work is running in this session.",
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
  running: "No work is running in this session.",
  proposed: "No proposed work.",
  done: "No work is done yet.",
};

export function isWorkTabId(
  value: string | null | undefined,
): value is WorkTabId {
  return value === "running" || value === "proposed" || value === "done";
}

export type ProposalPrimaryAction = "here" | "sub" | "agent";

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
  readonly round: number;
  readonly latestRound?: number;
  readonly seenPages?: Readonly<Record<string, number>>;
  readonly pageRevision?: number | null;
  readonly tsxModuleUrl?: string | null;
  readonly roundProgress?: RoundProgressSummary | null;
  readonly shellVersion?: string;
}
