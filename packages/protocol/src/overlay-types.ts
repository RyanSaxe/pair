/**
 * Shared domain types for artifacts, snapshots, index entries, anchors,
 * feedback, wake handles, delivery receipts, SSE connection states, and
 * overlay events exchanged between the MCP server, HTTP layer, and browser.
 */
import type { ThreadOption } from "./domain.ts";
import type {
  DeliveryReceipt,
  DeliveryState,
  FeedbackState,
  FileDiffSummary,
  InputDescriptor,
  LiveRun,
  LiveRunStep,
  NoteOutcome,
  OverlayAnchor,
  OverlayAttachment,
  OverlayNote,
  OverlaySubmission,
  OverlayThread,
  OverlayThreadMessage,
  PinOffset,
  RelBox,
  ReplyCard,
  ReplyOutcome,
  SourceRef,
  StatusLine,
  StepRef,
} from "./overlay.ts";
import type { HighlightColorTokens } from "./user-theme.ts";

export type {
  DeliveryReceipt,
  DeliveryState,
  FeedbackState,
  FileDiffSummary,
  InputDescriptor,
  LiveRun,
  LiveRunStep,
  NoteOutcome,
  OverlayAnchor as Anchor,
  OverlayAttachment as Attachment,
  OverlayNote as Note,
  OverlaySubmission as Submission,
  OverlayThread as Thread,
  OverlayThreadMessage as ThreadMessage,
  PinOffset,
  RelBox,
  ReplyCard,
  ReplyOutcome,
  SourceRef,
  StatusLine,
  StepRef,
  ThreadOption,
};

export type ArtifactFormat = "html" | "tsx" | "proxy";

export type ConnectionState =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "offline";

export interface WakeHandle {
  harness: string;
  cwd: string;
  data: Record<string, string>;
  registeredAt: string;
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
  unseen?: boolean;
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
  seenRevision?: number;
  unreadCount: number;
  draftCount: number;
  archived?: boolean;
  scratch?: boolean;
  parentTargetId?: string;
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
  liveness?: "live" | "offline" | "archived";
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
      liveness?: "live" | "offline" | "archived";
    }
  | {
      type: "artifact_data_updated";
      targetId: string;
      artifactId: string;
      pageId?: string;
      revision: number;
      updatedAt: string;
    }
  | { type: "liveness"; liveness: "live" | "offline" | "archived" }
  | { type: "thread_reply"; threadId: string; message: OverlayThreadMessage }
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
