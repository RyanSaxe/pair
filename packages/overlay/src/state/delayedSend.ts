/**
 * Real client-side delayed-send queue (3.5s) with Undo and flush-on-close.
 * Nothing reaches the server until the timer fires or an explicit flush runs.
 */
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";

export const DELAYED_SEND_MS = 3500;

export type DelayedSendStatus = "pending" | "sending" | "failed";

export interface DelayedSendPayload {
  readonly targetId: string;
  readonly threadId: string;
  readonly text: string;
  readonly selectedOptionId?: string;
  readonly attachments?: readonly Attachment[];
  readonly previousDraft: string;
  readonly previousAttachments?: readonly Attachment[];
  readonly toastLabel: string;
}

export interface DelayedSendEntry extends DelayedSendPayload {
  readonly id: string;
  readonly createdAt: string;
  readonly status: DelayedSendStatus;
}

export interface UndoResult {
  readonly targetId: string;
  readonly threadId: string;
  readonly restoredDraft: string;
  readonly restoredAttachments: readonly Attachment[];
  readonly selectedOptionId?: string;
}

export interface DelayedSendQueue {
  schedule(payload: DelayedSendPayload): DelayedSendEntry;
  undo(entryId?: string): UndoResult | null;
  flushAll(): Promise<void>;
  retry(entryId: string): Promise<void>;
  setCommitHandler(fn: (entry: DelayedSendEntry) => Promise<boolean>): void;
  getEntries(): readonly DelayedSendEntry[];
  getActiveToast(): DelayedSendEntry | null;
  dispose(): void;
}

export type TimerHandle = ReturnType<typeof setTimeout>;

export interface DelayedSendTimers {
  readonly setTimeout: (fn: () => void, ms: number) => TimerHandle;
  readonly clearTimeout: (id: TimerHandle) => void;
}

export interface DelayedSendQueueOptions {
  readonly delayMs?: number;
  readonly onCommit: (entry: DelayedSendEntry) => Promise<boolean>;
  readonly onChange: () => void;
  readonly timers?: DelayedSendTimers;
}

const DEFAULT_TIMERS: DelayedSendTimers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id),
};

export function createDelayedSendQueue(
  options: DelayedSendQueueOptions,
): DelayedSendQueue {
  const delayMs = options.delayMs ?? DELAYED_SEND_MS;
  const timers = options.timers ?? DEFAULT_TIMERS;
  let commitHandler = options.onCommit;
  let seq = 0;
  let entries: DelayedSendEntry[] = [];
  const timerIds = new Map<string, TimerHandle>();

  const clearEntryTimer = (id: string): void => {
    const handle = timerIds.get(id);
    if (handle !== undefined) {
      timers.clearTimeout(handle);
      timerIds.delete(id);
    }
  };

  const setStatus = (id: string, status: DelayedSendStatus): void => {
    entries = entries.map((item) =>
      item.id === id ? { ...item, status } : item,
    );
    options.onChange();
  };

  const removeEntry = (id: string): void => {
    entries = entries.filter((item) => item.id !== id);
    options.onChange();
  };

  const commitEntry = async (id: string): Promise<void> => {
    clearEntryTimer(id);
    const current = entries.find((item) => item.id === id);
    if (!current || current.status === "sending") return;
    setStatus(id, "sending");
    let ok = false;
    try {
      ok = await commitHandler(current);
    } catch {
      ok = false;
    }
    if (ok) {
      removeEntry(id);
      return;
    }
    if (entries.some((item) => item.id === id)) {
      setStatus(id, "failed");
    }
  };

  const flushPending = (): Promise<void> => {
    const pending = entries
      .filter((item) => item.status === "pending")
      .map((item) => item.id);
    if (pending.length === 0) return Promise.resolve();
    return Promise.all(pending.map((id) => commitEntry(id))).then(
      () => undefined,
    );
  };

  return {
    schedule(payload: DelayedSendPayload): DelayedSendEntry {
      void flushPending();
      seq += 1;
      const entry: DelayedSendEntry = {
        ...payload,
        id: `pending-send-${seq}`,
        createdAt: new Date().toISOString(),
        status: "pending",
      };
      entries = [...entries, entry];
      const handle = timers.setTimeout(() => {
        void commitEntry(entry.id);
      }, delayMs);
      timerIds.set(entry.id, handle);
      options.onChange();
      return entry;
    },

    undo(entryId?: string): UndoResult | null {
      const target = entryId
        ? entries.find(
            (item) => item.id === entryId && item.status === "pending",
          )
        : entries.toReversed().find((item) => item.status === "pending");
      if (!target) return null;
      clearEntryTimer(target.id);
      removeEntry(target.id);
      return {
        targetId: target.targetId,
        threadId: target.threadId,
        restoredDraft: target.previousDraft,
        restoredAttachments:
          target.previousAttachments ?? target.attachments ?? [],
        selectedOptionId: target.selectedOptionId,
      };
    },

    flushAll(): Promise<void> {
      return flushPending();
    },

    retry(entryId: string): Promise<void> {
      const target = entries.find(
        (item) => item.id === entryId && item.status === "failed",
      );
      if (!target) return Promise.resolve();
      return commitEntry(entryId);
    },

    setCommitHandler(fn: (entry: DelayedSendEntry) => Promise<boolean>): void {
      commitHandler = fn;
    },

    getEntries(): readonly DelayedSendEntry[] {
      return entries;
    },

    getActiveToast(): DelayedSendEntry | null {
      return (
        entries.toReversed().find((item) => item.status === "pending") ?? null
      );
    },

    dispose(): void {
      for (const id of Array.from(timerIds.keys())) {
        clearEntryTimer(id);
      }
    },
  };
}
