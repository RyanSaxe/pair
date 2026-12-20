/**
 * Hooks for the Floating Command Sheet: loading local artifact index entries
 * and revision snapshot summaries (gracefully handling 404/offline servers),
 * and dismissing floating footer menus on outside pointerdown or Escape.
 */
import { useEffect, useState, type RefObject } from "react";
import type {
  ArtifactFormat,
  ArtifactIndexEntry,
  SnapshotSummary,
} from "@ryansaxe/pair-protocol/overlay-types";
import { resolveArtifactsIndexUrl } from "../transport.ts";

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

export function useKeyboardInsetVar(
  scrimRef: RefObject<HTMLDivElement | null>,
  dialogRef: RefObject<HTMLDialogElement | null>,
  isPhone: () => boolean,
): void {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return undefined;
    let rafId: number | null = null;
    const apply = (): void => {
      rafId = null;
      const scrim = scrimRef.current;
      const dlg = dialogRef.current;
      if (!dlg) return;
      const kb = Math.max(0, Math.round(window.innerHeight - vv.height));
      const keyboardOpen = kb > 100;
      const visibleTop = Math.max(0, Math.round(vv.offsetTop));
      if (scrim && isPhone()) {
        scrim.style.height = keyboardOpen ? `${Math.round(vv.height)}px` : "";
        scrim.style.top = keyboardOpen ? `${visibleTop}px` : "";
        scrim.style.bottom = keyboardOpen ? "auto" : "";
        scrim.style.setProperty("--kb", "0px");
        dlg.style.setProperty("--kb", "0px");
        return;
      }
      const val = keyboardOpen ? `${kb}px` : "0px";
      dlg.style.setProperty("--kb", val);
      scrim?.style.setProperty("--kb", val);
    };
    const sync = (): void => {
      if (rafId === null) rafId = window.requestAnimationFrame(apply);
    };
    let lastOffsetTop = vv.offsetTop;
    const onVvScroll = (): void => {
      const nextOffsetTop = vv.offsetTop;
      const offsetChanged = Math.abs(nextOffsetTop - lastOffsetTop) > 1;
      lastOffsetTop = nextOffsetTop;
      if (window.innerHeight - vv.height > 100 || offsetChanged) sync();
    };
    apply();
    vv.addEventListener("resize", sync);
    vv.addEventListener("scroll", onVvScroll);
    return (): void => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      vv.removeEventListener("resize", sync);
      vv.removeEventListener("scroll", onVvScroll);
    };
  }, [scrimRef, dialogRef, isPhone]);
}
