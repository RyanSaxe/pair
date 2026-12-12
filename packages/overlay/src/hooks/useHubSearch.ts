/**
 * Hub search hook for CommandSheet: queries `${hubBase}/api/search`, preserves
 * discovered namespaces across filtered queries, and supports Pin curation.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { SearchHit } from "@ryansaxe/pair-protocol";
import { collectNamespaces, parseSearchHitsPayload } from "../state/search.ts";

export interface HubSearchState {
  readonly available: boolean;
  readonly hits: readonly SearchHit[];
  readonly namespaces: readonly string[];
  readonly activeNamespace: string | null;
  readonly setActiveNamespace: (ns: string | null) => void;
  readonly togglePin: (hit: SearchHit) => void;
}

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
      const nextTier = hit.document.tier === "pinned" ? null : "pinned";
      setHits((prev) =>
        prev.map((item) =>
          item.document.id === hit.document.id
            ? {
                ...item,
                document: { ...item.document, tier: nextTier ?? "live" },
              }
            : item,
        ),
      );
      void postPinCuration(hubBase, hit.document.id, nextTier).then(reloadNow);
    },
    [hubBase, reloadNow],
  );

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
    setActiveNamespace,
    togglePin,
  };
}
