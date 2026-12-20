/**
 * Consumes a cross-route pending-open request or unsaved new draft stored in
 * sessionStorage before navigation and opens/rehydrates it once the
 * destination route mounts.
 */
import { useEffect, useRef } from "react";
import type { FeedbackState } from "@ryansaxe/pair-protocol/overlay-types";
import {
  anchorMatchesRoute,
  consumePendingDraft,
  consumePendingOpen,
  currentNormalizedRoute,
  type PendingNewDraft,
  type PendingOpenItem,
} from "../route.ts";

export function usePendingOpen(options: {
  artifactId: string;
  feedback: FeedbackState;
  onOpen: (kind: "note" | "thread", id: string) => void;
  onRestoreDraft?: (pending: PendingNewDraft) => void;
}): void {
  const initializedRef = useRef(false);
  const pendingRef = useRef<PendingOpenItem | null>(null);
  const onOpenRef = useRef(options.onOpen);
  const onRestoreDraftRef = useRef(options.onRestoreDraft);

  useEffect(() => {
    onOpenRef.current = options.onOpen;
    onRestoreDraftRef.current = options.onRestoreDraft;
  }, [options.onOpen, options.onRestoreDraft]);

  useEffect(() => {
    if (!initializedRef.current) {
      initializedRef.current = true;
      pendingRef.current = consumePendingOpen(options.artifactId);
      const pendingDraft = consumePendingDraft(options.artifactId);
      if (
        pendingDraft &&
        anchorMatchesRoute(
          pendingDraft.anchor,
          currentNormalizedRoute(options.artifactId),
          options.artifactId,
        )
      ) {
        onRestoreDraftRef.current?.(pendingDraft);
      }
    }
    const item = pendingRef.current;
    if (!item) return;
    const exists =
      item.kind === "note"
        ? options.feedback.notes.some((n) => n.id === item.id)
        : options.feedback.threads.some((t) => t.id === item.id);
    if (!exists) return;
    pendingRef.current = null;
    onOpenRef.current(item.kind, item.id);
  }, [options.artifactId, options.feedback.notes, options.feedback.threads]);
}
