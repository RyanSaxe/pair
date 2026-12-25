/** Collapse and highlight motion for notes leaving or joining the Send list. */
import { useLayoutEffect, useRef, type RefObject } from "react";
import {
  animateHighlightWash,
  animateOpenHeight,
  MOTION_EASE,
  MOTION_EXIT_MS,
  prefersReducedMotion,
} from "./waapi.ts";

interface SendNoteRowSnap {
  readonly clone: HTMLElement;
  readonly height: number;
  readonly index: number;
}

interface PrevSendNoteSnap {
  readonly ids: Set<string>;
  readonly rows: Map<string, SendNoteRowSnap>;
}

function collapseDeletedNoteGhost(
  listEl: HTMLElement,
  info: SendNoteRowSnap,
): void {
  const { clone, height, index } = info;
  if (height <= 0 || typeof clone.animate !== "function") return;
  clone.removeAttribute("data-send-note-id");
  clone.setAttribute("data-send-note-ghost", "1");
  clone.setAttribute("aria-hidden", "true");
  clone.style.pointerEvents = "none";
  clone.style.overflow = "hidden";
  const rows = listEl.querySelectorAll<HTMLElement>("[data-send-note-id]");
  const before = rows[index] ?? null;
  if (before?.parentNode) before.parentNode.insertBefore(clone, before);
  else listEl.appendChild(clone);
  const anim = clone.animate(
    [
      { height: `${height}px`, opacity: 1 },
      { height: "0px", paddingTop: "0px", paddingBottom: "0px", opacity: 0 },
    ],
    { duration: MOTION_EXIT_MS, easing: MOTION_EASE },
  );
  const cleanup = (): void => {
    if (clone.parentNode) clone.remove();
  };
  anim.addEventListener("finish", cleanup, { once: true });
  anim.addEventListener("cancel", cleanup, { once: true });
}

function snapshotNoteRows(listEl: HTMLElement): PrevSendNoteSnap {
  const ids = new Set<string>();
  const rows = new Map<string, SendNoteRowSnap>();
  Array.from(
    listEl.querySelectorAll<HTMLElement>("[data-send-note-id]"),
  ).forEach((el, index) => {
    const id = el.getAttribute("data-send-note-id");
    if (!id) return;
    ids.add(id);
    const clone = el.cloneNode(true);
    if (clone instanceof HTMLElement) {
      rows.set(id, { clone, height: el.getBoundingClientRect().height, index });
    }
  });
  return { ids, rows };
}

function animateSendNoteDiff(
  listEl: HTMLElement,
  prev: PrevSendNoteSnap,
  nextSnap: PrevSendNoteSnap,
): void {
  for (const [id, info] of prev.rows.entries()) {
    if (!nextSnap.ids.has(id)) collapseDeletedNoteGhost(listEl, info);
  }
  for (const el of listEl.querySelectorAll<HTMLElement>(
    "[data-send-note-id]",
  )) {
    const id = el.getAttribute("data-send-note-id");
    if (id && !prev.ids.has(id)) {
      animateOpenHeight(el, { durationMs: 200, translateY: -3 });
      animateHighlightWash(el, 800);
    }
  }
}

export function useSendNotesMotion(
  listRef: RefObject<HTMLDivElement | null>,
  noteIdsKey: string,
): void {
  const prevRef = useRef<PrevSendNoteSnap | null>(null);
  useLayoutEffect(() => {
    const listEl = listRef.current;
    if (!listEl || noteIdsKey.length < 0) return;
    for (const ghost of listEl.querySelectorAll("[data-send-note-ghost]")) {
      ghost.remove();
    }
    const prev = prevRef.current;
    const nextSnap = snapshotNoteRows(listEl);
    if (prev && !prefersReducedMotion()) {
      animateSendNoteDiff(listEl, prev, nextSnap);
    }
    prevRef.current = nextSnap;
  }, [listRef, noteIdsKey]);
}
