import type {
  RoundProgressSummary,
  ShellClientBootstrap,
} from "../shared/work-copy.ts";

export type NavMode = "push" | "popstate" | "refresh";

export type NavigateModeOrOptions =
  | NavMode
  | {
      readonly mode?: NavMode;
      readonly trustedGesture?: boolean;
    };

export interface MutableShellBoot {
  readonly sessionId: string;
  round: number;
  latestRound: number;
  readonly seenPages: Readonly<Record<string, number>>;
  readonly pageRevision: number | null;
  readonly tsxModuleUrl: string | null;
  readonly roundProgress: RoundProgressSummary | null;
  readonly shellVersion: string;
}

export interface OverlayOutlinePayload {
  readonly currentRevision?: number;
  readonly latestRevision?: number;
  readonly [key: string]: unknown;
}

export interface PairViewFragmentPayload {
  readonly title?: string;
  readonly documentTitle?: string;
  readonly route: string;
  readonly round: number;
  readonly latestRound: number;
  readonly seenPages?: Readonly<Record<string, number>>;
  readonly roundLabel?: string;
  readonly pageId?: string | null;
  readonly pageRevision?: number | null;
  readonly data?: unknown;
  readonly html: string;
  readonly navHtml?: string;
  readonly roundPopHtml?: string;
  readonly tsxModuleUrl?: string | null;
  readonly tsxCompileError?: string | null;
  readonly tailwindCss?: string;
  readonly isSnapshot?: boolean;
  readonly snapshotInputs?: Record<string, unknown> | null;
  readonly roundProgress?: RoundProgressSummary | null;
  readonly shellVersion?: string;
  readonly sendIntents?: readonly unknown[];
  readonly sendDisabledReason?: string | null;
  readonly outline?: OverlayOutlinePayload | null;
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

export interface OverlayApi {
  readonly pushStatus?: (detail: OverlayStatusPayload) => void;
  readonly setDockActionBadge?: (id: string, badge: number | null) => void;
  readonly setDockHidden?: (hidden: boolean) => void;
  readonly openModal?: (spec: Record<string, unknown>) => void;
  readonly closeModal?: (id: string) => void;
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

export function nullStr(
  rec: Record<string, unknown>,
  key: string,
): string | null {
  const val = rec[key];
  return typeof val === "string" ? val : null;
}

export function isRoundProgressSummary(
  value: unknown,
): value is RoundProgressSummary {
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
  if (Array.isArray(raw)) {
    const out: Record<string, number> = {};
    for (const item of raw) {
      if (typeof item === "string" && item.trim().length > 0) {
        out[item.trim()] = 1;
      }
    }
    return out;
  }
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
    round,
    latestRound: typeof rec.latestRound === "number" ? rec.latestRound : round,
    seenPages: parseSeenPagesPayload(rec.seenPages) ?? {},
    pageRevision: parsePositiveRevNumber(rec.pageRevision),
    tsxModuleUrl: nullStr(rec, "tsxModuleUrl"),
    roundProgress: isRoundProgressSummary(rec.roundProgress)
      ? rec.roundProgress
      : null,
    shellVersion: optStr(rec, "shellVersion") ?? "",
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
    title: optStr(raw, "title"),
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
  };
}

export type { RoundProgressSummary, ShellClientBootstrap };
