import {
  WORK_CARD_STATUS_LABELS,
  resolveWorkCardBadgeClass,
  resolveWorkCardStatus,
  type WorkCardStatusKind,
} from "../shared/work-copy.ts";
import {
  SHELL_MOTION_EASE,
  animateExpandIn,
  animateHeightTransition,
  animateSwapIn,
  prefersReducedMotion,
} from "./motion.ts";
import { isRecord } from "./types.ts";

export interface NormalizedRunStep {
  readonly key: string;
  readonly text: string;
  readonly at: string;
  readonly status: "running" | "done" | "error";
}

const SVG_NS = "http://www.w3.org/2000/svg";

function createSvgIcon(pathD: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", pathD);
  svg.append(path);
  return svg;
}

export function animateTextReveal(el: Element | null): void {
  if (!el || prefersReducedMotion() || typeof el.animate !== "function") return;
  el.animate(
    [
      { opacity: 0.25, transform: "translateY(3px)" },
      { opacity: 1, transform: "translateY(0)" },
    ],
    { duration: 180, easing: SHELL_MOTION_EASE },
  );
}

export function readLatestStepText(steps: readonly unknown[]): string {
  const last = steps.at(-1);
  return isRecord(last) && typeof last.text === "string"
    ? last.text.trim()
    : "";
}

function parseStepStatus(raw: unknown): "running" | "done" | "error" {
  if (raw === "running" || raw === "error") return raw;
  return "done";
}

export function normalizeRunSteps(
  steps: readonly unknown[],
  maxCount: number,
): NormalizedRunStep[] {
  const out: NormalizedRunStep[] = [];
  const slice = steps.slice(-maxCount);
  for (let i = 0; i < slice.length; i += 1) {
    const step = slice[i];
    if (!isRecord(step) || typeof step.text !== "string") continue;
    const at = typeof step.at === "string" ? step.at : "";
    out.push({
      key: `${i}:${at}:${step.text}`,
      text: step.text,
      at,
      status: parseStepStatus(step.status),
    });
  }
  return out;
}

function createActivityStepDot(
  status: "running" | "done" | "error",
): HTMLElement {
  if (status === "running") {
    const pulse = document.createElement("span");
    pulse.className = "pk-pulse";
    pulse.setAttribute("aria-hidden", "true");
    return pulse;
  }
  const icon = document.createElement("span");
  icon.className =
    status === "error" ? "pair-step-ic error" : "pair-step-ic done";
  icon.setAttribute("aria-hidden", "true");
  icon.append(
    createSvgIcon(
      status === "error" ? "M18 6 6 18M6 6l12 12" : "M20 6 9 17l-5-5",
    ),
  );
  return icon;
}

function buildWorkBadgeElement(
  statusKind: WorkCardStatusKind,
): HTMLSpanElement {
  const badge = document.createElement("span");
  badge.className = resolveWorkCardBadgeClass(statusKind);
  badge.setAttribute("data-work-badge", "1");
  badge.setAttribute("data-work-status", statusKind);
  if (statusKind === "running") {
    const pulse = document.createElement("span");
    pulse.className = "pk-pulse";
    pulse.setAttribute("aria-hidden", "true");
    badge.append(pulse);
  }
  badge.append(document.createTextNode(WORK_CARD_STATUS_LABELS[statusKind]));
  return badge;
}

function patchProposalBadge(
  cardSection: Element,
  statusKind: WorkCardStatusKind,
): void {
  const head = cardSection.querySelector(".pair-card-head");
  if (!head) return;
  const existing = head.querySelector("[data-work-badge]");
  if (existing?.getAttribute("data-work-status") === statusKind) return;
  const next = buildWorkBadgeElement(statusKind);
  if (existing) existing.replaceWith(next);
  else head.append(next);
  animateSwapIn(next);
}

function createWorkLiveStrip(liveText: string, startedAt: string): HTMLElement {
  const strip = document.createElement("div");
  strip.className = "pair-work-live";
  strip.setAttribute("data-work-live", "1");
  if (liveText) {
    const textEl = document.createElement("p");
    textEl.className = "pair-work-live-text";
    textEl.setAttribute("data-work-live-text", "1");
    textEl.textContent = liveText;
    strip.append(textEl);
  }
  if (startedAt) {
    const timeEl = document.createElement("time");
    timeEl.className = "pair-work-live-elapsed";
    timeEl.setAttribute("data-started-at", startedAt);
    strip.append(timeEl);
  }
  return strip;
}

function syncWorkLiveText(strip: Element, liveText: string): void {
  const textEl = strip.querySelector("[data-work-live-text]");
  if (!liveText) {
    textEl?.remove();
    return;
  }
  if (!textEl) {
    const nextText = document.createElement("p");
    nextText.className = "pair-work-live-text";
    nextText.setAttribute("data-work-live-text", "1");
    nextText.textContent = liveText;
    strip.prepend(nextText);
    animateTextReveal(nextText);
    return;
  }
  if (textEl.textContent?.trim() !== liveText) {
    textEl.textContent = liveText;
    animateTextReveal(textEl);
  }
}

function syncWorkLiveElapsed(strip: Element, startedAt: string): void {
  if (!startedAt) return;
  const timeEl = strip.querySelector(".pair-work-live-elapsed");
  if (!timeEl) {
    const nextTime = document.createElement("time");
    nextTime.className = "pair-work-live-elapsed";
    nextTime.setAttribute("data-started-at", startedAt);
    strip.append(nextTime);
    animateSwapIn(nextTime);
    return;
  }
  if (timeEl.getAttribute("data-started-at") !== startedAt) {
    timeEl.setAttribute("data-started-at", startedAt);
  }
}

function patchProposalLiveStrip(options: {
  readonly cardSection: Element;
  readonly statusKind: WorkCardStatusKind;
  readonly liveText: string;
  readonly startedAt: string;
}): void {
  const { cardSection, statusKind, liveText, startedAt } = options;
  const existing = cardSection.querySelector("[data-work-live]");
  if (statusKind !== "running" || (!liveText && !startedAt)) {
    existing?.remove();
    return;
  }
  if (!existing) {
    const strip = createWorkLiveStrip(liveText, startedAt);
    const anchor =
      cardSection.querySelector("[data-work-activity]") ??
      cardSection.querySelector(".pair-prop-images") ??
      cardSection.querySelector(".pair-step-list");
    if (anchor) anchor.before(strip);
    else cardSection.append(strip);
    animateTextReveal(strip);
    return;
  }
  syncWorkLiveText(existing, liveText);
  syncWorkLiveElapsed(existing, startedAt);
}

function buildWorkActivityRow(step: NormalizedRunStep): HTMLLIElement {
  const li = document.createElement("li");
  li.className = "pair-work-activity-row";
  li.setAttribute("data-step-key", step.key);
  li.setAttribute("data-status", step.status);
  const note = document.createElement("span");
  note.className = "pair-work-activity-note";
  note.textContent = step.text;
  li.append(createActivityStepDot(step.status), note);
  if (step.at) {
    const timeEl = document.createElement("time");
    timeEl.className = "pair-work-activity-time";
    timeEl.setAttribute("data-rel-at", step.at);
    li.append(timeEl);
  }
  return li;
}

function createWorkActivityDetails(count: number): HTMLDetailsElement {
  const details = document.createElement("details");
  details.className = "pair-work-activity";
  details.setAttribute("data-work-activity", "1");
  const summary = document.createElement("summary");
  summary.className = "pair-work-activity-head";
  const label = document.createElement("span");
  label.className = "pair-work-activity-label";
  label.textContent = "Activity";
  const countEl = document.createElement("span");
  countEl.className = "pair-work-activity-count";
  countEl.setAttribute("data-work-activity-count", "1");
  countEl.textContent = `${count} ${count === 1 ? "step" : "steps"}`;
  const chevron = document.createElement("span");
  chevron.className = "pair-disclosure-chevron";
  chevron.setAttribute("aria-hidden", "true");
  chevron.append(createSvgIcon("m6 9 6 6 6-6"));
  summary.append(label, countEl, chevron);
  const list = document.createElement("ul");
  list.className = "pair-work-activity-log";
  details.append(summary, list);
  return details;
}

function syncActivityRowStatus(
  li: Element,
  nextStatus: "running" | "done" | "error",
): void {
  if (li.getAttribute("data-status") === nextStatus) return;
  li.setAttribute("data-status", nextStatus);
  const oldIcon = li.querySelector(".pair-step-ic, .pk-pulse");
  const nextIcon = createActivityStepDot(nextStatus);
  if (oldIcon) oldIcon.replaceWith(nextIcon);
  else li.prepend(nextIcon);
  animateSwapIn(nextIcon);
}

function diffActivityRows(options: {
  readonly logEl: Element;
  readonly steps: readonly NormalizedRunStep[];
  readonly animateInserts: boolean;
}): void {
  const { logEl, steps, animateInserts } = options;
  const existingByKey = new Map<string, Element>();
  for (const child of Array.from(logEl.children)) {
    const key = child.getAttribute("data-step-key");
    if (key) existingByKey.set(key, child);
  }
  const desiredKeys = new Set(steps.map((step) => step.key));
  for (const [key, node] of existingByKey.entries()) {
    if (!desiredKeys.has(key)) node.remove();
  }
  for (const step of steps) {
    const prevRow = existingByKey.get(step.key);
    if (prevRow) {
      syncActivityRowStatus(prevRow, step.status);
      continue;
    }
    const row = buildWorkActivityRow(step);
    logEl.append(row);
    if (animateInserts) {
      animateExpandIn(row, { duration: 180, includeSpacing: true });
    }
  }
}

function ensureWorkActivityDetails(
  cardSection: Element,
  count: number,
): { readonly details: Element; readonly isNew: boolean } {
  const existing = cardSection.querySelector("[data-work-activity]");
  if (existing) return { details: existing, isNew: false };
  const details = createWorkActivityDetails(count);
  const anchor =
    cardSection.querySelector(".pair-prop-images") ??
    cardSection.querySelector(".pair-step-list");
  if (anchor) anchor.before(details);
  else cardSection.append(details);
  return { details, isNew: true };
}

function patchProposalActivityLog(
  cardSection: Element,
  steps: readonly unknown[],
): void {
  const normalized = normalizeRunSteps(steps, 20);
  if (normalized.length === 0) return;
  const { details, isNew } = ensureWorkActivityDetails(
    cardSection,
    normalized.length,
  );
  const countEl = details.querySelector("[data-work-activity-count]");
  if (countEl) {
    const noun = normalized.length === 1 ? "step" : "steps";
    countEl.textContent = `${normalized.length} ${noun}`;
  }
  const logEl = details.querySelector(".pair-work-activity-log");
  if (!logEl) return;
  const animateInserts =
    !isNew &&
    details instanceof HTMLDetailsElement &&
    details.open &&
    !prefersReducedMotion();
  diffActivityRows({ logEl, steps: normalized, animateInserts });
}

function pickRunTextFromPayload(run: Record<string, unknown>): string {
  const steps = Array.isArray(run.steps) ? run.steps : [];
  const stepText = readLatestStepText(steps);
  if (stepText) return stepText;
  const label = typeof run.label === "string" ? run.label.trim() : "";
  const runId = typeof run.runId === "string" ? run.runId : "";
  if (label && label !== "Agent" && label !== runId) return label;
  return "";
}

function parseActiveProposalState(
  raw: string | null,
): "here" | "sub" | "agent" | null {
  if (raw === "here" || raw === "sub" || raw === "agent") return raw;
  return null;
}

function parseWorkRunState(
  run: Record<string, unknown> | undefined,
): "running" | "done" | "error" | undefined {
  if (!run) return undefined;
  if (
    run.state === "running" ||
    run.state === "done" ||
    run.state === "error"
  ) {
    return run.state;
  }
  return undefined;
}

function pickActiveLiveSource(
  workRun: Record<string, unknown> | undefined,
  runs: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (workRun?.state === "running") return workRun;
  const mainRun = isRecord(runs.main) ? runs.main : undefined;
  if (mainRun?.state === "running") return mainRun;
  return undefined;
}

function animateCardHeightDelta(
  wrapper: HTMLElement,
  prevHeight: number,
): void {
  const nextHeight = wrapper.getBoundingClientRect().height;
  if (
    !wrapper.hidden &&
    prevHeight > 0 &&
    Math.abs(nextHeight - prevHeight) > 1
  ) {
    animateHeightTransition(wrapper, {
      fromH: prevHeight,
      toH: nextHeight,
      duration: 200,
    });
  }
}

function readActiveSourceMeta(
  workRun: Record<string, unknown> | undefined,
  runs: Record<string, unknown>,
): { readonly liveText: string; readonly startedAt: string } {
  const source = pickActiveLiveSource(workRun, runs);
  if (!source) return { liveText: "", startedAt: "" };
  return {
    liveText: pickRunTextFromPayload(source),
    startedAt: typeof source.startedAt === "string" ? source.startedAt : "",
  };
}

function applyLiveRunToProposalCard(options: {
  readonly wrapper: HTMLElement;
  readonly runs: Record<string, unknown>;
  readonly anySessionRunRunning: boolean;
}): void {
  const { wrapper, runs, anySessionRunRunning } = options;
  const state = parseActiveProposalState(
    wrapper.getAttribute("data-proposal-state"),
  );
  const propId = wrapper.getAttribute("data-proposal");
  const cardSection = wrapper.querySelector(".pair-work-card");
  if (!state || !propId || !cardSection) return;
  const rawWorkRun = runs[`work:${propId}`] ?? runs[propId];
  const workRun = isRecord(rawWorkRun) ? rawWorkRun : undefined;
  const statusKind = resolveWorkCardStatus({
    state,
    planItFirst: wrapper.getAttribute("data-plan-first") === "1",
    sessionPhase: wrapper.getAttribute("data-session-phase") ?? "",
    hasRunningStep: Boolean(
      cardSection.querySelector('.pair-step-row[data-status="running"]'),
    ),
    hasAnySessionRunRunning: anySessionRunRunning,
    workRunState: parseWorkRunState(workRun),
  });
  const prevHeight = wrapper.getBoundingClientRect().height;
  patchProposalBadge(cardSection, statusKind);
  const meta = readActiveSourceMeta(workRun, runs);
  patchProposalLiveStrip({ cardSection, statusKind, ...meta });
  if (workRun && Array.isArray(workRun.steps)) {
    patchProposalActivityLog(cardSection, workRun.steps);
  }
  animateCardHeightDelta(wrapper, prevHeight);
}

export function applyLiveRunsToProposalCards(
  runs: Record<string, unknown>,
): void {
  const anySessionRunRunning = Object.values(runs).some(
    (run) => isRecord(run) && run.state === "running",
  );
  for (const wrapper of document.querySelectorAll(
    ".pair-doc [data-proposal]",
  )) {
    if (wrapper instanceof HTMLElement) {
      applyLiveRunToProposalCard({ wrapper, runs, anySessionRunRunning });
    }
  }
}
