/**
 * Tracks the active and last-visited hub IDs in localStorage so the Cross-Hub
 * Switcher can preselect `Last visited` and toggle between two hubs via J -> Enter,
 * and keeps live route-updated overlay config (readOnlyNotes, outline, revision)
 * in sync across host SPA navigations.
 */
import { useEffect, useState } from "react";
import type {
  OverlayConfig,
  OverlayOutlineConfig,
  SendIntentOption,
} from "@ryansaxe/pair-protocol/overlay-types";

import { readStorageJson, writeStorageJson } from "./storage.ts";

const HUB_VISIT_STORAGE_KEY = "pair-overlay:hub-visit";

interface StoredHubVisit {
  readonly currentId: string;
  readonly lastVisitedId: string | null;
}

function readStoredHubVisit(): StoredHubVisit | null {
  const parsed = readStorageJson("local", HUB_VISIT_STORAGE_KEY);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const currentId: unknown = Reflect.get(parsed, "currentId");
  const lastVisitedId: unknown = Reflect.get(parsed, "lastVisitedId");
  if (typeof currentId !== "string" || !currentId) return null;
  return {
    currentId,
    lastVisitedId:
      typeof lastVisitedId === "string" && lastVisitedId.length > 0
        ? lastVisitedId
        : null,
  };
}

export function recordHubVisit(artifactId: string): void {
  if (!artifactId) return;
  const prev = readStoredHubVisit();
  if (prev && prev.currentId === artifactId) return;
  const next: StoredHubVisit = {
    currentId: artifactId,
    lastVisitedId: prev?.currentId ?? null,
  };
  writeStorageJson("local", HUB_VISIT_STORAGE_KEY, next);
}

export function readLastVisitedHubId(currentArtifactId: string): string | null {
  const stored = readStoredHubVisit();
  if (!stored) return null;
  if (stored.currentId !== currentArtifactId) return stored.currentId;
  return stored.lastVisitedId && stored.lastVisitedId !== currentArtifactId
    ? stored.lastVisitedId
    : null;
}

function isOutlineConfig(raw: unknown): raw is OverlayOutlineConfig {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return false;
  }
  return Array.isArray(Reflect.get(raw, "pages"));
}

function applyRouteOutlineDetail(
  detail: object,
  setOutline: (next: OverlayOutlineConfig | undefined) => void,
): void {
  const nextOutline: unknown = Reflect.get(detail, "outline");
  if (nextOutline === null) {
    setOutline(undefined);
  } else if (isOutlineConfig(nextOutline)) {
    setOutline(nextOutline);
  }
}

function isSendIntentOption(raw: unknown): raw is SendIntentOption {
  if (typeof raw !== "object" || raw === null) return false;
  return (
    typeof Reflect.get(raw, "id") === "string" &&
    typeof Reflect.get(raw, "label") === "string"
  );
}

function applyRouteSendIntentsDetail(
  detail: object,
  setSendIntents: (next: readonly SendIntentOption[] | undefined) => void,
): void {
  const nextIntents: unknown = Reflect.get(detail, "sendIntents");
  if (nextIntents === null) {
    setSendIntents(undefined);
  } else if (Array.isArray(nextIntents)) {
    const valid = nextIntents.filter(isSendIntentOption);
    setSendIntents(valid.length > 0 ? valid : undefined);
  }
}

export function notifyLiveOutlineUpdate(
  outline: OverlayOutlineConfig | undefined,
): void {
  if (!outline || typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("pair-overlay:outline-updated", { detail: outline }),
  );
}

export function matchesActiveCollectionPage(pageId?: string): boolean {
  if (!pageId || typeof window === "undefined") return true;
  const match = /^\/s\/[^/]+\/p\/([^/?#]+)/.exec(window.location.pathname);
  if (!match?.[1]) return true;
  try {
    return decodeURIComponent(match[1]) === pageId;
  } catch {
    return match[1] === pageId;
  }
}

function mergeLiveOutlineWithCurrentPage(
  prev: OverlayOutlineConfig | undefined,
  next: OverlayOutlineConfig,
): OverlayOutlineConfig {
  if (!prev || next.kind !== "collection") return next;
  const currentId = prev.pages.find((p) => p.current)?.id;
  if (!currentId) return next;
  const matched = next.pages.find((p) => p.id === currentId);
  if (!matched) return next;
  return {
    ...next,
    currentRevision: prev.currentRevision,
    latestRevision: matched.latestRevision,
    latestHref: matched.href,
    pages: next.pages.map((p) => ({ ...p, current: p.id === currentId })),
  };
}

function applyRouteSendDisabledReasonDetail(
  detail: object,
  setSendDisabledReason: (next: string | undefined) => void,
): void {
  const nextReason: unknown = Reflect.get(detail, "sendDisabledReason");
  if (typeof nextReason === "string") {
    const trimmed = nextReason.trim();
    setSendDisabledReason(trimmed.length > 0 ? trimmed : undefined);
  } else if (nextReason === null) {
    setSendDisabledReason(undefined);
  }
}

export function useOverlayRouteConfig(
  config: OverlayConfig,
  onReadOnlyEnabled: () => void,
): {
  readonly readOnlyNotes: boolean;
  readonly sendDisabledReason: string | undefined;
  readonly scopeCommentsByRevision: boolean;
  readonly suppressStatusPill: boolean;
  readonly loadedRevision: number;
  readonly outline: OverlayOutlineConfig | undefined;
  readonly sendIntents: readonly SendIntentOption[] | undefined;
} {
  const [readOnlyNotes, setReadOnlyNotes] = useState(
    () => config.readOnlyNotes === true,
  );
  const [sendDisabledReason, setSendDisabledReason] = useState<
    string | undefined
  >(() => config.sendDisabledReason);
  const [scopeCommentsByRevision, setScopeCommentsByRevision] = useState(
    () => config.scopeCommentsByRevision === true,
  );
  const [suppressStatusPill, setSuppressStatusPill] = useState(
    () => config.suppressStatusPill === true,
  );
  const [loadedRevision, setLoadedRevision] = useState(() => config.revision);
  const [outline, setOutline] = useState<OverlayOutlineConfig | undefined>(
    () => config.outline,
  );
  const [sendIntents, setSendIntents] = useState<
    readonly SendIntentOption[] | undefined
  >(() => config.sendIntents);

  useEffect(() => {
    recordHubVisit(config.artifactId);
  }, [config.artifactId]);

  useEffect(() => {
    const onRouteChange = (event: Event): void => {
      if (!(event instanceof CustomEvent)) return;
      const detail: unknown = event.detail;
      if (typeof detail !== "object" || detail === null) return;
      const nextReadOnly: unknown = Reflect.get(detail, "readOnlyNotes");
      if (typeof nextReadOnly === "boolean") {
        setReadOnlyNotes(nextReadOnly);
        if (nextReadOnly) onReadOnlyEnabled();
      }
      const nextScopeRev: unknown = Reflect.get(
        detail,
        "scopeCommentsByRevision",
      );
      if (typeof nextScopeRev === "boolean") {
        setScopeCommentsByRevision(nextScopeRev);
      }
      const nextSuppress: unknown = Reflect.get(detail, "suppressStatusPill");
      if (typeof nextSuppress === "boolean") {
        setSuppressStatusPill(nextSuppress);
      }
      const nextRound: unknown = Reflect.get(detail, "round");
      if (typeof nextRound === "number" && Number.isFinite(nextRound)) {
        setLoadedRevision(nextRound);
      }
      applyRouteOutlineDetail(detail, setOutline);
      applyRouteSendIntentsDetail(detail, setSendIntents);
      applyRouteSendDisabledReasonDetail(detail, setSendDisabledReason);
    };
    const onOutlineUpdate = (event: Event): void => {
      if (!(event instanceof CustomEvent)) return;
      const next: unknown = event.detail;
      if (isOutlineConfig(next)) {
        setOutline((prev) => mergeLiveOutlineWithCurrentPage(prev, next));
      }
    };
    window.addEventListener("pair-overlay:route-changed", onRouteChange);
    window.addEventListener("pair-overlay:outline-updated", onOutlineUpdate);
    return (): void => {
      window.removeEventListener("pair-overlay:route-changed", onRouteChange);
      window.removeEventListener(
        "pair-overlay:outline-updated",
        onOutlineUpdate,
      );
    };
  }, [onReadOnlyEnabled]);

  return {
    readOnlyNotes,
    sendDisabledReason,
    scopeCommentsByRevision,
    suppressStatusPill,
    loadedRevision,
    outline,
    sendIntents,
  };
}

function readSidebarOpenFromDom(): boolean {
  return (
    typeof document !== "undefined" &&
    document.documentElement.hasAttribute("data-pair-sidebar-open")
  );
}

export function useSidebarOpenAttr(): "true" | undefined {
  const [open, setOpen] = useState(readSidebarOpenFromDom);
  useEffect(() => {
    const onToggle = (event: Event): void => {
      const detail: unknown =
        event instanceof CustomEvent ? event.detail : null;
      const next: unknown =
        typeof detail === "object" && detail !== null
          ? Reflect.get(detail, "open")
          : undefined;
      setOpen(typeof next === "boolean" ? next : readSidebarOpenFromDom());
    };
    window.addEventListener("pair-overlay:sidebar-toggled", onToggle);
    return (): void => {
      window.removeEventListener("pair-overlay:sidebar-toggled", onToggle);
    };
  }, []);
  return open ? "true" : undefined;
}
