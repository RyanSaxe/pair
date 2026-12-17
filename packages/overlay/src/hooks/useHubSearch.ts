/**
 * Hub search hook for the Split Command Workbench: queries `${hubBase}/api/search`,
 * preserves discovered namespaces across filtered queries, hydrates pinned
 * document IDs (pages AND threads), and supports optimistic Pin curation.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { SearchHit } from "@ryansaxe/pair-protocol";
import {
  collectNamespaces,
  parsePinnedIdsPayload,
  parseSearchHitsPayload,
} from "../state/search.ts";

export interface HubSearchState {
  readonly available: boolean;
  readonly hits: readonly SearchHit[];
  readonly namespaces: readonly string[];
  readonly pinnedDocIds: ReadonlySet<string>;
  readonly togglePin: (hit: SearchHit) => void;
  readonly togglePinByDocId: (docId: string, currentlyPinned: boolean) => void;
}

interface HubSearchFetchResult {
  readonly hits: SearchHit[];
  readonly pinnedIds: string[] | null;
}

async function fetchHubSearch(
  hubBase: string,
  query: string,
  namespace: string | null,
): Promise<HubSearchFetchResult | null> {
  const params = new URLSearchParams();
  if (query.trim()) params.set("q", query.trim());
  if (namespace) params.set("namespace", namespace);
  const url = `${hubBase}/api/search?${params.toString()}`;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const raw: unknown = await res.json();
    const hits = parseSearchHitsPayload(raw);
    if (!hits) return null;
    return { hits, pinnedIds: parsePinnedIdsPayload(raw) };
  } catch {
    return null;
  }
}

async function postPinCuration(
  hubBase: string,
  docId: string,
  tier: "pinned" | null,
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

function mergePinnedDocIds(
  prev: ReadonlySet<string>,
  result: HubSearchFetchResult,
): Set<string> {
  if (result.pinnedIds !== null) {
    const next = new Set(result.pinnedIds);
    for (const hit of result.hits) {
      if (hit.document.tier === "pinned") next.add(hit.document.id);
    }
    return next;
  }
  const next = new Set(prev);
  for (const hit of result.hits) {
    if (hit.document.tier === "pinned") {
      next.add(hit.document.id);
    } else {
      next.delete(hit.document.id);
    }
  }
  return next;
}

export function useHubSearch(options: {
  hubBase: string;
  query: string;
  namespace?: string | null;
  defaultNamespace?: string;
  disabled?: boolean;
}): HubSearchState {
  const {
    hubBase,
    query,
    namespace = null,
    defaultNamespace,
    disabled = false,
  } = options;
  const [available, setAvailable] = useState(false);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [pinnedDocIds, setPinnedDocIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [knownNamespaces, setKnownNamespaces] = useState<string[]>(() =>
    defaultNamespace ? [defaultNamespace] : [],
  );
  const queryRef = useRef({ hubBase, query, namespace });

  useEffect(() => {
    queryRef.current = { hubBase, query, namespace };
  }, [hubBase, query, namespace]);

  const applyResult = useCallback((result: HubSearchFetchResult): void => {
    setAvailable(true);
    setHits(result.hits);
    setPinnedDocIds((prev) => mergePinnedDocIds(prev, result));
    setKnownNamespaces((prev) =>
      collectNamespaces({
        hits: result.hits,
        activeNamespace: null,
        knownNamespaces: prev,
      }),
    );
  }, []);

  const reloadNow = useCallback((): void => {
    const cur = queryRef.current;
    void fetchHubSearch(cur.hubBase, cur.query, cur.namespace).then((next) => {
      if (next) applyResult(next);
    });
  }, [applyResult]);

  useEffect(() => {
    if (disabled) return undefined;
    let active = true;
    const runSearch = (): void => {
      void fetchHubSearch(hubBase, query, namespace).then((next) => {
        if (!active || !next) return;
        applyResult(next);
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
  }, [hubBase, query, namespace, disabled, applyResult]);

  const togglePinByDocId = useCallback(
    (docId: string, currentlyPinned: boolean): void => {
      const nextPinned = !currentlyPinned;
      const nextTier = nextPinned ? "pinned" : null;
      setPinnedDocIds((prev) => {
        const next = new Set(prev);
        if (nextPinned) next.add(docId);
        else next.delete(docId);
        return next;
      });
      setHits((prev) =>
        prev.map((item) =>
          item.document.id === docId
            ? {
                ...item,
                document: { ...item.document, tier: nextTier ?? "live" },
              }
            : item,
        ),
      );
      void postPinCuration(hubBase, docId, nextTier).then(reloadNow);
    },
    [hubBase, reloadNow],
  );

  const togglePin = useCallback(
    (hit: SearchHit): void => {
      const currentlyPinned =
        hit.document.tier === "pinned" || pinnedDocIds.has(hit.document.id);
      togglePinByDocId(hit.document.id, currentlyPinned);
    },
    [pinnedDocIds, togglePinByDocId],
  );

  const namespaces = collectNamespaces({
    hits,
    activeNamespace: null,
    knownNamespaces,
  });

  return {
    available,
    hits: disabled ? [] : hits,
    namespaces,
    pinnedDocIds,
    togglePin,
    togglePinByDocId,
  };
}
