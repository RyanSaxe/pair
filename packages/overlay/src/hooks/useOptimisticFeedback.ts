/**
 * React hook owning pending optimistic feedback mutations (notes, note edits,
 * Ask threads, and thread replies) and reconciling them into server
 * FeedbackState when HTTP responses settle.
 */
import {
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import type {
  FeedbackState,
  Note,
  Thread,
  ThreadMessage,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  EMPTY_OPTIMISTIC,
  upsertServerNote,
  upsertServerThread,
  upsertServerThreadMessage,
  type OptimisticFeedbackState,
  type OptimisticNotePatch,
} from "../state/optimistic.ts";

export interface OptimisticFeedbackController {
  state: OptimisticFeedbackState;
  getState: () => OptimisticFeedbackState;
  addNote: (note: Note) => void;
  resolveNote: (tempId: string, saved?: Note) => void;
  patchNote: (
    noteId: string,
    patch: OptimisticNotePatch | null,
    saved?: Note,
  ) => void;
  addThread: (thread: Thread) => void;
  resolveThread: (tempId: string, saved?: Thread) => void;
  addThreadMessage: (threadId: string, msg: ThreadMessage) => void;
  resolveThreadMessage: (
    threadId: string,
    tempId: string,
    saved?: ThreadMessage,
  ) => void;
}

export function useOptimisticFeedback(
  setFeedback: Dispatch<SetStateAction<FeedbackState>>,
): OptimisticFeedbackController {
  const [state, setState] = useState<OptimisticFeedbackState>(EMPTY_OPTIMISTIC);
  const stateRef = useRef<OptimisticFeedbackState>(EMPTY_OPTIMISTIC);

  const updateState = (
    updater: (prev: OptimisticFeedbackState) => OptimisticFeedbackState,
  ): void => {
    const next = updater(stateRef.current);
    stateRef.current = next;
    setState(next);
  };

  const getState = useCallback((): OptimisticFeedbackState => {
    return stateRef.current;
  }, []);

  const addNote = (note: Note): void => {
    updateState((prev) => ({ ...prev, notes: [...prev.notes, note] }));
  };

  const resolveNote = (tempId: string, saved?: Note): void => {
    if (saved) setFeedback((prev) => upsertServerNote(prev, saved));
    updateState((prev) => ({
      ...prev,
      notes: prev.notes.filter((n) => n.id !== tempId),
    }));
  };

  const patchNote = (
    noteId: string,
    patch: OptimisticNotePatch | null,
    saved?: Note,
  ): void => {
    if (saved) {
      setFeedback((prev) => ({
        ...prev,
        notes: prev.notes.map((n) => (n.id === saved.id ? saved : n)),
      }));
    }
    updateState((prev) => {
      const nextPatches = new Map(prev.notePatches);
      if (patch) nextPatches.set(noteId, patch);
      else nextPatches.delete(noteId);
      return { ...prev, notePatches: nextPatches };
    });
  };

  const addThread = (thread: Thread): void => {
    updateState((prev) => ({ ...prev, threads: [...prev.threads, thread] }));
  };

  const resolveThread = (tempId: string, saved?: Thread): void => {
    if (saved) setFeedback((prev) => upsertServerThread(prev, saved));
    updateState((prev) => ({
      ...prev,
      threads: prev.threads.filter((t) => t.id !== tempId),
    }));
  };

  const addThreadMessage = (threadId: string, msg: ThreadMessage): void => {
    updateState((prev) => {
      const nextMap = new Map(prev.threadMessages);
      const list = nextMap.get(threadId) ?? [];
      nextMap.set(threadId, [...list, msg]);
      return { ...prev, threadMessages: nextMap };
    });
  };

  const resolveThreadMessage = (
    threadId: string,
    tempId: string,
    saved?: ThreadMessage,
  ): void => {
    if (saved) {
      setFeedback((prev) => upsertServerThreadMessage(prev, threadId, saved));
    }
    updateState((prev) => {
      const list = prev.threadMessages.get(threadId);
      if (!list) return prev;
      const filtered = list.filter((m) => m.id !== tempId);
      const nextMap = new Map(prev.threadMessages);
      if (filtered.length > 0) nextMap.set(threadId, filtered);
      else nextMap.delete(threadId);
      return { ...prev, threadMessages: nextMap };
    });
  };

  return {
    state,
    getState,
    addNote,
    resolveNote,
    patchNote,
    addThread,
    resolveThread,
    addThreadMessage,
    resolveThreadMessage,
  };
}
