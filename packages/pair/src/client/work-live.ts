import {
  formatCompactRelativeTime,
  formatElapsedMs,
  formatRelativeAge,
} from "../shared/time-format.ts";
import {
  SHELL_MOTION_EASE,
  animateCollapseGhost,
  animateExpandIn,
  animateFlipY,
  animateHeightTransition,
  prefersReducedMotion,
} from "./motion.ts";
import { isRecord } from "./types.ts";

interface WorkProgRowSnap {
  readonly top: number;
  readonly noteText: string;
}

interface WorkRoundCardSnap {
  readonly height: number;
  readonly rowMap: Map<string, WorkProgRowSnap>;
  readonly clone: HTMLElement;
}

interface WorkProposalSnap {
  readonly index: number;
  readonly top: number;
  readonly height: number;
  readonly clone: HTMLElement;
}

export interface WorkLiveMotionSnap {
  readonly activeTab: string;
  readonly roundCard: WorkRoundCardSnap | null;
  readonly summaryTop: number | null;
  readonly tabsWrapTop: number;
  readonly proposals: Map<string, WorkProposalSnap>;
}

function workProgRowKey(row: Element): string {
  const pageId = row.getAttribute("data-page-id");
  if (pageId) return `page:${pageId}`;
  const title = row.querySelector(".pair-prog-title");
  return `row:${(title?.textContent ?? row.textContent ?? "").trim()}`;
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
        clone: cloned,
      });
    }
    index += 1;
  }
  return {
    activeTab: tabsWrap.getAttribute("data-work-active-tab") ?? "",
    roundCard: snapshotRoundCard(docEl),
    summaryTop: summaryEl ? summaryEl.getBoundingClientRect().top : null,
    tabsWrapTop: tabsWrap.getBoundingClientRect().top,
    proposals,
  };
}

function animateProgNoteChange(row: Element, prevNoteText: string): void {
  const noteEl = row.querySelector(".pair-prog-note");
  const nextNote = noteEl?.textContent?.trim() ?? "";
  if (!noteEl || !nextNote || nextNote === prevNoteText) return;
  if (typeof noteEl.animate !== "function") return;
  noteEl.animate(
    [
      { opacity: 0.25, transform: "translateY(3px)" },
      { opacity: 1, transform: "translateY(0)" },
    ],
    { duration: 180, easing: SHELL_MOTION_EASE },
  );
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
  if (nextRoundEl instanceof HTMLDetailsElement) {
    animateRoundCardRows(nextRoundEl, snap.roundCard.rowMap);
  }
  return false;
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
    if (!prev) animateExpandIn(card, { includeSpacing: true, withWash: true });
    else if (allowFlip) animateFlipY(card, prev.top);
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
  if (
    (tabsWrap.getAttribute("data-work-active-tab") ?? "") !== snap.activeTab
  ) {
    return;
  }
  const cardsBox = docEl.querySelector("[data-work-cards]");
  if (cardsBox) animateWorkProposalCards(cardsBox, snap, usedRoundExitGhost);
}

function readLatestStepText(steps: readonly unknown[]): string {
  const last = steps.at(-1);
  return isRecord(last) && typeof last.text === "string"
    ? last.text.trim()
    : "";
}

function replaceWithPulse(el: Element | null | undefined): void {
  if (!el) return;
  const pulse = document.createElement("span");
  pulse.className = "pk-pulse";
  pulse.setAttribute("aria-hidden", "true");
  el.replaceWith(pulse);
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
}

function renderLoadingStepsLog(card: Element, steps: readonly unknown[]): void {
  if (steps.length === 0) return;
  let logEl = card.querySelector(".pair-loading-log");
  if (!logEl) {
    logEl = document.createElement("ul");
    logEl.className = "pair-loading-log";
    card.append(logEl);
  }
  logEl.replaceChildren();
  for (const step of steps.slice(-8)) {
    if (!isRecord(step) || typeof step.text !== "string") continue;
    const li = document.createElement("li");
    li.className = "pair-loading-log-row";
    const timeEl = document.createElement("time");
    timeEl.className = "pair-loading-log-time";
    if (typeof step.at === "string") {
      timeEl.setAttribute("data-rel-at", step.at);
    }
    const span = document.createElement("span");
    span.className = "pair-loading-log-note";
    span.textContent = step.text;
    li.append(timeEl, span);
    logEl.append(li);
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
  if (noteEl) noteEl.textContent = noteText;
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
  let noteEl = row.querySelector(".pair-prog-note");
  if (!noteEl) {
    noteEl = document.createElement("p");
    noteEl.className = "pair-prog-note";
    row.append(noteEl);
  }
  noteEl.textContent = noteText;
}

export function applyLiveRunsToDom(runs: unknown): void {
  if (!isRecord(runs)) return;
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
  tickLiveTimes();
}
