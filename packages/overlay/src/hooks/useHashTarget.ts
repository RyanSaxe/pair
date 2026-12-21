/**
 * Watches `window.location.hash` on mount, `hashchange`, SPA route changes, and
 * initial feedback hydration so `#thread=<id>` and `#note=<id>` deep links
 * automatically scroll to, pulse, and open the target item (or redirect to its
 * route, or open the Workbench on an external/cross-target thread).
 */
import { useEffect, useRef, useState } from "react";
import type {
  Anchor,
  FeedbackState,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  anchorMatchesRoute,
  buildArtifactRouteUrl,
  navigateHostOrAssign,
  parseOverlayHashTarget,
  resolveAnchorRoute,
} from "../route.ts";

function readCurrentHash(): string {
  return typeof window === "undefined" ? "" : window.location.hash;
}

function clearOverlayHash(): void {
  if (typeof window === "undefined" || !window.location.hash) return;
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}${window.location.search}`,
  );
}

function openOrRedirectAnchoredItem(options: {
  readonly kind: "note" | "thread";
  readonly id: string;
  readonly anchor: Anchor;
  readonly artifactId: string;
  readonly currentRoute: string;
  readonly onOpenItem: (
    kind: "note" | "thread",
    id: string,
    anchor: Anchor,
  ) => void;
}): void {
  const { kind, id, anchor, artifactId, currentRoute, onOpenItem } = options;
  const targetRoute = resolveAnchorRoute(anchor, artifactId);
  if (targetRoute && !anchorMatchesRoute(anchor, currentRoute, artifactId)) {
    const dest = buildArtifactRouteUrl(artifactId, targetRoute);
    navigateHostOrAssign(`${dest}#${kind}=${encodeURIComponent(id)}`);
    return;
  }
  clearOverlayHash();
  onOpenItem(kind, id, anchor);
}

export function useHashTarget(options: {
  readonly artifactId: string;
  readonly currentRoute: string;
  readonly feedback: FeedbackState;
  readonly hydrated: boolean;
  readonly onOpenItem: (
    kind: "note" | "thread",
    id: string,
    anchor: Anchor,
  ) => void;
  readonly onOpenWorkbenchThread: (threadId: string) => void;
}): void {
  const { artifactId, currentRoute, feedback, hydrated } = options;
  const [hashState, setHashState] = useState<{ hash: string; seq: number }>(
    () => ({ hash: readCurrentHash(), seq: 0 }),
  );
  const handledKeyRef = useRef<string | null>(null);
  const callbacksRef = useRef({
    onOpenItem: options.onOpenItem,
    onOpenWorkbenchThread: options.onOpenWorkbenchThread,
  });

  useEffect(() => {
    callbacksRef.current = {
      onOpenItem: options.onOpenItem,
      onOpenWorkbenchThread: options.onOpenWorkbenchThread,
    };
  }, [options.onOpenItem, options.onOpenWorkbenchThread]);

  useEffect(() => {
    const bump = (): void => {
      const nextHash = readCurrentHash();
      if (!nextHash) handledKeyRef.current = null;
      setHashState((prev) => ({ hash: nextHash, seq: prev.seq + 1 }));
    };
    window.addEventListener("hashchange", bump);
    window.addEventListener("pair-overlay:route-changed", bump);
    return (): void => {
      window.removeEventListener("hashchange", bump);
      window.removeEventListener("pair-overlay:route-changed", bump);
    };
  }, []);

  useEffect(() => {
    const target = parseOverlayHashTarget(hashState.hash);
    if (!target || target.kind === "element") return;

    const handlingKey = `${currentRoute}|${hashState.hash}|${hashState.seq}`;
    if (handledKeyRef.current === handlingKey) return;

    const matched =
      target.kind === "note"
        ? feedback.notes.find((n) => n.id === target.id)
        : feedback.threads.find((t) => t.id === target.id);
    if (matched) {
      handledKeyRef.current = handlingKey;
      openOrRedirectAnchoredItem({
        kind: target.kind,
        id: matched.id,
        anchor: matched.anchor,
        artifactId,
        currentRoute,
        onOpenItem: callbacksRef.current.onOpenItem,
      });
      return;
    }

    if (target.kind === "thread" && hydrated) {
      handledKeyRef.current = handlingKey;
      clearOverlayHash();
      callbacksRef.current.onOpenWorkbenchThread(target.id);
    }
  }, [
    artifactId,
    currentRoute,
    feedback.notes,
    feedback.threads,
    hydrated,
    hashState,
  ]);
}
