import {
  formatCompactRelativeTime,
  formatElapsedMs,
  formatRelativeAge,
} from "../shared/time-format.ts";
import {
  SHELL_MOTION_EASE,
  animateAccentWash,
  animateCollapseGhost,
  animateExpandIn,
  animateFlipY,
  animateHeightTransition,
  animateSwapIn,
  prefersReducedMotion,
} from "./motion.ts";
import { isRecord } from "./types.ts";
import {
  animateTextReveal,
  applyLiveRunsToProposalCards,
  normalizeRunSteps,
  readLatestStepText,
  type NormalizedRunStep,
} from "./work-live-cards.ts";

interface WorkProgRowSnap {
  readonly top: number;
  readonly noteText: string;
}

interface WorkRoundCardSnap {
  readonly mode: string;
  readonly height: number;
  readonly rowMap: Map<string, WorkProgRowSnap>;
  readonly clone: HTMLElement;
}

interface WorkProposalSnap {
  readonly index: number;
  readonly top: number;
  readonly height: number;
  readonly state: string;
  readonly stepStatuses: Map<string, string>;
  readonly clone: HTMLElement;
}

export interface WorkLiveMotionSnap {
  readonly activeTab: string;
  readonly roundCard: WorkRoundCardSnap | null;
  readonly summaryTop: number | null;
  readonly tabsWrapTop: number;
  readonly cardsHeight: number;
  readonly proposals: Map<string, WorkProposalSnap>;
}

function workProgRowKey(row: Element): string {
  const pageId = row.getAttribute("data-page-id");
  if (pageId) return `page:${pageId}`;
  const title = row.querySelector(".pair-prog-title");
  return `row:${(title?.textContent ?? row.textContent ?? "").trim()}`;
}

function workStepRowKey(row: Element, index: number): string {
  const explicit = row.getAttribute("data-step-key");
  if (explicit) return explicit;
  const label =
    row.querySelector(".pair-step-label")?.textContent?.trim() ?? "";
  return `idx-${index}:${label}`;
}

function snapshotStepStatuses(card: Element): Map<string, string> {
  const map = new Map<string, string>();
  let idx = 0;
  for (const row of card.querySelectorAll(".pair-step-row")) {
    map.set(workStepRowKey(row, idx), row.getAttribute("data-status") ?? "");
    idx += 1;
  }
  return map;
}

function snapshotVisibleProposals(
  docEl: Element,
): Map<string, WorkProposalSnap> {
  const proposals = new Map<string, WorkProposalSnap>();
  const visible = docEl.querySelectorAll(
    "[data-work-cards] [data-proposal]:not([hidden])",
  );
  let index = 0;
  for (const card of visible) {
    const id = card.getAttribute("data-proposal");
    const cloned = card.cloneNode(true);
    if (id && cloned instanceof HTMLElement) {
      const rect = card.getBoundingClientRect();
      proposals.set(id, {
        index,
        top: rect.top,
        height: rect.height,
        state: card.getAttribute("data-proposal-state") ?? "",
        stepStatuses: snapshotStepStatuses(card),
        clone: cloned,
      });
    }
    index += 1;
  }
  return proposals;
}

function updateTimeNodes(
  selector: string,
  attr: string,
  format: (iso: string) => string,
): void {
  for (const el of document.querySelectorAll(selector)) {
    const iso = el.getAttribute(attr);
    if (!iso) continue;
    const next = format(iso);
    if (next && el.textContent !== next) el.textContent = next;
  }
}

export function tickLiveTimes(): void {
  const nowMs = Date.now();
  updateTimeNodes("[data-started-at]", "data-started-at", (iso) => {
    const start = Date.parse(iso);
    return Number.isNaN(start) ? "" : formatElapsedMs(nowMs - start);
  });
  updateTimeNodes("[data-rel-at]", "data-rel-at", (iso) =>
    formatRelativeAge(iso, nowMs),
  );
  updateTimeNodes("[data-rev-rel-at]", "data-rev-rel-at", (iso) =>
    formatCompactRelativeTime(iso, nowMs),
  );
}

function snapshotRoundCard(docEl: Element): WorkRoundCardSnap | null {
  const roundEl = docEl.querySelector("[data-round-progress]");
  if (!(roundEl instanceof HTMLElement)) return null;
  const cloned = roundEl.cloneNode(true);
  if (!(cloned instanceof HTMLElement)) return null;
  const rowMap = new Map<string, WorkProgRowSnap>();
  for (const row of roundEl.querySelectorAll(".pair-prog-row")) {
    rowMap.set(workProgRowKey(row), {
      top: row.getBoundingClientRect().top,
      noteText: row.querySelector(".pair-prog-note")?.textContent?.trim() ?? "",
    });
  }
  return {
    mode: roundEl.getAttribute("data-round-progress") ?? "",
    height: roundEl.getBoundingClientRect().height,
    rowMap,
    clone: cloned,
  };
}

export function snapshotWorkLiveMotion(
  docEl: Element | null,
): WorkLiveMotionSnap | null {
  if (!docEl || prefersReducedMotion()) return null;
  const tabsWrap = docEl.querySelector("[data-work-tabs-wrap]");
  if (!tabsWrap) return null;
  for (const ghost of docEl.querySelectorAll("[data-work-exit-ghost]")) {
    ghost.remove();
  }
  const summaryEl = docEl.querySelector(".pair-round-summary");
  const cardsEl = docEl.querySelector("[data-work-cards]");
  return {
    activeTab: tabsWrap.getAttribute("data-work-active-tab") ?? "",
    roundCard: snapshotRoundCard(docEl),
    summaryTop: summaryEl ? summaryEl.getBoundingClientRect().top : null,
    tabsWrapTop: tabsWrap.getBoundingClientRect().top,
    cardsHeight: cardsEl ? cardsEl.getBoundingClientRect().height : 0,
    proposals: snapshotVisibleProposals(docEl),
  };
}

function animateProgNoteChange(row: Element, prevNoteText: string): void {
  const noteEl = row.querySelector(".pair-prog-note");
  const nextNote = noteEl?.textContent?.trim() ?? "";
  if (!noteEl || !nextNote || nextNote === prevNoteText) return;
  animateTextReveal(noteEl);
}

function animateRoundCardRows(
  nextRoundEl: HTMLDetailsElement,
  rowMap: ReadonlyMap<string, WorkProgRowSnap>,
): void {
  if (!nextRoundEl.open) return;
  for (const row of nextRoundEl.querySelectorAll(".pair-prog-row")) {
    if (!(row instanceof HTMLElement)) continue;
    const prevRow = rowMap.get(workProgRowKey(row));
    if (prevRow) {
      animateFlipY(row, prevRow.top);
      animateProgNoteChange(row, prevRow.noteText);
    } else {
      animateExpandIn(row, { includeSpacing: true, withWash: true });
    }
  }
}

function collapseRoundCard(
  docEl: Element,
  prevCard: WorkRoundCardSnap,
): boolean {
  const progressBox = docEl.querySelector(".pair-work-progress");
  const tabsWrap = docEl.querySelector("[data-work-tabs-wrap]");
  const parent = progressBox ?? tabsWrap?.parentNode ?? null;
  if (!parent) return false;
  return animateCollapseGhost({
    clone: prevCard.clone,
    parent,
    beforeNode: progressBox ? progressBox.firstChild : tabsWrap,
    prevHeight: prevCard.height,
    ghostAttr: "data-work-exit-ghost",
    includeSpacing: true,
  });
}

function animateRoundCardCrossFade(card: HTMLElement): void {
  for (const child of card.children) {
    if (typeof child.animate !== "function") continue;
    child.animate([{ opacity: 0.18 }, { opacity: 1 }], {
      duration: 200,
      easing: SHELL_MOTION_EASE,
    });
  }
}

function animateWorkRoundCard(
  docEl: Element,
  snap: WorkLiveMotionSnap,
  nextRoundEl: Element | null,
): boolean {
  if (!snap.roundCard) {
    if (nextRoundEl instanceof HTMLElement) {
      animateExpandIn(nextRoundEl, { includeSpacing: true, withWash: true });
    }
    return false;
  }
  if (!nextRoundEl) return collapseRoundCard(docEl, snap.roundCard);
  if (!(nextRoundEl instanceof HTMLElement)) return false;
  const nextHeight = nextRoundEl.getBoundingClientRect().height;
  if (Math.abs(nextHeight - snap.roundCard.height) > 1) {
    animateHeightTransition(nextRoundEl, {
      fromH: snap.roundCard.height,
      toH: nextHeight,
    });
  }
  const nextMode = nextRoundEl.getAttribute("data-round-progress") ?? "";
  if (nextMode !== snap.roundCard.mode) {
    animateRoundCardCrossFade(nextRoundEl);
  } else if (nextRoundEl instanceof HTMLDetailsElement) {
    animateRoundCardRows(nextRoundEl, snap.roundCard.rowMap);
  }
  return false;
}

function animateProposalStepDiff(
  card: Element,
  prevSteps: ReadonlyMap<string, string>,
): void {
  let idx = 0;
  for (const row of card.querySelectorAll(".pair-step-row")) {
    if (!(row instanceof HTMLElement)) continue;
    const key = workStepRowKey(row, idx);
    const nextStatus = row.getAttribute("data-status") ?? "";
    const prevStatus = prevSteps.get(key);
    if (prevStatus === undefined) {
      animateExpandIn(row, {
        duration: 200,
        includeSpacing: true,
        withWash: true,
      });
    } else if (prevStatus !== nextStatus) {
      animateSwapIn(row.querySelector(".pair-step-ic, .pk-pulse"));
      animateAccentWash(row, 650, 0.2);
    }
    idx += 1;
  }
}

function animateExistingProposalCard(
  card: HTMLElement,
  prev: WorkProposalSnap,
  allowFlip: boolean,
): void {
  if (allowFlip) animateFlipY(card, prev.top);
  const nextHeight = card.getBoundingClientRect().height;
  const nextState = card.getAttribute("data-proposal-state") ?? "";
  const stateChanged = nextState !== prev.state;
  if (Math.abs(nextHeight - prev.height) > 1 || stateChanged) {
    animateHeightTransition(card, {
      fromH: prev.height,
      toH: nextHeight,
      fadeIn: stateChanged,
      duration: 200,
    });
  }
  if (!stateChanged) animateProposalStepDiff(card, prev.stepStatuses);
}

function animateWorkProposalCards(
  cardsBox: Element,
  snap: WorkLiveMotionSnap,
  usedRoundExitGhost: boolean,
): void {
  const nextVisible = Array.from(
    cardsBox.querySelectorAll("[data-proposal]:not([hidden])"),
  ).filter((el): el is HTMLElement => el instanceof HTMLElement);
  const nextIds = new Set(
    nextVisible
      .map((card) => card.getAttribute("data-proposal"))
      .filter((id): id is string => Boolean(id)),
  );
  let insertedCardExitGhost = false;
  for (const [id, info] of snap.proposals.entries()) {
    if (nextIds.has(id)) continue;
    const beforeNode =
      nextVisible[info.index] ?? cardsBox.querySelector("[data-work-empty]");
    if (
      animateCollapseGhost({
        clone: info.clone,
        parent: cardsBox,
        beforeNode,
        prevHeight: info.height,
        ghostAttr: "data-work-exit-ghost",
        includeSpacing: true,
      })
    ) {
      insertedCardExitGhost = true;
    }
  }
  const allowFlip = !insertedCardExitGhost && !usedRoundExitGhost;
  for (const card of nextVisible) {
    const prev = snap.proposals.get(card.getAttribute("data-proposal") ?? "");
    if (prev) animateExistingProposalCard(card, prev, allowFlip);
    else animateExpandIn(card, { includeSpacing: true, withWash: true });
  }
}

function animateTabChangedCards(
  cardsBox: HTMLElement,
  prevHeight: number,
): void {
  const nextHeight = cardsBox.getBoundingClientRect().height;
  if (prevHeight > 0 && nextHeight > 0) {
    animateHeightTransition(cardsBox, {
      fromH: prevHeight,
      toH: nextHeight,
      fadeIn: true,
      translateY: 4,
      duration: 200,
    });
  }
}

export function animateWorkLiveMotion(
  docEl: Element | null,
  snap: WorkLiveMotionSnap | null,
): void {
  if (!docEl || !snap || prefersReducedMotion()) return;
  const tabsWrap = docEl.querySelector("[data-work-tabs-wrap]");
  if (!tabsWrap) return;
  const usedRoundExitGhost = animateWorkRoundCard(
    docEl,
    snap,
    docEl.querySelector("[data-round-progress]"),
  );
  if (!usedRoundExitGhost) {
    animateFlipY(docEl.querySelector(".pair-round-summary"), snap.summaryTop);
    animateFlipY(tabsWrap, snap.tabsWrapTop);
  }
  const cardsBox = docEl.querySelector("[data-work-cards]");
  if (!(cardsBox instanceof HTMLElement)) return;
  const nextTab = tabsWrap.getAttribute("data-work-active-tab") ?? "";
  if (nextTab !== snap.activeTab) {
    animateTabChangedCards(cardsBox, snap.cardsHeight);
    return;
  }
  animateWorkProposalCards(cardsBox, snap, usedRoundExitGhost);
}

function replaceWithPulse(el: Element | null | undefined): void {
  if (!el) return;
  const pulse = document.createElement("span");
  pulse.className = "pk-pulse";
  pulse.setAttribute("aria-hidden", "true");
  el.replaceWith(pulse);
  animateSwapIn(pulse);
}

function replaceWithElapsedTime(
  el: Element | null | undefined,
  className: string,
  startedAt: unknown,
): void {
  if (!el || typeof startedAt !== "string") return;
  const timeEl = document.createElement("time");
  timeEl.className = className;
  timeEl.setAttribute("data-started-at", startedAt);
  el.replaceWith(timeEl);
  animateSwapIn(timeEl);
}

function buildLoadingLogRow(step: NormalizedRunStep): HTMLLIElement {
  const li = document.createElement("li");
  li.className = "pair-loading-log-row";
  li.setAttribute("data-step-key", step.key);
  const timeEl = document.createElement("time");
  timeEl.className = "pair-loading-log-time";
  if (step.at) timeEl.setAttribute("data-rel-at", step.at);
  const span = document.createElement("span");
  span.className = "pair-loading-log-note";
  span.textContent = step.text;
  li.append(timeEl, span);
  return li;
}

function readLoadingRowKey(child: Element): string {
  const explicit = child.getAttribute("data-step-key");
  if (explicit) return explicit;
  const rel =
    child
      .querySelector(".pair-loading-log-time")
      ?.getAttribute("data-rel-at") ?? "";
  const note = child.querySelector(".pair-loading-log-note")?.textContent ?? "";
  return `${rel}:${note}`;
}

function diffLoadingLogRows(
  logEl: Element,
  normalized: readonly NormalizedRunStep[],
  animateRows: boolean,
): void {
  const existingByKey = new Map<string, Element>();
  for (const child of Array.from(logEl.children)) {
    existingByKey.set(readLoadingRowKey(child), child);
  }
  const desiredKeys = new Set(normalized.map((step) => step.key));
  for (const [key, node] of existingByKey.entries()) {
    if (!desiredKeys.has(key)) node.remove();
  }
  for (const step of normalized) {
    if (existingByKey.has(step.key)) continue;
    const li = buildLoadingLogRow(step);
    logEl.append(li);
    if (animateRows) {
      animateExpandIn(li, { duration: 180, includeSpacing: true });
    }
  }
}

function renderLoadingStepsLog(card: Element, steps: readonly unknown[]): void {
  const normalized = normalizeRunSteps(steps, 8);
  if (normalized.length === 0) return;
  let logEl = card.querySelector(".pair-loading-log");
  const isNewList = !logEl;
  if (!logEl) {
    logEl = document.createElement("ul");
    logEl.className = "pair-loading-log";
    card.append(logEl);
  }
  diffLoadingLogRows(logEl, normalized, !isNewList && !prefersReducedMotion());
  if (isNewList && logEl instanceof HTMLElement && !prefersReducedMotion()) {
    animateExpandIn(logEl, { duration: 180, includeSpacing: true });
  }
}

function applyLiveRunToLoadingCard(
  card: Element,
  run: Record<string, unknown>,
): void {
  const steps = Array.isArray(run.steps) ? run.steps : [];
  if (run.state === "running") {
    card.setAttribute("data-page-status", "started");
    const head = card.querySelector(".pair-loading-head");
    replaceWithPulse(head?.querySelector(".pair-step-ic.clock"));
    replaceWithElapsedTime(
      head?.querySelector(".pair-loading-state"),
      "pair-loading-elapsed",
      run.startedAt,
    );
  }
  const noteText = readLatestStepText(steps);
  const noteEl = noteText ? card.querySelector(".pair-loading-note") : null;
  if (noteEl && noteEl.textContent?.trim() !== noteText) {
    noteEl.textContent = noteText;
    animateTextReveal(noteEl);
  }
  renderLoadingStepsLog(card, steps);
}

function applyLiveRunToWorkRow(
  row: Element,
  run: Record<string, unknown>,
): void {
  if (row.getAttribute("data-state") === "done") return;
  const steps = Array.isArray(run.steps) ? run.steps : [];
  if (run.state === "running") {
    row.setAttribute("data-state", "now");
    replaceWithPulse(row.querySelector(".pair-prog-ic.queued"));
    replaceWithElapsedTime(
      row.querySelector(".pair-prog-meta"),
      "pair-prog-meta",
      run.startedAt,
    );
  }
  const noteText = readLatestStepText(steps);
  if (!noteText) return;
  const existingNote = row.querySelector(".pair-prog-note");
  if (!existingNote) {
    const noteEl = document.createElement("p");
    noteEl.className = "pair-prog-note";
    noteEl.textContent = noteText;
    row.append(noteEl);
    if (!prefersReducedMotion()) animateExpandIn(noteEl, { duration: 180 });
    return;
  }
  const prevNote = existingNote.textContent?.trim() ?? "";
  if (prevNote !== noteText) {
    existingNote.textContent = noteText;
    animateProgNoteChange(row, prevNote);
  }
}

function applyLiveRunsToLoadingAndProgress(
  runs: Record<string, unknown>,
): void {
  const loadingCard = document.querySelector(".pair-doc .pair-loading-card");
  if (loadingCard) {
    const pageId =
      loadingCard.getAttribute("data-page-id") ??
      document.querySelector(".pair-doc")?.getAttribute("data-pair-page-id");
    const run = pageId ? runs[pageId] : undefined;
    if (isRecord(run)) applyLiveRunToLoadingCard(loadingCard, run);
  }
  for (const row of document.querySelectorAll(
    ".pair-doc .pair-round-progress .pair-prog-row[data-page-id]",
  )) {
    const pageId = row.getAttribute("data-page-id");
    const run = pageId ? runs[pageId] : undefined;
    if (isRecord(run)) applyLiveRunToWorkRow(row, run);
  }
}

export function applyLiveRunsToDom(runs: unknown): void {
  if (!isRecord(runs)) return;
  applyLiveRunsToLoadingAndProgress(runs);
  applyLiveRunsToProposalCards(runs);
  tickLiveTimes();
}
