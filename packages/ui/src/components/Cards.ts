import { createElement } from "react";
import type { ReactElement, ReactNode } from "react";

function joinClasses(...names: ReadonlyArray<string | undefined>): string {
  return names.filter((name) => Boolean(name)).join(" ");
}

function DoneCheckIcon(): ReactElement {
  return createElement(
    "svg",
    {
      viewBox: "0 0 16 16",
      width: 16,
      height: 16,
      "aria-hidden": "true",
    },
    createElement("circle", { cx: 8, cy: 8, r: 8, fill: "currentColor" }),
    createElement("path", {
      d: "m4.6 8.3 2.3 2.3 4.5-4.9",
      fill: "none",
      stroke: "var(--raise)",
      strokeWidth: 1.8,
      strokeLinecap: "round",
      strokeLinejoin: "round",
    }),
  );
}

function StatusIndicator(props: {
  readonly status: "done" | "running" | "queued";
}): ReactElement {
  if (props.status === "done") {
    return createElement(
      "span",
      { className: "pk-si", "aria-hidden": "true" },
      createElement(DoneCheckIcon),
    );
  }
  if (props.status === "running") {
    return createElement(
      "span",
      { className: "pk-si", "aria-hidden": "true" },
      createElement("span", { className: "pk-pulse" }),
    );
  }
  return createElement("span", { className: "pk-si", "aria-hidden": "true" });
}

function RunningSignal(): ReactElement {
  return createElement(
    "span",
    { className: "pk-sig" },
    createElement("span", { className: "pk-pulse", "aria-hidden": "true" }),
    "Running",
  );
}

function statusClassName(status: "done" | "running" | "queued"): string {
  if (status === "running") return "run";
  return status;
}

export interface PageProps {
  readonly title?: string;
  readonly subtitle?: string;
  readonly eyebrow?: string;
  readonly className?: string;
  readonly children?: ReactNode;
}

export function Page(props: PageProps): ReactElement {
  const hasHeader = Boolean(props.eyebrow || props.title || props.subtitle);
  const header = hasHeader
    ? createElement(
        "header",
        { className: "pk-page-head" },
        props.eyebrow
          ? createElement("div", { className: "pk-eyebrow" }, props.eyebrow)
          : null,
        props.title ? createElement("h1", null, props.title) : null,
        props.subtitle
          ? createElement("p", { className: "pk-page-sub" }, props.subtitle)
          : null,
      )
    : null;

  return createElement(
    "main",
    { className: joinClasses("pk-page", props.className) },
    header,
    props.children,
  );
}

export interface AgreedTask {
  readonly eyebrow?: string;
  readonly title: string;
  readonly summary?: string;
}

export interface AgreedItem {
  readonly id?: string;
  readonly title: string;
  readonly detail?: string;
  readonly badge?: "New" | "Updated";
  readonly sourceLabel?: string;
  readonly sourceQuote?: string;
}

export interface AgreedCardProps {
  readonly task?: AgreedTask;
  readonly items: readonly AgreedItem[];
  readonly className?: string;
}

function renderAgreedSource(item: AgreedItem): ReactElement | null {
  if (!item.sourceLabel) return null;
  if (item.sourceQuote) {
    return createElement(
      "details",
      { className: "pk-source" },
      createElement("summary", { className: "pk-src" }, item.sourceLabel),
      createElement("p", { className: "pk-quote" }, item.sourceQuote),
    );
  }
  return createElement(
    "div",
    { className: "pk-source" },
    createElement("span", { className: "pk-src" }, item.sourceLabel),
  );
}

function renderAgreedItem(item: AgreedItem, index: number): ReactElement {
  const heading = item.badge
    ? createElement(
        "div",
        { className: "pk-head" },
        createElement("b", null, item.title),
        createElement("span", { className: "pk-sig" }, item.badge),
      )
    : createElement("b", null, item.title);

  return createElement(
    "div",
    { className: "pk-item", key: item.id ?? `agreed-${index}` },
    heading,
    item.detail ? createElement("p", null, item.detail) : null,
    renderAgreedSource(item),
  );
}

export function AgreedCard(props: AgreedCardProps): ReactElement {
  const taskCard = props.task
    ? createElement(
        "section",
        { className: "pk-card pk-task" },
        createElement(
          "div",
          { className: "pk-eyebrow" },
          props.task.eyebrow ?? "Current task",
        ),
        createElement("h3", null, props.task.title),
        props.task.summary
          ? createElement("p", { className: "pk-sub" }, props.task.summary)
          : null,
      )
    : null;

  const listCard = createElement(
    "section",
    { className: "pk-card" },
    props.items.map(renderAgreedItem),
  );

  return createElement(
    "div",
    { className: joinClasses("pk-stack", props.className) },
    taskCard,
    listCard,
  );
}

export type WorkStepStatus = "done" | "running" | "queued";

export interface WorkStep {
  readonly id?: string;
  readonly label: string;
  readonly status: WorkStepStatus;
}

export interface WorkCardProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly running?: boolean;
  readonly steps: readonly WorkStep[];
  readonly className?: string;
}

function renderWorkStep(step: WorkStep, index: number): ReactElement {
  return createElement(
    "li",
    {
      key: step.id ?? `step-${index}`,
      className: `pk-step ${statusClassName(step.status)}`,
      "data-status": step.status,
    },
    createElement(StatusIndicator, { status: step.status }),
    createElement("span", null, step.label),
  );
}

export function WorkCard(props: WorkCardProps): ReactElement {
  const isRunning =
    props.running ?? props.steps.some((step) => step.status === "running");

  return createElement(
    "section",
    { className: joinClasses("pk-card", props.className) },
    createElement(
      "div",
      { className: "pk-head" },
      createElement("h3", null, props.title),
      isRunning ? createElement(RunningSignal) : null,
    ),
    props.subtitle
      ? createElement("p", { className: "pk-sub" }, props.subtitle)
      : null,
    createElement(
      "ul",
      { className: "pk-steps" },
      props.steps.map(renderWorkStep),
    ),
  );
}

export type ProposalState = "open" | "here" | "sub" | "agent" | "declined";

export interface ProposalCardProps {
  readonly id?: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly steps: readonly string[];
  readonly state?: ProposalState;
  readonly planItFirst?: boolean;
  readonly showPlanItFirst?: boolean;
  readonly className?: string;
}

const PROPOSAL_STARTED_COPY: Readonly<
  Record<"here" | "sub" | "agent", string>
> = {
  here: "This agent runs it in this session.",
  sub: "A sub-session runs it. This session stays free for review.",
  agent: "The handoff is ready. A new agent runs it when you paste it.",
};

function resolveProposalSubtitle(
  state: ProposalState,
  subtitle?: string,
): string | undefined {
  if (subtitle) return subtitle;
  if (state === "here" || state === "sub" || state === "agent") {
    return PROPOSAL_STARTED_COPY[state];
  }
  return undefined;
}

function renderProposalActions(props: {
  readonly showPlanItFirst: boolean;
  readonly planItFirst: boolean;
}): ReactElement {
  const planToggle = props.showPlanItFirst
    ? createElement(
        "button",
        {
          type: "button",
          role: "switch",
          "aria-checked": props.planItFirst,
          className: "pk-plan-toggle",
          "data-proposal-plan-first": "true",
          title:
            "Have the child session or new agent write a plan before building",
        },
        createElement("span", {
          className: "pk-switch-track",
          "aria-hidden": "true",
        }),
        "Plan it first",
      )
    : null;

  return createElement(
    "div",
    { className: "pk-acts" },
    createElement(
      "button",
      {
        type: "button",
        className: "pk-btn primary",
        "data-proposal-action": "here",
        title: "This agent builds it in this session",
      },
      "Start here",
    ),
    createElement(
      "button",
      {
        type: "button",
        className: "pk-btn",
        "data-proposal-action": "sub",
        title: "A child session builds it",
      },
      "Sub-session",
    ),
    createElement(
      "button",
      {
        type: "button",
        className: "pk-btn",
        "data-proposal-action": "agent",
        title: "Copy a handoff for a fresh agent",
      },
      "New agent",
    ),
    planToggle,
    createElement("span", { className: "pk-spacer" }),
    createElement(
      "button",
      {
        type: "button",
        className: "pk-btn quiet",
        "data-proposal-action": "decline",
      },
      "Decline",
    ),
  );
}

export function ProposalCard(props: ProposalCardProps): ReactElement {
  const state: ProposalState = props.state ?? "open";
  if (state === "declined") {
    return createElement(
      "section",
      {
        className: joinClasses("pk-card", props.className),
        "data-proposal": props.id,
        "data-proposal-state": state,
      },
      createElement(
        "div",
        { className: "pk-head" },
        createElement(
          "h3",
          { className: "pk-declined-title" },
          `Declined: ${props.title}`,
        ),
        createElement(
          "button",
          {
            type: "button",
            className: "pk-link",
            "data-proposal-action": "undo",
          },
          "Undo",
        ),
      ),
    );
  }

  const isOpen = state === "open";
  const isRunning = !isOpen;
  const subtitle = resolveProposalSubtitle(state, props.subtitle);
  const workSteps: WorkStep[] = props.steps.map((label, index) => ({
    label,
    status: isRunning && index === 0 ? "running" : "queued",
  }));

  return createElement(
    "section",
    {
      className: joinClasses("pk-card", props.className),
      "data-proposal": props.id,
      "data-proposal-state": state,
    },
    createElement(
      "div",
      { className: "pk-head" },
      createElement("h3", null, props.title),
      isRunning ? createElement(RunningSignal) : null,
    ),
    subtitle ? createElement("p", { className: "pk-sub" }, subtitle) : null,
    createElement(
      "ul",
      { className: "pk-steps" },
      workSteps.map(renderWorkStep),
    ),
    isOpen
      ? renderProposalActions({
          showPlanItFirst: props.showPlanItFirst ?? true,
          planItFirst: Boolean(props.planItFirst),
        })
      : null,
  );
}

export interface DecisionOption {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
  readonly recommended?: boolean;
}

export interface DecisionCardProps {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly options: readonly DecisionOption[];
  readonly selectedValue?: string;
  readonly className?: string;
}

export function DecisionCard(props: DecisionCardProps): ReactElement {
  const buttons = props.options.map((option) => {
    const selected = props.selectedValue === option.value;
    return createElement(
      "button",
      {
        key: option.value,
        type: "button",
        className: "pk-opt",
        "data-choice": props.id,
        "data-value": option.value,
        "aria-pressed": selected,
      },
      createElement("span", { className: "pk-radio", "aria-hidden": "true" }),
      createElement(
        "span",
        null,
        createElement("b", null, option.label),
        option.recommended ? createElement("em", null, "Recommended") : null,
      ),
      option.description
        ? createElement("small", null, option.description)
        : null,
    );
  });

  return createElement(
    "section",
    {
      className: joinClasses("pk-card", props.className),
      "data-choice-group": props.id,
    },
    createElement("h3", null, props.title),
    props.subtitle
      ? createElement("p", { className: "pk-sub" }, props.subtitle)
      : null,
    createElement(
      "div",
      { className: "pk-opts", role: "group", "aria-label": props.title },
      buttons,
    ),
  );
}

export interface ScopeChecklistItem {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
  readonly checked?: boolean;
}

export interface ScopeChecklistCardProps {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly items: readonly ScopeChecklistItem[];
  readonly className?: string;
}

export function ScopeChecklistCard(
  props: ScopeChecklistCardProps,
): ReactElement {
  const rows = props.items.map((item) =>
    createElement(
      "label",
      { key: item.value, className: "pk-check" },
      createElement("input", {
        type: "checkbox",
        name: props.id,
        value: item.value,
        defaultChecked: Boolean(item.checked),
        "data-checklist": props.id,
        "data-value": item.value,
      }),
      createElement("b", null, item.label),
      item.description ? createElement("small", null, item.description) : null,
    ),
  );

  return createElement(
    "section",
    {
      className: joinClasses("pk-card", props.className),
      "data-checklist": props.id,
    },
    createElement("h3", null, props.title),
    props.subtitle
      ? createElement("p", { className: "pk-sub" }, props.subtitle)
      : null,
    createElement("div", { className: "pk-checks" }, rows),
  );
}

export interface ComparisonRow {
  readonly key: string;
  readonly label: string;
}

export interface ComparisonColumn {
  readonly value: string;
  readonly title: string;
  readonly cells: Readonly<Record<string, string>>;
}

export interface ComparisonCardProps {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly rows: readonly ComparisonRow[];
  readonly columns: readonly ComparisonColumn[];
  readonly selectedValue?: string;
  readonly className?: string;
}

export function ComparisonCard(props: ComparisonCardProps): ReactElement {
  const columns = props.columns.map((column) => {
    const picked = props.selectedValue === column.value;
    const definitions = props.rows.map((row) =>
      createElement(
        "div",
        { key: row.key },
        createElement("dt", null, row.label),
        createElement("dd", null, column.cells[row.key] ?? ""),
      ),
    );

    return createElement(
      "div",
      { key: column.value, className: picked ? "pk-col picked" : "pk-col" },
      createElement("h4", null, column.title),
      createElement("dl", null, definitions),
      createElement(
        "button",
        {
          type: "button",
          className: picked ? "pk-btn primary" : "pk-btn",
          "data-choice": props.id,
          "data-value": column.value,
          "aria-pressed": picked,
        },
        picked ? "Chosen" : `Choose ${column.title.toLowerCase()}`,
      ),
    );
  });

  return createElement(
    "section",
    {
      className: joinClasses("pk-card", props.className),
      "data-comparison": props.id,
    },
    createElement("h3", null, props.title),
    props.subtitle
      ? createElement("p", { className: "pk-sub" }, props.subtitle)
      : null,
    createElement("div", { className: "pk-cmp" }, columns),
  );
}

export interface QuestionCardProps {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly placeholder?: string;
  readonly answer?: string;
  readonly editing?: boolean;
  readonly className?: string;
}

export function QuestionCard(props: QuestionCardProps): ReactElement {
  const showSavedAnswer = Boolean(props.answer) && props.editing !== true;
  const body = showSavedAnswer
    ? [
        createElement(
          "p",
          { key: "answer", className: "pk-answer" },
          props.answer,
        ),
        createElement(
          "div",
          { key: "actions", className: "pk-acts" },
          createElement(
            "button",
            {
              type: "button",
              className: "pk-btn",
              "data-question-edit": props.id,
            },
            "Edit answer",
          ),
        ),
      ]
    : [
        createElement("textarea", {
          key: "input",
          className: "pk-textarea",
          name: props.id,
          "data-question": props.id,
          placeholder: props.placeholder ?? "Write your answer",
          defaultValue: props.answer ?? "",
        }),
        createElement(
          "div",
          { key: "actions", className: "pk-acts" },
          createElement(
            "button",
            {
              type: "button",
              className: "pk-btn primary",
              "data-question-save": props.id,
            },
            "Save answer",
          ),
        ),
      ];

  return createElement(
    "section",
    {
      className: joinClasses("pk-card", props.className),
      "data-question-card": props.id,
    },
    createElement("h3", null, props.title),
    props.subtitle
      ? createElement("p", { className: "pk-sub" }, props.subtitle)
      : null,
    ...body,
  );
}

export type LiveProgressStatus = "done" | "running" | "queued";

export interface LiveProgressRow {
  readonly id?: string;
  readonly name: string;
  readonly detail: string;
  readonly status: LiveProgressStatus;
  readonly elapsedSeconds?: number;
}

export interface LiveProgressCardProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly rows: readonly LiveProgressRow[];
  readonly className?: string;
}

export function formatElapsedSeconds(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe >= 60) {
    const minutes = Math.floor(safe / 60);
    const rem = String(safe % 60).padStart(2, "0");
    return `${minutes}m ${rem}s`;
  }
  return `${safe}s`;
}

function renderProgressRow(row: LiveProgressRow, index: number): ReactElement {
  return createElement(
    "div",
    {
      key: row.id ?? `progress-${index}`,
      className: `pk-agent ${statusClassName(row.status)}`,
      "data-status": row.status,
    },
    createElement(StatusIndicator, { status: row.status }),
    createElement("b", null, row.name),
    createElement("small", null, row.detail),
    row.elapsedSeconds === undefined
      ? null
      : createElement("time", null, formatElapsedSeconds(row.elapsedSeconds)),
  );
}

export function LiveProgressCard(props: LiveProgressCardProps): ReactElement {
  return createElement(
    "section",
    { className: joinClasses("pk-card", props.className) },
    createElement("h3", null, props.title),
    props.subtitle
      ? createElement("p", { className: "pk-sub" }, props.subtitle)
      : null,
    createElement(
      "div",
      { className: "pk-agents" },
      props.rows.map(renderProgressRow),
    ),
  );
}
