/**
 * Shared domain types for artifacts, snapshots, index entries, anchors,
 * feedback, wake handles, delivery receipts, SSE connection states, and
 * overlay events exchanged between the MCP server, HTTP layer, and browser.
 */
import type { LivenessState, ThreadOption, ThreadState } from "./domain.ts";
import type {
  DeliveryReceipt,
  DeliveryState,
  FeedbackState,
  FileDiffSummary,
  InputDescriptor,
  LiveRun,
  LiveRunStep,
  NoteOutcome,
  OverlayActivityBarMode,
  OverlayAnchor,
  OverlayAttachment,
  OverlayCommentMode,
  OverlayCompactSlot,
  OverlayDockSlot,
  OverlayNote,
  OverlayPreferences,
  OverlayStatusSlot,
  OverlayStatusVisibility,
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
  OverlayActivityBarMode,
  OverlayAnchor as Anchor,
  OverlayAttachment as Attachment,
  OverlayCommentMode,
  OverlayCompactSlot,
  OverlayDockSlot,
  OverlayNote as Note,
  OverlayPreferences,
  OverlayStatusSlot,
  OverlayStatusVisibility,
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
  state: ThreadState;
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
  liveness?: LivenessState;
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
  liveness?: LivenessState;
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
      liveness?: LivenessState;
    }
  | {
      type: "artifact_data_updated";
      targetId: string;
      artifactId: string;
      pageId?: string;
      revision: number;
      updatedAt: string;
    }
  | { type: "liveness"; liveness: LivenessState }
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

interface SettingsFieldBase {
  id: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

export type SettingsFieldConfig =
  | (SettingsFieldBase & { kind: "toggle"; value: boolean })
  | (SettingsFieldBase & {
      kind: "select";
      value: string;
      options: readonly SettingsSelectOption[];
    })
  | (SettingsFieldBase & {
      kind: "action";
      actionLabel: string;
      tone?: "neutral" | "accent" | "danger";
    })
  | (Omit<SettingsFieldBase, "disabled"> & { kind: "info"; value: string });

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

export type OverlayFrameEdge = "left" | "right" | "top" | "bottom";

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
  liveness?: LivenessState;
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
