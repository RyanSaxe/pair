/**
 * Hub search hook for the Split Command Workbench: queries `${hubBase}/api/search`,
 * preserves discovered namespaces across filtered queries, and supports Pin curation.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { SearchHit } from "@ryansaxe/pair-protocol";
import { collectNamespaces, parseSearchHitsPayload } from "../state/search.ts";

export interface HubSearchState {
  readonly available: boolean;
  readonly hits: readonly SearchHit[];
  readonly namespaces: readonly string[];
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
  const [knownNamespaces, setKnownNamespaces] = useState<string[]>(() =>
    defaultNamespace ? [defaultNamespace] : [],
  );
  const queryRef = useRef({ hubBase, query, namespace });

  useEffect(() => {
    queryRef.current = { hubBase, query, namespace };
  }, [hubBase, query, namespace]);

  const applyHits = useCallback((next: SearchHit[]): void => {
    setAvailable(true);
    setHits(next);
    setKnownNamespaces((prev) =>
      collectNamespaces({
        hits: next,
        activeNamespace: null,
        knownNamespaces: prev,
      }),
    );
  }, []);

  const reloadNow = useCallback((): void => {
    const cur = queryRef.current;
    void fetchHubSearch(cur.hubBase, cur.query, cur.namespace).then((next) => {
      if (next) applyHits(next);
    });
  }, [applyHits]);

  useEffect(() => {
    if (disabled) return undefined;
    let active = true;
    const runSearch = (): void => {
      void fetchHubSearch(hubBase, query, namespace).then((next) => {
        if (!active || !next) return;
        applyHits(next);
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
  }, [hubBase, query, namespace, disabled, applyHits]);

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
    activeNamespace: null,
    knownNamespaces,
  });

  return {
    available,
    hits: disabled ? [] : hits,
    namespaces,
    togglePin,
  };
}
