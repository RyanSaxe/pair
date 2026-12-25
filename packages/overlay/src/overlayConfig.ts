/** Parses the `__pair_config__` JSON the server injects into the page. */
import type {
  OverlayConfig,
  OverlayOutlineConfig,
  OverlayOutlinePage,
  OverlayRevisionEntry,
  SendIntentOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { HighlightColorTokens } from "@ryansaxe/pair-protocol/user-theme";
import {
  parseDockActionConfig,
  parseSettingsSections,
} from "./hostConfigParsers.ts";
import {
  parseJsonRecord,
  readBool,
  readEnum,
  readList,
  readOptionalList,
  readOptionalPositiveInt,
  readOptionalString,
  readPositiveInt,
  readString,
  readStringArray,
  toRecord,
} from "./lib/decode.ts";
import { parseOverlayPrefsFromConfigPayload } from "./state/overlayPrefs.ts";

const VALID_LIVENESS = new Set<"live" | "offline" | "archived">([
  "live",
  "offline",
  "archived",
]);

const VALID_EDGES = new Set<"left" | "right" | "top" | "bottom">([
  "left",
  "right",
  "top",
  "bottom",
]);

const VALID_OUTLINE_KINDS = new Set<"artifact" | "collection">([
  "artifact",
  "collection",
]);

function parseHighlightColors(raw: unknown): HighlightColorTokens | undefined {
  const rec = toRecord(raw);
  if (!rec) return undefined;
  const colors: HighlightColorTokens = {
    lightAccent: readOptionalString(rec, "lightAccent"),
    darkAccent: readOptionalString(rec, "darkAccent"),
    lightNote: readOptionalString(rec, "lightNote"),
    darkNote: readOptionalString(rec, "darkNote"),
  };
  return Object.values(colors).some(Boolean) ? colors : undefined;
}

function parseSendIntentOption(raw: unknown): SendIntentOption | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = readOptionalString(rec, "id");
  const label = readOptionalString(rec, "label");
  if (!id || !label) return null;
  return {
    id,
    label,
    description: readString(rec, "description") ?? "",
    isDefault: rec.isDefault === true,
  };
}

function parseRevisionEntry(raw: unknown): OverlayRevisionEntry | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const revision = readPositiveInt(rec.revision);
  const createdAt = readString(rec, "createdAt");
  const href = readOptionalString(rec, "href");
  if (revision === null || createdAt === null || !href) return null;
  return {
    revision,
    createdAt,
    href,
    summary: readOptionalString(rec, "summary"),
    round: readOptionalPositiveInt(rec.round),
    current: rec.current === true,
  };
}

function parseOutlinePage(raw: unknown): OverlayOutlinePage | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = readOptionalString(rec, "id");
  const title = readString(rec, "title");
  const href = readOptionalString(rec, "href");
  const latestRevision = readPositiveInt(rec.latestRevision);
  const currentRevision = readPositiveInt(rec.currentRevision);
  if (
    !id ||
    title === null ||
    !href ||
    latestRevision === null ||
    currentRevision === null
  ) {
    return null;
  }
  return {
    id,
    title,
    href,
    latestRevision,
    currentRevision,
    revisions: readList(rec.revisions, parseRevisionEntry),
    current: rec.current === true,
  };
}

function parseOutlineConfig(raw: unknown): OverlayOutlineConfig | undefined {
  const rec = toRecord(raw);
  if (!rec) return undefined;
  const kind = readEnum(rec.kind, VALID_OUTLINE_KINDS);
  const id = readOptionalString(rec, "id");
  const title = readString(rec, "title");
  const latestHref = readOptionalString(rec, "latestHref");
  const currentRevision = readPositiveInt(rec.currentRevision);
  const latestRevision = readPositiveInt(rec.latestRevision);
  if (
    !kind ||
    !id ||
    title === null ||
    !latestHref ||
    currentRevision === null ||
    latestRevision === null
  ) {
    return undefined;
  }
  const pages = readList(rec.pages, parseOutlinePage);
  if (pages.length === 0) return undefined;
  return {
    kind,
    id,
    title,
    currentRevision,
    latestRevision,
    latestHref,
    pages,
  };
}

export function parseOverlayConfig(raw: string): OverlayConfig | null {
  const rec = parseJsonRecord(raw);
  if (!rec) return null;
  const artifactId = readOptionalString(rec, "artifactId");
  const apiBase = readOptionalString(rec, "apiBase");
  if (!artifactId || !apiBase) return null;
  const frameEdges = readOptionalList(
    rec.frameEdges,
    (v) => readEnum(v, VALID_EDGES) ?? null,
  );
  return {
    artifactId,
    apiBase,
    title: readString(rec, "title") ?? "",
    revision: typeof rec.revision === "number" ? rec.revision : 1,
    hasPrevious: rec.hasPrevious === true,
    themeCss: readOptionalString(rec, "themeCss"),
    highlightColors: parseHighlightColors(rec.highlightColors),
    proxyOrigin: readOptionalString(rec, "proxyOrigin"),
    ignoreSelectors: readStringArray(rec.ignoreSelectors),
    dockActions: readOptionalList(rec.dockActions, parseDockActionConfig),
    settingsSections: parseSettingsSections(rec.settingsSections),
    sendIntents: readOptionalList(rec.sendIntents, parseSendIntentOption),
    liveness: readEnum(rec.liveness, VALID_LIVENESS),
    handoffPrompt: readOptionalString(rec, "handoffPrompt"),
    namespace: readOptionalString(rec, "namespace"),
    scopeLabel: readOptionalString(rec, "scopeLabel"),
    revisionLabel: readOptionalString(rec, "revisionLabel"),
    hubBase: readOptionalString(rec, "hubBase"),
    revisionHrefTemplate: readOptionalString(rec, "revisionHrefTemplate"),
    hideRevisionFooter: readBool(rec, "hideRevisionFooter"),
    readOnlyNotes: readBool(rec, "readOnlyNotes"),
    sendDisabledReason: readOptionalString(rec, "sendDisabledReason"),
    scopeCommentsByRevision: readBool(rec, "scopeCommentsByRevision"),
    suppressStatusPill: readBool(rec, "suppressStatusPill"),
    hostOwnsNavigation: readBool(rec, "hostOwnsNavigation"),
    frameSelector: readOptionalString(rec, "frameSelector"),
    frameEdges,
    outline: parseOutlineConfig(rec.outline),
    overlayPrefs:
      parseOverlayPrefsFromConfigPayload({ overlay: rec.overlayPrefs }) ??
      undefined,
  };
}
