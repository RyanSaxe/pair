import type { ParsedSessionRoute } from "../shared/routes.ts";
import type { RoundProgressSummary } from "../shared/work-copy.ts";

/** Highest revision seen, by page ID. */
export type SeenPages = Readonly<Record<string, number>>;

export type NavMode = "push" | "popstate" | "refresh";

export type NavigateModeOrOptions =
  | NavMode
  | {
      readonly mode?: NavMode;
      readonly trustedGesture?: boolean;
      readonly sessionId?: string;
    };

export type NavigateFn = (
  href: string,
  parsed: ParsedSessionRoute,
  mode?: NavigateModeOrOptions,
) => Promise<boolean>;

export interface MutableShellBoot {
  sessionId: string;
  readonly route: string;
  round: number;
  latestRound: number;
  readonly isSnapshot: boolean;
  readonly seenPages: SeenPages;
  readonly pageRevision: number | null;
  readonly tsxModuleUrl: string | null;
  readonly htmlHash: string | null;
  readonly roundProgress: RoundProgressSummary | null;
  readonly shellVersion: string;
}

interface OverlayOutlinePayload {
  readonly currentRevision?: number;
  readonly latestRevision?: number;
  readonly [key: string]: unknown;
}

export interface PairViewFragmentPayload {
  readonly documentTitle?: string;
  readonly route: string;
  readonly round: number;
  readonly latestRound: number;
  readonly seenPages?: SeenPages;
  readonly roundLabel?: string;
  readonly pageId?: string | null;
  readonly pageRevision?: number | null;
  readonly data?: unknown;
  readonly html: string;
  readonly htmlHash?: string | null;
  readonly navHtml?: string;
  readonly roundPopHtml?: string;
  readonly tsxModuleUrl?: string | null;
  readonly tsxCompileError?: string | null;
  readonly tailwindCss?: string;
  readonly isSnapshot: boolean;
  readonly snapshotInputs?: Record<string, unknown> | null;
  readonly roundProgress?: RoundProgressSummary | null;
  readonly shellVersion?: string;
  readonly sendIntents?: readonly unknown[];
  readonly sendDisabledReason?: string | null;
  readonly outline?: OverlayOutlinePayload | null;
  readonly sessionId?: string;
  readonly sessionTitle?: string;
  readonly sessionLive?: boolean;
  readonly sessionPopHtml?: string;
  readonly overlayConfig?: Record<string, unknown> | null;
}

export interface OverlayStatusPayload {
  readonly key: string;
  readonly kind?: "event" | "activity" | "state";
  readonly tone?: "neutral" | "warn" | "ok" | "danger";
  readonly text: string;
  readonly clear?: boolean;
  readonly bypassSuppress?: boolean;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
}

export interface OverlayModalState {
  readonly values?: Record<string, unknown>;
  readonly attachments?: readonly unknown[];
}

export interface OverlayModalSubmitResult {
  readonly close: boolean;
  readonly error?: string;
}

export interface HostLayerOptions {
  readonly id: string;
  readonly onClose: () => void;
  readonly lockScroll?: boolean;
}

export interface OverlayApi {
  readonly pushStatus?: (detail: OverlayStatusPayload) => void;
  readonly setDockActionActive?: (id: string, active: boolean) => void;
  readonly setDockActionBadge?: (id: string, badge: number | null) => void;
  readonly setDockHidden?: (hidden: boolean) => void;
  readonly openModal?: (spec: Record<string, unknown>) => void;
  readonly closeModal?: (id: string) => void;
  readonly pushHostLayer?: (opts: HostLayerOptions) => () => void;
}

export interface OverlayRuntimeConfig {
  revision?: number;
  readOnlyNotes?: boolean;
  sendDisabledReason?: string;
  scopeCommentsByRevision?: boolean;
  suppressStatusPill?: boolean;
  outline?: OverlayOutlinePayload;
  sendIntents?: readonly unknown[];
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function optStr(
  rec: Record<string, unknown>,
  key: string,
): string | undefined {
  const val = rec[key];
  return typeof val === "string" ? val : undefined;
}

function nullStr(rec: Record<string, unknown>, key: string): string | null {
  const val = rec[key];
  return typeof val === "string" ? val : null;
}

function isRoundProgressSummary(value: unknown): value is RoundProgressSummary {
  return (
    isRecord(value) &&
    typeof value.active === "boolean" &&
    typeof value.title === "string" &&
    typeof value.done === "number" &&
    typeof value.total === "number"
  );
}

export function isPastOutlineRevision(
  outline: OverlayOutlinePayload | null | undefined,
): boolean {
  return Boolean(
    outline &&
    typeof outline.currentRevision === "number" &&
    typeof outline.latestRevision === "number" &&
    outline.currentRevision < outline.latestRevision,
  );
}

function parseOutlinePayload(raw: unknown): OverlayOutlinePayload | null {
  if (!isRecord(raw)) return null;
  return {
    ...raw,
    currentRevision:
      typeof raw.currentRevision === "number" ? raw.currentRevision : undefined,
    latestRevision:
      typeof raw.latestRevision === "number" ? raw.latestRevision : undefined,
  };
}

function parsePositiveRevNumber(raw: unknown): number | null {
  return typeof raw === "number" && Number.isInteger(raw) && raw > 0
    ? raw
    : null;
}

export function parseSeenPagesPayload(
  raw: unknown,
): Record<string, number> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, number> = {};
  for (const [key, val] of Object.entries(raw)) {
    const rev = parsePositiveRevNumber(val);
    if (key.trim().length > 0 && rev !== null) out[key.trim()] = rev;
  }
  return out;
}

export function parseShellBoot(raw: unknown): MutableShellBoot {
  const rec = isRecord(raw) ? raw : {};
  const round = typeof rec.round === "number" ? rec.round : 1;
  return {
    sessionId: optStr(rec, "sessionId") ?? "",
    route: optStr(rec, "route") ?? "",
    round,
    latestRound: typeof rec.latestRound === "number" ? rec.latestRound : round,
    isSnapshot: Boolean(rec.isSnapshot),
    seenPages: parseSeenPagesPayload(rec.seenPages) ?? {},
    pageRevision: parsePositiveRevNumber(rec.pageRevision),
    tsxModuleUrl: nullStr(rec, "tsxModuleUrl"),
    htmlHash: nullStr(rec, "htmlHash"),
    roundProgress: isRoundProgressSummary(rec.roundProgress)
      ? rec.roundProgress
      : null,
    shellVersion: optStr(rec, "shellVersion") ?? "",
  };
}

function parseSessionSwitchPayload(
  raw: Record<string, unknown>,
): Pick<
  PairViewFragmentPayload,
  | "sessionId"
  | "sessionTitle"
  | "sessionLive"
  | "sessionPopHtml"
  | "overlayConfig"
> {
  return {
    sessionId: optStr(raw, "sessionId"),
    sessionTitle: optStr(raw, "sessionTitle"),
    sessionLive:
      typeof raw.sessionLive === "boolean" ? raw.sessionLive : undefined,
    sessionPopHtml: optStr(raw, "sessionPopHtml"),
    overlayConfig: isRecord(raw.overlayConfig) ? raw.overlayConfig : null,
  };
}

export function parseViewFragment(
  raw: unknown,
): PairViewFragmentPayload | null {
  if (!isRecord(raw)) return null;
  const route = optStr(raw, "route");
  const html = optStr(raw, "html");
  if (!route || html === undefined) return null;
  if (typeof raw.round !== "number" || typeof raw.latestRound !== "number") {
    return null;
  }
  return {
    documentTitle: optStr(raw, "documentTitle"),
    route,
    round: raw.round,
    latestRound: raw.latestRound,
    seenPages: parseSeenPagesPayload(raw.seenPages),
    roundLabel: optStr(raw, "roundLabel"),
    pageId: nullStr(raw, "pageId"),
    pageRevision: parsePositiveRevNumber(raw.pageRevision),
    data: raw.data,
    html,
    htmlHash: nullStr(raw, "htmlHash"),
    navHtml: optStr(raw, "navHtml"),
    roundPopHtml: optStr(raw, "roundPopHtml"),
    tsxModuleUrl: nullStr(raw, "tsxModuleUrl"),
    tsxCompileError: nullStr(raw, "tsxCompileError"),
    tailwindCss: optStr(raw, "tailwindCss"),
    isSnapshot: Boolean(raw.isSnapshot),
    snapshotInputs: isRecord(raw.snapshotInputs) ? raw.snapshotInputs : null,
    roundProgress: isRoundProgressSummary(raw.roundProgress)
      ? raw.roundProgress
      : null,
    shellVersion: optStr(raw, "shellVersion"),
    sendIntents: Array.isArray(raw.sendIntents) ? raw.sendIntents : undefined,
    sendDisabledReason: nullStr(raw, "sendDisabledReason"),
    outline: parseOutlinePayload(raw.outline),
    ...parseSessionSwitchPayload(raw),
  };
}

export type { RoundProgressSummary };
