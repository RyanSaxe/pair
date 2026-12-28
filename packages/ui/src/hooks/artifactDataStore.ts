/**
 * Module-level external store backing `useArtifactData({ live: true })`.
 * Listens for `pair:hub-event` and `pair:hub-reconnected`, coalesces
 * `data.json` fetches, updates embedded script tags, and notifies React
 * subscribers via `useSyncExternalStore`.
 */

interface LiveArtifactDataStoreOptions {
  readonly readPageId: () => string | undefined;
  readonly isReadOnly: () => boolean;
}

interface LiveArtifactDataStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => Record<string, unknown>;
  readonly getServerSnapshot: () => Record<string, unknown>;
}

const EMPTY_DATA: Record<string, unknown> = Object.freeze({});
const DATA_SCRIPT_IDS = ["__pair_data__", "pair-revision-data"] as const;
const URL_SCRIPT_IDS = ["pair-revision-data", "__pair_data__"] as const;

export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function noopSubscribe(): () => void {
  return (): void => undefined;
}

function readEmbeddedDataRaw(): string | null {
  if (typeof document === "undefined") return null;
  for (const id of DATA_SCRIPT_IDS) {
    const text = document.getElementById(id)?.textContent;
    if (text) return text;
  }
  return null;
}

function parseEmbeddedData(raw: string | null): Record<string, unknown> {
  if (!raw) return EMPTY_DATA;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainObject(parsed) ? { ...parsed } : EMPTY_DATA;
  } catch {
    return EMPTY_DATA;
  }
}

function resolveDataUrl(): string | null {
  if (typeof document !== "undefined") {
    for (const id of URL_SCRIPT_IDS) {
      const attr = document
        .getElementById(id)
        ?.getAttribute("data-url")
        ?.trim();
      if (attr) return attr;
    }
  }
  const pathname =
    typeof window === "undefined" ? null : window.location?.pathname;
  return typeof pathname === "string" && pathname.length > 0
    ? `${pathname.replace(/\/+$/, "")}/data.json`
    : null;
}

function readEventPageId(detail: Record<string, unknown>): string | undefined {
  const raw =
    detail.pageId ??
    (isPlainObject(detail.payload) ? detail.payload.pageId : undefined);
  return typeof raw === "string" && raw.trim().length > 0
    ? raw.trim()
    : undefined;
}

export function createLiveArtifactDataStore(
  options: LiveArtifactDataStoreOptions,
): LiveArtifactDataStore {
  let snapshot: Record<string, unknown> = EMPTY_DATA;
  let snapshotJson = "{}";
  let lastDomRaw: string | null | undefined;
  const listeners = new Set<() => void>();
  let listening = false;
  let inFlight = false;
  let queued = false;
  let generation = 0;

  const isActive = (gen: number): boolean =>
    gen === generation && listeners.size > 0 && !options.isReadOnly();

  const getSnapshot = (): Record<string, unknown> => {
    if (typeof document === "undefined") return EMPTY_DATA;
    const raw = readEmbeddedDataRaw();
    if (raw !== lastDomRaw) {
      lastDomRaw = raw;
      const parsed = parseEmbeddedData(raw);
      const nextJson = JSON.stringify(parsed);
      if (nextJson !== snapshotJson) {
        snapshot = parsed;
        snapshotJson = nextJson;
      }
    }
    return snapshot;
  };

  const applyFetched = (parsed: unknown): void => {
    if (!isPlainObject(parsed)) return;
    const nextObj = { ...parsed };
    const nextJson = JSON.stringify(nextObj);
    if (nextJson === snapshotJson) return;
    if (typeof document !== "undefined") {
      for (const id of URL_SCRIPT_IDS) {
        const el = document.getElementById(id);
        if (el) el.textContent = nextJson;
      }
    }
    lastDomRaw = readEmbeddedDataRaw();
    snapshot = nextObj;
    snapshotJson = nextJson;
    for (const listener of Array.from(listeners)) listener();
  };

  const runFetch = (): void => {
    if (
      listeners.size === 0 ||
      options.isReadOnly() ||
      typeof fetch !== "function"
    ) {
      return;
    }
    const dataUrl = resolveDataUrl();
    if (!dataUrl) return;
    if (inFlight) {
      queued = true;
      return;
    }
    inFlight = true;
    queued = false;
    const activeGen = generation;
    void fetch(dataUrl, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : undefined))
      .then((parsed: unknown) => {
        if (isActive(activeGen)) applyFetched(parsed);
      })
      .catch(() => undefined)
      .finally(() => {
        inFlight = false;
        if (queued && isActive(activeGen)) {
          queued = false;
          runFetch();
        }
      });
  };

  const onHubEvent = (event: Event): void => {
    if (options.isReadOnly()) return;
    const detail: unknown =
      "detail" in event ? Reflect.get(event, "detail") : null;
    if (!isPlainObject(detail)) return;
    if (
      detail.type !== "artifact:data-updated" &&
      detail.type !== "artifact:updated"
    ) {
      return;
    }
    const eventPageId = readEventPageId(detail);
    const currentPageId = options.readPageId();
    if (eventPageId && currentPageId && eventPageId !== currentPageId) return;
    runFetch();
  };

  const subscribe = (listener: () => void): (() => void) => {
    if (typeof window === "undefined" || options.isReadOnly()) {
      return noopSubscribe();
    }
    getSnapshot();
    listeners.add(listener);
    if (!listening) {
      listening = true;
      generation += 1;
      window.addEventListener("pair:hub-event", onHubEvent);
      window.addEventListener("pair:hub-reconnected", runFetch);
    }
    return (): void => {
      listeners.delete(listener);
      if (listeners.size === 0 && listening) {
        listening = false;
        queued = false;
        generation += 1;
        window.removeEventListener("pair:hub-event", onHubEvent);
        window.removeEventListener("pair:hub-reconnected", runFetch);
      }
    };
  };

  return { subscribe, getSnapshot, getServerSnapshot: () => EMPTY_DATA };
}
