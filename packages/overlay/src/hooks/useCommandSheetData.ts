/**
 * Hooks for the Floating Command Sheet: loading local artifact index entries
 * and revision snapshot summaries (gracefully handling 404/offline servers),
 * and dismissing floating footer menus on outside pointerdown or Escape.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type {
  ArtifactFormat,
  ArtifactIndexEntry,
  Attachment,
  SnapshotSummary,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  applyDomSearchHighlights,
  setActiveDomHighlight,
} from "../searchDomHighlight.ts";
import { notificationMatchesThread } from "../state/notifications.ts";
import { resolveArtifactsIndexUrl } from "../transport.ts";
import {
  isNeedsAnswerItem,
  type WorkbenchItem,
  type WorkbenchThreadItem,
} from "./workbenchTypes.ts";

export interface CommandSheetRemoteData {
  artifacts: ArtifactIndexEntry[];
  artifactsLoaded: boolean;
}

function toRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? { ...value }
    : null;
}

function stringField(rec: Record<string, unknown>, key: string): string | null {
  const val = rec[key];
  return typeof val === "string" ? val : null;
}

function numberField(rec: Record<string, unknown>, key: string): number {
  const val = rec[key];
  return typeof val === "number" ? val : 0;
}

function parseFormat(raw: unknown): ArtifactFormat {
  if (raw === "html" || raw === "tsx" || raw === "proxy") return raw;
  return "html";
}

function parseArtifactEntry(raw: unknown): ArtifactIndexEntry | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const artifactId = stringField(rec, "artifactId");
  const title = stringField(rec, "title");
  const url = stringField(rec, "url");
  const updatedAt = stringField(rec, "updatedAt");
  if (!artifactId || !title || !url || !updatedAt) return null;
  return {
    artifactId,
    title,
    format: parseFormat(rec.format),
    url,
    updatedAt,
    revision: typeof rec.revision === "number" ? rec.revision : 1,
    unreadCount: numberField(rec, "unreadCount"),
    draftCount: numberField(rec, "draftCount"),
  };
}

function parseSnapshotSummary(raw: unknown): SnapshotSummary | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const updatedAt = stringField(rec, "updatedAt");
  const title = stringField(rec, "title");
  if (typeof rec.revision !== "number" || !updatedAt || !title) return null;
  return {
    revision: rec.revision,
    format: rec.format === "tsx" ? "tsx" : "html",
    updatedAt,
    title,
  };
}

async function fetchJsonArray(url: string): Promise<unknown[] | null> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const parsed: unknown = await res.json();
    if (Array.isArray(parsed)) return parsed;
    const rec = toRecord(parsed);
    if (rec && Array.isArray(rec.artifacts)) return rec.artifacts;
    if (rec && Array.isArray(rec.snapshots)) return rec.snapshots;
    return null;
  } catch {
    return null;
  }
}

export function useCommandSheetData(
  apiBase: string,
  revision: number,
): CommandSheetRemoteData {
  const [artifacts, setArtifacts] = useState<ArtifactIndexEntry[]>([]);
  const [artifactsLoaded, setArtifactsLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    const artifactsUrl = resolveArtifactsIndexUrl(apiBase) + "?rev=" + revision;

    void fetchJsonArray(artifactsUrl).then((list) => {
      if (!active) return;
      if (list) {
        const parsed = list
          .map(parseArtifactEntry)
          .filter((item): item is ArtifactIndexEntry => item !== null);
        setArtifacts(parsed);
      }
      setArtifactsLoaded(true);
    });

    return (): void => {
      active = false;
    };
  }, [apiBase, revision]);
  return { artifacts, artifactsLoaded };
}

export function usePageVersions(
  apiBase: string,
  revision: number | null,
): number[] {
  const [versions, setVersions] = useState<number[]>([]);
  useEffect(() => {
    let active = true;
    void fetchJsonArray(apiBase + "/snapshots").then((list) => {
      if (!active || !list) return;
      const revisions = list
        .map(parseSnapshotSummary)
        .filter((item): item is SnapshotSummary => item !== null)
        .map((item) => item.revision);
      const current = revision ?? Math.max(...revisions);
      setVersions(
        revisions.filter((n) => n < current).toSorted((a, b) => b - a),
      );
    });
    return (): void => {
      active = false;
    };
  }, [apiBase, revision]);

  return versions;
}

export function useMenuDismiss(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>,
  onDismiss: (viaKeyboard: boolean) => void,
): void {
  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (event: PointerEvent): void => {
      const el = containerRef.current;
      if (!el || event.composedPath().includes(el)) return;
      onDismiss(false);
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onDismiss(true);
    };
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    return (): void => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open, containerRef, onDismiss]);
}

export function markThreadNotificationsRead(
  threadId: string,
  notifications: readonly NotificationItem[],
  onMarkNotificationRead: (id: string) => void,
): void {
  const threadIds = new Set([threadId]);
  for (const notif of notifications) {
    if (notif.unread && notificationMatchesThread(notif, threadIds)) {
      onMarkNotificationRead(notif.id);
    }
  }
}

export interface PendingWorkbenchReplyPayload {
  readonly targetId: string;
  readonly threadId: string;
  readonly text: string;
  readonly selectedOptionId?: string;
  readonly attachments?: readonly Attachment[];
}

export interface PendingWorkbenchReply extends PendingWorkbenchReplyPayload {
  readonly id: string;
  readonly status: "sending" | "failed";
  readonly createdAt: string;
}

export async function commitWorkbenchReply(opts: {
  readonly entry: PendingWorkbenchReply;
  readonly artifactId: string;
  readonly notifications: readonly NotificationItem[];
  readonly sendCrossTargetReply: (input: {
    targetId: string;
    threadId: string;
    text: string;
    selectedOptionId?: string;
    attachments?: readonly Attachment[];
    keepalive?: boolean;
  }) => Promise<{ readonly ok: boolean; readonly notFound?: boolean }>;
  readonly onReplyThread: (
    threadId: string,
    text: string,
    attachments: Attachment[],
  ) => void;
  readonly onMarkNotificationRead: (id: string) => void;
  readonly onMarkThreadRead: (threadId: string) => void;
}): Promise<boolean> {
  const { entry } = opts;
  const result = await opts.sendCrossTargetReply({
    targetId: entry.targetId,
    threadId: entry.threadId,
    text: entry.text,
    selectedOptionId: entry.selectedOptionId,
    attachments: entry.attachments,
  });
  if (result.ok) {
    markThreadNotificationsRead(
      entry.threadId,
      opts.notifications,
      opts.onMarkNotificationRead,
    );
    if (entry.targetId === opts.artifactId) {
      opts.onMarkThreadRead(entry.threadId);
    }
    return true;
  }
  if (
    result.notFound &&
    entry.targetId === opts.artifactId &&
    !entry.selectedOptionId
  ) {
    opts.onReplyThread(entry.threadId, entry.text, [
      ...(entry.attachments ?? []),
    ]);
    markThreadNotificationsRead(
      entry.threadId,
      opts.notifications,
      opts.onMarkNotificationRead,
    );
    opts.onMarkThreadRead(entry.threadId);
    return true;
  }
  return false;
}

export function resolveWorkbenchThread(opts: {
  readonly item: WorkbenchThreadItem;
  readonly notifications: readonly NotificationItem[];
  readonly onMarkNotificationRead: (id: string) => void;
  readonly onMarkThreadRead: (threadId: string) => void;
  readonly onResolveLocal: (threadId: string, resolved: boolean) => void;
  readonly onPatchRemote: (input: {
    targetId: string;
    threadId: string;
    resolved: boolean;
  }) => Promise<boolean>;
}): void {
  const nextResolved = !opts.item.resolved;
  if (nextResolved) {
    markThreadNotificationsRead(
      opts.item.threadId,
      opts.notifications,
      opts.onMarkNotificationRead,
    );
    if (opts.item.isLocal) opts.onMarkThreadRead(opts.item.threadId);
  }
  if (opts.item.isLocal) {
    opts.onResolveLocal(opts.item.threadId, nextResolved);
  } else {
    void opts.onPatchRemote({
      targetId: opts.item.targetId,
      threadId: opts.item.threadId,
      resolved: nextResolved,
    });
  }
}

function centerMatchInsideScroll(
  container: HTMLElement,
  activeEl: HTMLElement,
): void {
  const box = container.getBoundingClientRect();
  const hit = activeEl.getBoundingClientRect();
  if (box.height <= 0) return;
  const delta = hit.top - box.top - box.height / 2 + hit.height / 2;
  container.scrollTop = Math.max(0, container.scrollTop + delta);
}

export function useWorkbenchMatchNav(
  searchText: string,
  isHubsView: boolean,
): {
  readonly matchTotal: number;
  readonly matchIndex: number;
  readonly matchStep: { readonly seq: number; readonly delta: -1 | 1 };
  readonly onStepMatch: ((delta: -1 | 1) => void) | undefined;
  readonly setMatchState: (state: {
    readonly total: number;
    readonly active: number;
  }) => void;
} {
  const [matchState, setMatchState] = useState<{
    readonly total: number;
    readonly active: number;
  }>({ total: 0, active: 0 });
  const [matchStep, setMatchStep] = useState<{
    readonly seq: number;
    readonly delta: -1 | 1;
  }>({ seq: 0, delta: 1 });
  const stepMatch = useCallback((delta: -1 | 1): void => {
    setMatchStep((prev) => ({ seq: prev.seq + 1, delta }));
  }, []);
  const active = searchText.trim().length > 0 && !isHubsView;
  return {
    matchTotal: active ? matchState.total : 0,
    matchIndex: matchState.active,
    matchStep,
    onStepMatch: active ? stepMatch : undefined,
    setMatchState,
  };
}

export function useDomSearchMatchStepper(opts: {
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly enabled: boolean;
  readonly itemKey: string;
  readonly query: string;
  readonly contentVersion: number;
  readonly matchStep?: { readonly seq: number; readonly delta: -1 | 1 };
  readonly onMatchStateChange?: (state: {
    readonly total: number;
    readonly active: number;
  }) => void;
}): void {
  const {
    scrollRef,
    enabled,
    itemKey,
    query,
    contentVersion,
    matchStep,
    onMatchStateChange,
  } = opts;
  const totalRef = useRef(0);
  const activeIdxRef = useRef(0);
  const lastSeqRef = useRef(matchStep?.seq ?? 0);
  const onChangeRef = useRef(onMatchStateChange);

  useEffect(() => {
    onChangeRef.current = onMatchStateChange;
  });

  useEffect(() => {
    const el = scrollRef.current;
    const trimmed = query.trim();
    if (!enabled || !el || !trimmed || !itemKey || contentVersion < 0) {
      totalRef.current = 0;
      activeIdxRef.current = 0;
      if (enabled) onChangeRef.current?.({ total: 0, active: 0 });
      return undefined;
    }
    const handle = applyDomSearchHighlights(el, trimmed, 0);
    totalRef.current = handle.total;
    activeIdxRef.current = 0;
    onChangeRef.current?.({ total: handle.total, active: 0 });
    const rafId = handle.activeEl
      ? window.requestAnimationFrame(() => {
          if (handle.activeEl && el.isConnected) {
            centerMatchInsideScroll(el, handle.activeEl);
          }
        })
      : 0;
    return (): void => {
      if (rafId) window.cancelAnimationFrame(rafId);
      handle.cleanup();
    };
  }, [scrollRef, enabled, itemKey, query, contentVersion]);

  useEffect(() => {
    if (!enabled || !matchStep || matchStep.seq === lastSeqRef.current) return;
    lastSeqRef.current = matchStep.seq;
    const el = scrollRef.current;
    const total = totalRef.current;
    if (!el || total <= 0) return;
    const nextIdx = (activeIdxRef.current + matchStep.delta + total) % total;
    activeIdxRef.current = nextIdx;
    const activeEl = setActiveDomHighlight(el, nextIdx);
    if (activeEl) centerMatchInsideScroll(el, activeEl);
    onChangeRef.current?.({ total, active: nextIdx });
  }, [scrollRef, enabled, matchStep]);
}

export function useActivePaneSync(opts: {
  readonly paneVisible: boolean;
  readonly selected: WorkbenchItem | null;
  readonly markItemRead: (item: WorkbenchItem) => void;
  readonly onActiveThreadChange?: (threadId: string | null) => void;
}): void {
  const { paneVisible, selected, markItemRead, onActiveThreadChange } = opts;
  const selectedRef = useRef(selected);
  const markItemReadRef = useRef(markItemRead);
  const onActiveThreadChangeRef = useRef(onActiveThreadChange);
  useEffect(() => {
    selectedRef.current = selected;
    markItemReadRef.current = markItemRead;
    onActiveThreadChangeRef.current = onActiveThreadChange;
  });

  const selectedItemKey = selected?.key ?? null;
  const shouldAutoMarkRead =
    paneVisible &&
    selected !== null &&
    selected.unread &&
    !isNeedsAnswerItem(selected);
  const activePaneThreadId =
    paneVisible && selected?.kind === "thread" ? selected.threadId : null;

  useEffect(() => {
    if (!shouldAutoMarkRead || !selectedItemKey) return undefined;
    const markIfVisible = (): void => {
      if (document.visibilityState !== "visible") return;
      const item = selectedRef.current;
      if (item && item.key === selectedItemKey) {
        markItemReadRef.current(item);
      }
    };
    markIfVisible();
    document.addEventListener("visibilitychange", markIfVisible);
    return (): void => {
      document.removeEventListener("visibilitychange", markIfVisible);
    };
  }, [shouldAutoMarkRead, selectedItemKey]);

  useEffect(() => {
    onActiveThreadChangeRef.current?.(activePaneThreadId);
  }, [activePaneThreadId]);

  useEffect(
    () => (): void => {
      onActiveThreadChangeRef.current?.(null);
    },
    [],
  );
}

export function usePendingWorkbenchReplies(
  commitFn: (entry: PendingWorkbenchReply) => Promise<boolean>,
): {
  readonly entries: readonly PendingWorkbenchReply[];
  readonly send: (payload: PendingWorkbenchReplyPayload) => void;
  readonly retry: (entryId: string) => void;
} {
  const [entries, setEntries] = useState<readonly PendingWorkbenchReply[]>([]);
  const entriesRef = useRef(entries);
  const commitRef = useRef(commitFn);
  const seqRef = useRef(0);

  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  useEffect(() => {
    commitRef.current = commitFn;
  }, [commitFn]);

  const commitEntry = useCallback(async (entry: PendingWorkbenchReply) => {
    let ok = false;
    try {
      ok = await commitRef.current(entry);
    } catch {
      ok = false;
    }
    setEntries((prev) =>
      ok
        ? prev.filter((item) => item.id !== entry.id)
        : prev.map((item) =>
            item.id === entry.id ? { ...item, status: "failed" } : item,
          ),
    );
  }, []);

  const send = useCallback(
    (payload: PendingWorkbenchReplyPayload): void => {
      seqRef.current += 1;
      const entry: PendingWorkbenchReply = {
        ...payload,
        id: `wb-send-${seqRef.current}`,
        status: "sending",
        createdAt: new Date().toISOString(),
      };
      setEntries((prev) => [...prev, entry]);
      void commitEntry(entry);
    },
    [commitEntry],
  );

  const retry = useCallback(
    (entryId: string): void => {
      const target = entriesRef.current.find(
        (item) => item.id === entryId && item.status === "failed",
      );
      if (!target) return;
      const next: PendingWorkbenchReply = { ...target, status: "sending" };
      setEntries((prev) =>
        prev.map((item) => (item.id === entryId ? next : item)),
      );
      void commitEntry(next);
    },
    [commitEntry],
  );

  return { entries, send, retry };
}
