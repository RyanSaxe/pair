/**
 * Module-level external store backing `useArtifactData({ live: true })`.
 * Listens for `pair:hub-event` updates, coalesces `data.json` fetches, updates
 * embedded JSON script tags, and notifies React subscribers via
 * `useSyncExternalStore` without component effects or page reloads.
 */

export interface LiveArtifactDataStoreOptions {
  readonly readPageId: () => string | undefined;
  readonly isReadOnly: () => boolean;
}

export interface LiveArtifactDataStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => Record<string, unknown>;
  readonly getServerSnapshot: () => Record<string, unknown>;
}

const EMPTY_ARTIFACT_DATA: Record<string, unknown> = Object.freeze({});
const DATA_SCRIPT_IDS = ["__pair_data__", "pair-revision-data"] as const;
const DATA_URL_SCRIPT_IDS = ["pair-revision-data", "__pair_data__"] as const;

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

function parseEmbeddedDataRaw(raw: string | null): Record<string, unknown> {
  if (!raw) return EMPTY_ARTIFACT_DATA;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainObject(parsed) ? { ...parsed } : EMPTY_ARTIFACT_DATA;
  } catch {
    return EMPTY_ARTIFACT_DATA;
  }
}

function resolveArtifactDataUrl(): string | null {
  if (typeof document !== "undefined") {
    for (const id of DATA_URL_SCRIPT_IDS) {
      const attr = document
        .getElementById(id)
        ?.getAttribute("data-url")
        ?.trim();
      if (attr) return attr;
    }
  }
  if (typeof window === "undefined") return null;
  const pathname = window.location?.pathname;
  if (typeof pathname !== "string" || pathname.length === 0) return null;
  return `${pathname.replace(/\/+$/, "")}/data.json`;
}

function writeEmbeddedDataScripts(serialized: string): void {
  if (typeof document === "undefined") return;
  for (const id of DATA_URL_SCRIPT_IDS) {
    const el = document.getElementById(id);
    if (el) el.textContent = serialized;
  }
}

function readOptionalString(
  record: Record<string, unknown>,
  key: string,
): string | undefined {
  const val = record[key];
  return typeof val === "string" && val.trim().length > 0
    ? val.trim()
    : undefined;
}

function readEventPageId(detail: Record<string, unknown>): string | undefined {
  const direct = readOptionalString(detail, "pageId");
  if (direct) return direct;
  const payload = detail.payload;
  return isPlainObject(payload)
    ? readOptionalString(payload, "pageId")
    : undefined;
}

export function createLiveArtifactDataStore(
  options: LiveArtifactDataStoreOptions,
): LiveArtifactDataStore {
  let snapshot: Record<string, unknown> = EMPTY_ARTIFACT_DATA;
  let snapshotJson = "{}";
  let lastDomRaw: string | null | undefined = undefined;
  const listeners = new Set<() => void>();
  let listening = false;
  let inFlight = false;
  let queued = false;
  let generation = 0;

  const getServerSnapshot = (): Record<string, unknown> => EMPTY_ARTIFACT_DATA;

  const getSnapshot = (): Record<string, unknown> => {
    if (typeof document === "undefined") return EMPTY_ARTIFACT_DATA;
    const raw = readEmbeddedDataRaw();
    if (raw !== lastDomRaw) {
      lastDomRaw = raw;
      const parsed = parseEmbeddedDataRaw(raw);
      const nextJson = JSON.stringify(parsed);
      if (nextJson !== snapshotJson) {
        snapshot = parsed;
        snapshotJson = nextJson;
      }
    }
    return snapshot;
  };

  const applyFetchedData = (parsed: unknown): void => {
    if (!isPlainObject(parsed)) return;
    const nextObj = { ...parsed };
    const nextJson = JSON.stringify(nextObj);
    if (nextJson === snapshotJson) return;
    writeEmbeddedDataScripts(nextJson);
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
    const dataUrl = resolveArtifactDataUrl();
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
        if (
          activeGen === generation &&
          listeners.size > 0 &&
          !options.isReadOnly()
        ) {
          applyFetchedData(parsed);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        inFlight = false;
        if (
          queued &&
          activeGen === generation &&
          listeners.size > 0 &&
          !options.isReadOnly()
        ) {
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
    const type = detail.type;
    if (type !== "artifact:data-updated" && type !== "artifact:updated") return;
    const eventPageId = readEventPageId(detail);
    const currentPageId = options.readPageId();
    if (eventPageId && currentPageId && eventPageId !== currentPageId) return;
    runFetch();
  };

  const subscribe = (listener: () => void): (() => void) => {
    if (typeof window === "undefined" || options.isReadOnly()) {
      return (): void => undefined;
    }
    getSnapshot();
    listeners.add(listener);
    if (!listening) {
      listening = true;
      generation += 1;
      window.addEventListener("pair:hub-event", onHubEvent);
    }
    return (): void => {
      listeners.delete(listener);
      if (listeners.size === 0 && listening) {
        listening = false;
        queued = false;
        generation += 1;
        window.removeEventListener("pair:hub-event", onHubEvent);
      }
    };
  };

  return { subscribe, getSnapshot, getServerSnapshot };
}
