/**
 * Consumes a cross-route pending-open request stored in sessionStorage before
 * navigation and opens the target note or thread once feedback loads on the
 * destination route.
 */
import { useEffect, useRef } from "react";
import type { FeedbackState } from "@ryansaxe/pair-protocol/overlay-types";
import { consumePendingOpen, type PendingOpenItem } from "../route.ts";

export function usePendingOpen(options: {
  artifactId: string;
  feedback: FeedbackState;
  onOpen: (kind: "note" | "thread", id: string) => void;
}): void {
  const initializedRef = useRef(false);
  const pendingRef = useRef<PendingOpenItem | null>(null);
  const onOpenRef = useRef(options.onOpen);

  useEffect(() => {
    onOpenRef.current = options.onOpen;
  }, [options.onOpen]);

  useEffect(() => {
    if (!initializedRef.current) {
      initializedRef.current = true;
      pendingRef.current = consumePendingOpen(options.artifactId);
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
