/**
 * Status pill, shelf, action, and selector input types for the console.
 */
import type {
  ConnectionState,
  FeedbackState,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { HostStatusMessage } from "../hostBridge.ts";
import type { WakeRetryRequest } from "../transport.ts";
import type { CalmRunSummary } from "./statusRuns.ts";

export type StatusPillTone = "warn" | "accent" | "ok" | "neutral" | "danger";

export type StatusPillAction =
  | { kind: "open_thread"; threadId: string }
  | { kind: "open_sheet" }
  | { kind: "reload_revision" }
  | { kind: "undo_delete"; noteId: string }
  | { kind: "cancel_pick" }
  | { kind: "cancel_capture" }
  | { kind: "navigate_href"; href: string }
  | { kind: "host_action"; onAction: () => void };

export const UNDO_DELETE_DURATION_MS = 3500;
export const SENT_TOAST_DURATION_MS = 3000;

export interface StatusShelfItem {
  readonly tone: StatusPillTone;
  readonly text: string;
  readonly shortText?: string;
  readonly busy?: boolean;
  readonly copyText?: string;
  readonly copyLabel?: string;
  readonly copyFallback?: boolean;
  readonly retryTarget?: WakeRetryRequest;
  readonly actionLabel?: string;
  readonly actionTone?: "accent" | "ok" | "neutral";
  readonly action?: StatusPillAction;
  readonly dismissKey?: string;
  readonly bypassSuppress?: boolean;
  readonly drainDurationMs?: number;
}

export interface StatusPillModel extends StatusShelfItem {
  calmLabel?: string;
  elapsedText?: string;
  elapsedIsJustNow?: boolean;
  runs?: readonly CalmRunSummary[];
  drawerEnabled?: boolean;
  drawerOfflineHandoff?: boolean;
  idle?: boolean;
  secondaryLabel?: string;
  secondaryAction?: StatusPillAction;
  shelves?: readonly StatusShelfItem[];
}

export type StatusBanner =
  | { kind: "thread_reply"; threadId: string; threadNumber: number }
  | { kind: "revision_ready"; revision: number }
  | { kind: "submission_reply"; summary: string }
  | { kind: "feedback_sent" };

export interface UndoDeleteToast {
  noteId: string;
  noteNumber: number;
}

export interface StatusPillInput {
  connectionState: ConnectionState;
  sending: boolean;
  feedback: FeedbackState;
  openThreadId?: string | null;
  seenThreadReplyKeys?: Readonly<Record<string, string>>;
  revision?: number;
  loadedRevision?: number;
  errorMessage?: string | null;
  banner?: StatusBanner | null;
  undoDelete?: UndoDeleteToast | null;
  dismissedStates?: ReadonlySet<string>;
  liveness?: "live" | "offline" | "archived";
  readOnlyNotes?: boolean;
  handoffText?: string;
  hostStatus?: HostStatusMessage | null;
  nowMs?: number;
}
