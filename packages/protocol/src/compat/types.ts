/**
 * Shared domain types for artifacts, snapshots, index entries, anchors,
 * feedback, wake handles, delivery receipts, SSE connection states, and
 * overlay events exchanged between the MCP server, HTTP layer, and browser.
 */
import type { HighlightColorTokens } from "./user-theme.ts";

export type ArtifactFormat = "html" | "tsx" | "proxy";

export interface PinOffset {
  dx: number;
  dy: number;
}

export interface RelBox {
  x: number;
  y: number;
  w: number;
  h: number;
  offsetY?: number;
  pxHeight?: number;
}

export type Anchor =
  | {
      kind: "text";
      quote: string;
      prefix: string;
      suffix: string;
      occurrence: number;
      selector: string;
      line?: number;
      route?: string;
      pageId?: string;
      scrollY?: number;
    }
  | {
      kind: "element";
      selector: string;
      label: string;
      pinOffset?: PinOffset;
      route?: string;
      pageId?: string;
      scrollY?: number;
    }
  | {
      kind: "region";
      hostSelector: string;
      label?: string;
      relBox: RelBox;
      pinOffset?: PinOffset;
      route?: string;
      pageId?: string;
      scrollY?: number;
    }
  | {
      kind: "page";
      route?: string;
      pageId?: string;
    };

export interface Attachment {
  id: string;
  kind: "image" | "drawing" | "file";
  mimeType: string;
  fileName: string;
  filePath: string;
  bytes?: number;
  width: number;
  height: number;
  scene?: unknown;
}

export interface SourceRef {
  label: string;
  url?: string;
  path?: string;
}

export interface StepRef {
  title: string;
  status: "pending" | "running" | "done" | "error";
  detail?: string;
}

export interface Note {
  id: string;
  seq?: number;
  revision?: number;
  anchor: Anchor;
  text: string;
  draft: boolean;
  attachments: Attachment[];
  createdAt: string;
  updatedAt: string;
  submittedIn?: string;
}

export type DeliveryState =
  | "waking"
  | "delivered"
  | "wake_unavailable"
  | "wake_failed";

export interface DeliveryReceipt {
  state: DeliveryState;
  harness?: string;
  reason?: string;
  fallbackPrompt?: string;
  updatedAt: string;
}

export type ConnectionState =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "offline";

export interface ThreadOption {
  id: string;
  label: string;
  description?: string;
}

export interface ThreadMessage {
  reactions?: string[];
  id: string;
  author: "reviewer" | "agent";
  markdown: string;
  html?: string;
  tsx?: string;
  selectedOptionId?: string;
  attachments: Attachment[];
  sources?: SourceRef[];
  steps?: StepRef[];
  delivery?: DeliveryReceipt;
  createdAt: string;
}

export interface Thread {
  id: string;
  seq?: number;
  revision?: number;
  anchor: Anchor;
  title?: string;
  options?: ThreadOption[];
  messages: ThreadMessage[];
  includeInReview: boolean;
  lastSentAt?: string;
  resolvedAt?: string;
  resolved: boolean;
  unread: boolean;
  acknowledgedAt?: string;
  acknowledgedMessageId?: string;
  agreedAt?: string;
  agreedMessageId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface NoteOutcome {
  noteId: string;
  result: "changed" | "answered" | "unchanged";
  text: string;
}

export interface FileDiffSummary {
  path: string;
  added: number;
  removed: number;
}

export type ReplyOutcome = "updated" | "new_artifact" | "replied" | "done";

export interface ReplyCard {
  id: string;
  submissionId: string;
  outcome: ReplyOutcome;
  summary: string;
  nextArtifactId?: string;
  nextArtifactUrl?: string;
  notes?: NoteOutcome[];
  files?: FileDiffSummary[];
  sources?: SourceRef[];
  steps?: StepRef[];
  createdAt: string;
}

export interface Submission {
  id: string;
  eventId: string;
  summary: string;
  intent?: string;
  noteIds: string[];
  threadIds: string[];
  inputs: Record<string, unknown>;
  attachments?: Attachment[];
  delivery?: DeliveryReceipt;
  createdAt: string;
  reply?: ReplyCard;
}

export interface WakeHandle {
  harness: string;
  cwd: string;
  data: Record<string, string>;
  registeredAt: string;
}

export interface InputDescriptor {
  label: string;
  options?: Readonly<Record<string, string>>;
  emptyText?: string;
}

export interface ArtifactMeta {
  artifactId: string;
  title: string;
  format: ArtifactFormat;
  previousFormat?: "html" | "tsx";
  proxyTarget?: string;
  hasPrevious: boolean;
  revision: number;
  ownerHandle?: WakeHandle;
  lastUpdatedSinceSubmissionId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface LiveRunStep {
  text: string;
  at: string;
  status?: "running" | "done" | "error";
}

export interface LiveRun {
  runId: string;
  label: string;
  state: "running" | "done" | "error";
  startedAt: string;
  updatedAt: string;
  steps: LiveRunStep[];
}

export interface StatusLine {
  targetId: string;
  text: string;
  updatedAt: string;
  startedAt?: string;
  state?: "running" | "done" | "error";
}

export interface FeedbackState {
  artifactId: string;
  lastEventId: number;
  nextSeq?: number;
  notes: Note[];
  threads: Thread[];
  submissions: Submission[];
  inputs: Record<string, unknown>;
  inputMeta?: Record<string, InputDescriptor>;
  status?: StatusLine;
  runs?: Record<string, LiveRun>;
}

export interface SnapshotSummary {
  revision: number;
  format: "html" | "tsx";
  updatedAt: string;
  createdAt?: string;
  title: string;
  summary?: string;
  href?: string;
  pageId?: string;
  round?: number;
}

export interface ArtifactIndexPageSummary {
  id: string;
  title: string;
  href: string;
  latestRevision?: number;
  updatedAt?: string;
}

export interface ArtifactIndexThreadSummary {
  id: string;
  title: string;
  state: "unread" | "replying" | "waiting" | "resolved";
  updatedAt: string;
  author?: "reviewer" | "agent";
  excerpt?: string;
}

export interface ArtifactIndexDraftSummary {
  id: string;
  text: string;
  updatedAt: string;
}

export interface ArtifactIndexEntry {
  artifactId: string;
  title: string;
  format: ArtifactFormat;
  url: string;
  updatedAt: string;
  revision: number;
  unreadCount: number;
  draftCount: number;
  archived?: boolean;
  kindLabel?: string;
  targetKind?: "artifact" | "collection";
  liveness?: "live" | "offline" | "archived";
  proxyTarget?: string;
  revisionSummary?: string;
  round?: number;
  pageCount?: number;
  openThreadCount?: number;
  activeRunCount?: number;
  statusText?: string;
  pages?: ArtifactIndexPageSummary[];
  recentThreads?: ArtifactIndexThreadSummary[];
  drafts?: ArtifactIndexDraftSummary[];
}

export interface ArtifactSnapshot {
  meta: ArtifactMeta;
  feedback: FeedbackState;
  url: string;
  phoneUrl?: string;
}

export type ServerEvent =
  | { type: "snapshot"; snapshot: ArtifactSnapshot }
  | { type: "feedback"; feedback: FeedbackState }
  | { type: "status"; status?: StatusLine; runs?: Record<string, LiveRun> }
  | {
      type: "updated";
      revision: number;
      hasPrevious: boolean;
      pageId?: string;
      outline?: OverlayOutlineConfig;
    }
  | { type: "thread_reply"; threadId: string; message: ThreadMessage }
  | { type: "reply_feedback"; submissionId: string; reply: ReplyCard }
  | {
      type: "delivery";
      targetKind: "submission" | "thread";
      targetId: string;
      messageId?: string;
      receipt: DeliveryReceipt;
    }
  | { type: "inbox_changed"; targetId?: string }
  | { type: "hubs_changed"; targetId?: string };

export interface DockActionConfig {
  id: string;
  label: string;
  icon: "sidebar" | "menu" | "home" | "layers" | "custom";
  svgPath?: string;
  position?: "start" | "end";
  active?: boolean;
  eventName?: string;
  href?: string;
  shortcut?: string;
  priority?: number;
  badge?: string | number;
}

export interface SettingsSelectOption {
  value: string;
  label: string;
}

export type SettingsFieldConfig =
  | {
      id: string;
      kind: "toggle";
      label: string;
      description?: string;
      value: boolean;
      disabled?: boolean;
    }
  | {
      id: string;
      kind: "select";
      label: string;
      description?: string;
      value: string;
      options: readonly SettingsSelectOption[];
      disabled?: boolean;
    }
  | {
      id: string;
      kind: "action";
      label: string;
      description?: string;
      actionLabel: string;
      tone?: "neutral" | "accent" | "danger";
      disabled?: boolean;
    }
  | {
      id: string;
      kind: "info";
      label: string;
      description?: string;
      value: string;
    };

export interface SettingsSectionConfig {
  id: string;
  label: string;
  icon?: string;
  description?: string;
  fields: readonly SettingsFieldConfig[];
  eventName?: string;
}

export interface SendIntentOption {
  id: string;
  label: string;
  description: string;
  isDefault?: boolean;
}

export interface OverlayRevisionEntry {
  revision: number;
  summary?: string;
  round?: number;
  createdAt: string;
  href: string;
  current?: boolean;
}

export interface OverlayOutlinePage {
  id: string;
  title: string;
  href: string;
  current?: boolean;
  latestRevision: number;
  currentRevision: number;
  revisions: readonly OverlayRevisionEntry[];
}

export interface OverlayOutlineConfig {
  kind: "artifact" | "collection";
  id: string;
  title: string;
  currentRevision: number;
  latestRevision: number;
  latestHref: string;
  pages: readonly OverlayOutlinePage[];
}

export type OverlayDockSlot =
  | "tl"
  | "tc"
  | "tr"
  | "lt"
  | "lm"
  | "lb"
  | "rt"
  | "rm"
  | "rb"
  | "bl"
  | "bc"
  | "br";

export type OverlayStatusSlot = "tl" | "tc" | "tr" | "bl" | "bc" | "br";
export type OverlayCompactSlot = "tc" | "bc";
export type OverlayStatusVisibility =
  | "visible"
  | "active"
  | "tucked"
  | "hidden";
export type OverlayActivityBarMode = "sweep" | "pulse" | "calm" | "off";
export type OverlayCommentMode = "note" | "ask";
export type OverlayFrameEdge = "left" | "right" | "top" | "bottom";

export interface OverlayPreferences {
  desktop?: {
    dockSlot?: OverlayDockSlot;
    statusSlot?: OverlayStatusSlot;
    statusVisibility?: OverlayStatusVisibility;
    attachToFrame?: boolean;
  };
  compact?: {
    dockSlot?: OverlayCompactSlot;
    statusSlot?: OverlayCompactSlot;
    statusVisibility?: OverlayStatusVisibility;
  };
  activityBar?: OverlayActivityBarMode;
  defaultCommentMode?: OverlayCommentMode;
  quickReactions?: readonly string[];
  staleRunMinutes?: number;
}

export interface OverlayConfig {
  artifactId: string;
  title: string;
  apiBase: string;
  revision: number;
  hasPrevious: boolean;
  themeCss?: string;
  highlightColors?: HighlightColorTokens;
  proxyOrigin?: string;
  ignoreSelectors?: string[];
  dockActions?: DockActionConfig[];
  settingsSections?: readonly SettingsSectionConfig[];
  sendIntents?: SendIntentOption[];
  liveness?: "live" | "offline" | "archived";
  handoffPrompt?: string;
  namespace?: string;
  scopeLabel?: string;
  revisionLabel?: string;
  hubBase?: string;
  revisionHrefTemplate?: string;
  hideRevisionFooter?: boolean;
  readOnlyNotes?: boolean;
  sendDisabledReason?: string;
  /** When true, scope route comments/pins/highlights to the viewed revision. */
  scopeCommentsByRevision?: boolean;
  suppressStatusPill?: boolean;
  hostOwnsNavigation?: boolean;
  frameSelector?: string;
  frameEdges?: readonly OverlayFrameEdge[];
  outline?: OverlayOutlineConfig;
  overlayPrefs?: OverlayPreferences;
}
