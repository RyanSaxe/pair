/** Revealing a hidden host tab and waiting for a comment's anchor to appear. */
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import { resolveAnchorRect } from "../anchors.ts";
import { subscribeHostMutations } from "../lib/hostObserver.ts";
import { scrollAnchorIfOffscreen } from "./anchorScroll.ts";

function findHiddenTab(
  anchor: Anchor,
): { tabId: string; selector: string } | null {
  if (anchor.kind === "page") return null;
  const selector =
    anchor.kind === "region" ? anchor.hostSelector : anchor.selector;
  let el: Element | null = null;
  try {
    el = document.querySelector(selector);
  } catch {
    return null;
  }
  const tabId = el
    ?.closest("[data-pair-tab-id]")
    ?.getAttribute("data-pair-tab-id");
  return tabId ? { tabId, selector } : null;
}

function revealHiddenTab(anchor: Anchor): boolean {
  const detail = findHiddenTab(anchor);
  if (!detail) return false;
  window.dispatchEvent(new CustomEvent("pair:reveal-anchor", { detail }));
  return true;
}

function isPageHydrating(): boolean {
  if (document.querySelector(".pair-loading-card")) return true;
  const tsxRoot = document.getElementById("__pair_tsx_root__");
  return tsxRoot !== null && tsxRoot.childElementCount === 0;
}

/**
 * Runs `onReady` once the anchor renders, or once the page has been quiet long
 * enough that it won't. A newer navigation makes the wait stale.
 */
export function waitForAnchorThenRun(
  anchor: Anchor,
  isStale: () => boolean,
  onReady: () => void,
): void {
  let idleTimerId = 0;
  let rafId = 0;
  let revealedTab = false;

  revealHiddenTab(anchor);
  const cleanup = (): void => {
    unsubMutations();
    window.clearTimeout(deadlineId);
    window.clearTimeout(idleTimerId);
    window.cancelAnimationFrame(rafId);
  };
  const finish = (): void => {
    cleanup();
    if (isStale()) return;
    scrollAnchorIfOffscreen(anchor);
    window.dispatchEvent(new Event("resize"));
    onReady();
  };
  const check = (): void => {
    rafId = 0;
    if (isStale()) cleanup();
    else if (resolveAnchorRect(anchor)) finish();
    else revealedTab ||= revealHiddenTab(anchor);
  };
  const resetIdle = (): void => {
    window.clearTimeout(idleTimerId);
    idleTimerId = isPageHydrating() ? 0 : window.setTimeout(finish, 220);
  };
  const unsubMutations = subscribeHostMutations(
    () => {
      resetIdle();
      rafId ||= window.requestAnimationFrame(check);
    },
    { scope: "body", types: ["childList"] },
  );
  const deadlineId = window.setTimeout(finish, 2400);
  resetIdle();
  rafId = window.requestAnimationFrame(check);
}
