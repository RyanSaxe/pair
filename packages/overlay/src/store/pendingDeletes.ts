/** Delayed note deletion with undo, and flushing it before a send or unload. */
import type {
  FeedbackState,
  OverlayConfig,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  UNDO_DELETE_DURATION_MS,
  type UndoDeleteToast,
} from "../console/statusModel.ts";
import { computeItemNumbers } from "../lib/dom.ts";
import type { OverlayTransport } from "../transport.ts";
import type { OverlayStore } from "./overlayStore.ts";

interface PendingDelete {
  readonly timerId: number;
  readonly noteNumber: number;
  readonly updatedAt: string;
}

export function createPendingDeletes(deps: {
  readonly store: OverlayStore;
  readonly config: OverlayConfig;
  readonly transport: OverlayTransport;
  readonly reportError: (message: string) => void;
}) {
  const { store, transport } = deps;
  const pending = new Map<string, PendingDelete>();
  const inFlight = new Map<string, Promise<void>>();

  const latestToast = (): UndoDeleteToast | null => {
    const latest = Array.from(pending).at(-1);
    return latest
      ? { noteId: latest[0], noteNumber: latest[1].noteNumber }
      : null;
  };
  const forget = (noteId: string): void => {
    window.clearTimeout(pending.get(noteId)?.timerId);
    pending.delete(noteId);
  };
  const cancel = (noteIds: readonly string[]): void => {
    for (const noteId of noteIds) forget(noteId);
    store.dispatch({
      type: "remove_pending_deletes",
      noteIds,
      toast: latestToast(),
    });
  };

  const sendDelete = async (noteId: string): Promise<void> => {
    try {
      await transport.send({ type: "delete_note", noteId });
    } catch (err: unknown) {
      const alreadyGone = err instanceof Error && err.message.includes("(404)");
      if (!alreadyGone) throw err;
    } finally {
      inFlight.delete(noteId);
      store.dispatch({ type: "remove_pending_deletes", noteIds: [noteId] });
    }
  };
  const execute = (noteId: string): Promise<void> => {
    const existing = inFlight.get(noteId);
    if (existing) return existing;
    if (pending.has(noteId)) {
      forget(noteId);
      store.patch({ undoDelete: latestToast() });
    }
    const task = sendDelete(noteId);
    inFlight.set(noteId, task);
    return task;
  };

  return {
    deleteNote: (noteId: string, immediate?: boolean): void => {
      if (immediate) {
        store.dispatch({ type: "add_pending_delete", noteId });
        void execute(noteId).catch(() => undefined);
        return;
      }
      if (pending.has(noteId)) return;
      const { feedback, rawFeedback } = store.getState();
      const noteNumber =
        computeItemNumbers(
          feedback.notes,
          feedback.threads,
          feedback.artifactId,
        ).get(noteId) ?? 1;
      const updatedAt =
        rawFeedback.notes.find((n) => n.id === noteId)?.updatedAt ?? "";
      const timerId = window.setTimeout(() => {
        void execute(noteId).catch(() =>
          deps.reportError("Could not delete note. Check connection."),
        );
      }, UNDO_DELETE_DURATION_MS);
      pending.set(noteId, { timerId, noteNumber, updatedAt });
      store.dispatch({
        type: "add_pending_delete",
        noteId,
        toast: { noteId, noteNumber },
      });
    },
    cancel: (noteId: string): void => cancel([noteId]),
    /** Drops deletes whose note was sent, edited, or removed elsewhere. */
    reconcile: (next: FeedbackState): void => {
      const stale = Array.from(pending.keys()).filter((noteId) => {
        const remote = next.notes.find((n) => n.id === noteId);
        return (
          !remote ||
          Boolean(remote.submittedIn) ||
          remote.updatedAt !== pending.get(noteId)?.updatedAt
        );
      });
      if (stale.length > 0) cancel(stale);
    },
    flush: async (): Promise<void> => {
      const tasks = [...inFlight.values(), ...[...pending.keys()].map(execute)];
      if (tasks.length === 0) return;
      store.patch({ undoDelete: null });
      await Promise.all(tasks);
    },
    flushOnUnload: (): void => {
      for (const noteId of pending.keys()) {
        void window
          .fetch(`${deps.config.apiBase}/notes/${encodeURIComponent(noteId)}`, {
            method: "DELETE",
            keepalive: true,
          })
          .catch(() => undefined);
        forget(noteId);
      }
    },
    dispose: (): void => {
      for (const noteId of pending.keys()) forget(noteId);
    },
  };
}
