/**
 * Hooks for the Floating Command Sheet: loading local artifact index entries
 * and revision snapshot summaries (gracefully handling 404/offline servers),
 * and dismissing floating footer menus on outside pointerdown or Escape.
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import type {
  ArtifactFormat,
  ArtifactIndexEntry,
  SnapshotSummary,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  attachDelayedSendUnloadFlush,
  createDelayedSendQueue,
  type DelayedSendCommitOptions,
  type DelayedSendEntry,
  type DelayedSendQueue,
} from "../state/delayedSend.ts";
import { resolveArtifactsIndexUrl } from "../transport.ts";
import { isNeedsAnswerItem, type WorkbenchItem } from "./workbenchTypes.ts";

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
      event.stopImmediatePropagation();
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

export function useDelayedSendController(
  commitFn: (
    entry: DelayedSendEntry,
    opts?: DelayedSendCommitOptions,
  ) => Promise<boolean>,
): {
  readonly queue: DelayedSendQueue;
  readonly entries: readonly DelayedSendEntry[];
  readonly activeToast: DelayedSendEntry | null;
} {
  const [snapshot, setSnapshot] = useState<{
    entries: readonly DelayedSendEntry[];
    activeToast: DelayedSendEntry | null;
  }>({ entries: [], activeToast: null });

  const [queue] = useState<DelayedSendQueue>(() => {
    const created = createDelayedSendQueue({
      delayMs: 0,
      onCommit: async () => false,
      onChange: () => {
        setSnapshot({
          entries: created.getEntries(),
          activeToast: null,
        });
      },
    });
    return created;
  });

  useEffect(() => {
    queue.setCommitHandler(commitFn);
  }, [queue, commitFn]);

  useEffect(() => attachDelayedSendUnloadFlush(queue), [queue]);

  return {
    queue,
    entries: snapshot.entries,
    activeToast: snapshot.activeToast,
  };
}
