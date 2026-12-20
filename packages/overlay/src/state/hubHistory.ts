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
} from "@ryansaxe/pair-protocol/overlay-types";

const HUB_VISIT_STORAGE_KEY = "pair-overlay:hub-visit";

interface StoredHubVisit {
  readonly currentId: string;
  readonly lastVisitedId: string | null;
}

function readStoredHubVisit(): StoredHubVisit | null {
  try {
    const raw = window.localStorage.getItem(HUB_VISIT_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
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
  } catch {
    return null;
  }
}

export function recordHubVisit(artifactId: string): void {
  if (!artifactId) return;
  try {
    const prev = readStoredHubVisit();
    if (prev && prev.currentId === artifactId) return;
    const next: StoredHubVisit = {
      currentId: artifactId,
      lastVisitedId: prev?.currentId ?? null,
    };
    window.localStorage.setItem(HUB_VISIT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore restricted storage frames
  }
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

export function useOverlayRouteConfig(
  config: OverlayConfig,
  onReadOnlyEnabled: () => void,
): {
  readonly readOnlyNotes: boolean;
  readonly suppressStatusPill: boolean;
  readonly loadedRevision: number;
  readonly outline: OverlayOutlineConfig | undefined;
} {
  const [readOnlyNotes, setReadOnlyNotes] = useState(
    () => config.readOnlyNotes === true,
  );
  const [suppressStatusPill, setSuppressStatusPill] = useState(
    () => config.suppressStatusPill === true,
  );
  const [loadedRevision, setLoadedRevision] = useState(() => config.revision);
  const [outline, setOutline] = useState<OverlayOutlineConfig | undefined>(
    () => config.outline,
  );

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
      const nextSuppress: unknown = Reflect.get(detail, "suppressStatusPill");
      if (typeof nextSuppress === "boolean") {
        setSuppressStatusPill(nextSuppress);
      }
      const nextRound: unknown = Reflect.get(detail, "round");
      if (typeof nextRound === "number" && Number.isFinite(nextRound)) {
        setLoadedRevision(nextRound);
      }
      applyRouteOutlineDetail(detail, setOutline);
    };
    window.addEventListener("pair-overlay:route-changed", onRouteChange);
    return (): void => {
      window.removeEventListener("pair-overlay:route-changed", onRouteChange);
    };
  }, [onReadOnlyEnabled]);

  return { readOnlyNotes, suppressStatusPill, loadedRevision, outline };
}
