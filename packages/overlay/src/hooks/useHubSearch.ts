/**
 * Hub search & curation hook for CommandSheet: queries `${hubBase}/api/search`,
 * preserves discovered namespaces across filtered queries so namespace chips
 * never vanish when a filter returns zero hits, and provides Pin/Exclude
 * curation mutations with a timed Undo toast.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { SearchHit, SearchTier } from "@pair/protocol";
import { collectNamespaces, parseSearchHitsPayload } from "../state/search.ts";

export interface CurationUndoToast {
  readonly docId: string;
  readonly title: string;
  readonly action: "pinned" | "excluded" | "cleared";
  readonly previousTier: SearchTier;
}

export interface HubSearchState {
  readonly available: boolean;
  readonly hits: readonly SearchHit[];
  readonly namespaces: readonly string[];
  readonly activeNamespace: string | null;
  readonly undoToast: CurationUndoToast | null;
  readonly setActiveNamespace: (ns: string | null) => void;
  readonly togglePin: (hit: SearchHit) => void;
  readonly excludeHit: (hit: SearchHit) => void;
  readonly undoCuration: () => void;
}

const UNDO_TOAST_MS = 4500;

async function fetchHubSearch(
  hubBase: string,
  query: string,
  namespace: string | null,
): Promise<SearchHit[] | null> {
  const params = new URLSearchParams();
  if (query.trim()) params.set("q", query.trim());
  if (namespace) params.set("namespace", namespace);
  const url = `${hubBase}/api/search?${params.toString()}`;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const raw: unknown = await res.json();
    return parseSearchHitsPayload(raw);
  } catch {
    return null;
  }
}

async function postCuration(
  hubBase: string,
  docId: string,
  tier: "pinned" | "excluded" | null,
): Promise<boolean> {
  try {
    const res = await fetch(
      `${hubBase}/api/search/${encodeURIComponent(docId)}/curation`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tier }),
      },
    );
    return res.ok;
  } catch {
    return false;
  }
}

function tierToCurationValue(tier: SearchTier): "pinned" | "excluded" | null {
  if (tier === "pinned" || tier === "excluded") return tier;
  return null;
}

export function useHubSearch(options: {
  hubBase: string;
  query: string;
  defaultNamespace?: string;
}): HubSearchState {
  const { hubBase, query, defaultNamespace } = options;
  const [available, setAvailable] = useState(false);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [knownNamespaces, setKnownNamespaces] = useState<string[]>(() =>
    defaultNamespace ? [defaultNamespace] : [],
  );
  const [activeNamespace, setActiveNamespace] = useState<string | null>(null);
  const [undoToast, setUndoToast] = useState<CurationUndoToast | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const queryRef = useRef({ hubBase, query, activeNamespace });

  useEffect(() => {
    queryRef.current = { hubBase, query, activeNamespace };
  }, [hubBase, query, activeNamespace]);

  const applyHits = useCallback(
    (next: SearchHit[], ns: string | null): void => {
      setAvailable(true);
      setHits(next);
      setKnownNamespaces((prev) =>
        collectNamespaces({
          hits: next,
          activeNamespace: ns,
          knownNamespaces: prev,
        }),
      );
    },
    [],
  );

  const reloadNow = useCallback((): void => {
    const cur = queryRef.current;
    void fetchHubSearch(cur.hubBase, cur.query, cur.activeNamespace).then(
      (next) => {
        if (next) applyHits(next, cur.activeNamespace);
      },
    );
  }, [applyHits]);

  const showUndoToast = useCallback((toast: CurationUndoToast): void => {
    setUndoToast(toast);
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
    }
    undoTimerRef.current = window.setTimeout(() => {
      undoTimerRef.current = null;
      setUndoToast(null);
    }, UNDO_TOAST_MS);
  }, []);

  useEffect(() => {
    return (): void => {
      if (undoTimerRef.current !== null) {
        window.clearTimeout(undoTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    let active = true;
    const runSearch = (): void => {
      void fetchHubSearch(hubBase, query, activeNamespace).then((next) => {
        if (!active || !next) return;
        applyHits(next, activeNamespace);
      });
    };
    const timer = window.setTimeout(
      runSearch,
      query.trim().length > 0 ? 100 : 0,
    );
    return (): void => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [hubBase, query, activeNamespace, applyHits]);

  const togglePin = useCallback(
    (hit: SearchHit): void => {
      const prevTier = hit.document.tier;
      const nextTier = prevTier === "pinned" ? null : "pinned";
      setHits((prev) => {
        const updated: SearchHit[] = [];
        for (const item of prev) {
          if (item.document.id === hit.document.id) {
            updated.push({
              ...item,
              document: {
                ...item.document,
                tier: nextTier ?? "live",
              },
            });
          } else {
            updated.push(item);
          }
        }
        return updated;
      });
      showUndoToast({
        docId: hit.document.id,
        title: hit.document.title,
        action: nextTier === "pinned" ? "pinned" : "cleared",
        previousTier: prevTier,
      });
      void postCuration(hubBase, hit.document.id, nextTier).then(reloadNow);
    },
    [hubBase, showUndoToast, reloadNow],
  );

  const excludeHit = useCallback(
    (hit: SearchHit): void => {
      const prevTier = hit.document.tier;
      setHits((prev) =>
        prev.filter((item) => item.document.id !== hit.document.id),
      );
      showUndoToast({
        docId: hit.document.id,
        title: hit.document.title,
        action: "excluded",
        previousTier: prevTier,
      });
      void postCuration(hubBase, hit.document.id, "excluded").then(reloadNow);
    },
    [hubBase, showUndoToast, reloadNow],
  );

  const undoCuration = useCallback((): void => {
    if (!undoToast) return;
    const { docId, previousTier } = undoToast;
    setUndoToast(null);
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    void postCuration(hubBase, docId, tierToCurationValue(previousTier)).then(
      reloadNow,
    );
  }, [hubBase, undoToast, reloadNow]);

  const namespaces = collectNamespaces({
    hits,
    activeNamespace,
    knownNamespaces,
  });

  return {
    available,
    hits,
    namespaces,
    activeNamespace,
    undoToast,
    setActiveNamespace,
    togglePin,
    excludeHit,
    undoCuration,
  };
}
