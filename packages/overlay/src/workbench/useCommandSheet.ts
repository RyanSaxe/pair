/**
 * Connects the `CommandSheet` props, `workbenchStore`, and hub client to the
 * derived list and hubs the Workbench renders. Lifecycle hooks live in
 * `hooks/useWorkbenchLifecycle.ts`.
 */
import { createContext, useContext, useMemo, type RefObject } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type {
  Attachment,
  DeliveryReceipt,
  FeedbackState,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { SheetStageOriginInput } from "../drawing/stageSession.ts";
import { useOverlayPrefsLive } from "../dock/dockMachine.ts";
import { useInboxIncomingSections } from "../hooks/useInboxIncoming.ts";
import {
  useHubSearchSync,
  useHubsRefreshSignal,
  useRecordCurrentHubSeen,
} from "../hooks/useWorkbenchLifecycle.ts";
import { readLastVisitedHubId } from "../lib/navigation.ts";
import { useLiveClock } from "../state/liveClock.ts";
import { resolveStaleRunMinutes } from "../state/runStatus.ts";
import type {
  SheetInitialTab,
  SheetPendingReplyDraft,
} from "../store/overlayStore.ts";
import type { WakeRetryRequest } from "../transport.ts";
import {
  getHubDataClient,
  useHubsSnapshot,
  useSearchSnapshot,
} from "./hubDataClient.ts";
import {
  deriveHubs,
  computeTotalHubUnseenCount,
  useHubSeenMap,
} from "./hubModel.ts";
import type { SheetHandlers } from "./useSheetHandlers.ts";
import { deriveWorkbench } from "./workbenchItems.ts";
import {
  detectNamespaceCompletion,
  type PageVersionEntry,
  type PendingWorkbenchReply,
  type RemoteEnrichedThread,
  type WorkbenchItem,
} from "./workbenchModel.ts";
import {
  resolveSelectedWorkbenchItem,
  useWorkbenchStore,
  type WorkbenchState,
  type WorkbenchStore,
} from "./workbenchStore.ts";

interface SheetLightboxRequest {
  readonly attachment: Attachment;
  readonly editable: boolean;
  readonly initialTab: SheetInitialTab;
  readonly initialThreadId?: string;
  readonly targetId: string;
  readonly pendingReplyDraft?: SheetPendingReplyDraft;
}

export interface CommandSheetProps {
  readonly workbenchStore: WorkbenchStore;
  readonly openKey: string;
  readonly artifactId: string;
  readonly artifactTitle: string;
  readonly apiBase: string;
  readonly hubBase?: string;
  readonly namespace?: string;
  readonly scopeLabel?: string;
  readonly initialTab?: SheetInitialTab;
  readonly initialThreadId?: string;
  readonly initialNotificationId?: string;
  readonly pendingReplyDraft?: SheetPendingReplyDraft;
  readonly returnToPopover?: {
    readonly label: string;
    readonly isThread: boolean;
    readonly onReturn: () => void;
  };
  readonly hasPrevious: boolean;
  readonly revision: number;
  readonly feedback: FeedbackState;
  readonly unreadThreadIds: ReadonlySet<string>;
  readonly notifications: readonly NotificationItem[];
  readonly remoteThreads: readonly RemoteEnrichedThread[];
  readonly hubsRefreshSignal?: number;
  readonly currentRoute: string;
  readonly escapeHandlerRef?: RefObject<(() => boolean) | null>;
  readonly onMarkNotificationRead: (id: string) => void;
  readonly onJumpNotification: (item: NotificationItem) => void;
  readonly onClose: () => void;
  readonly onSelectNote: (noteId: string) => void;
  readonly onSelectThread: (
    threadId: string,
    draft?: { readonly text: string; readonly attachments: Attachment[] },
  ) => void;
  readonly undoDelete?: { noteNumber: number; undo: () => void };
  readonly onDeleteNote?: (noteId: string) => void;
  readonly onResolveThread: (threadId: string, resolved: boolean) => void;
  readonly onReaction: (
    threadId: string,
    messageId: string,
    emoji: string,
  ) => void;
  readonly onMarkThreadRead: (threadId: string) => void;
  readonly onActiveThreadChange?: (threadId: string | null) => void;
  readonly onReplyThread: (
    threadId: string,
    markdown: string,
    attachments: Attachment[],
  ) => void;
  readonly onUploadFile: (
    targetId: string,
    file: File,
  ) => Promise<Attachment | null>;
  readonly onOpenDraw: (origin: SheetStageOriginInput) => void;
  readonly onEditDrawing: (
    attachment: Attachment,
    origin: Omit<SheetStageOriginInput, "replaceAttachmentId">,
  ) => void;
  readonly onPreviewAttachment: (req: SheetLightboxRequest) => void;
  readonly onRetryWake?: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
  readonly onPingRun?: (
    runId: string,
    targetId?: string,
  ) => Promise<void> | void;
}

const NO_ATTACHMENTS: readonly Attachment[] = [];

/** The selected item's own draft, queued replies, and chosen page version. */
function selectActiveDraft(
  state: WorkbenchState,
  selected: WorkbenchItem | null,
) {
  const key = selected?.key ?? "";
  const { selectedPageVersion } = state;
  const isMine = (reply: PendingWorkbenchReply): boolean =>
    selected?.kind === "thread" &&
    reply.targetId === selected.targetId &&
    reply.threadId === selected.threadId;
  const pageVersion: PageVersionEntry | null =
    selectedPageVersion?.itemKey === key ? selectedPageVersion.version : null;
  return {
    draft: state.drafts[key] ?? "",
    attachments: state.draftAttachments[key] ?? NO_ATTACHMENTS,
    pending: state.pendingReplies.filter(isMine),
    pageVersion,
  };
}

function useDerivedWorkbench(props: CommandSheetProps, state: WorkbenchState) {
  const { hubs } = useHubsSnapshot(props.hubBase ?? "");
  const search = useSearchSnapshot(props.hubBase ?? "");
  const { staleRunMinutes: configuredStaleRunMinutes } = useOverlayPrefsLive();
  const clock = useLiveClock();
  const staleRunMinutes = resolveStaleRunMinutes(
    configuredStaleRunMinutes,
    clock,
  );
  const {
    artifactId,
    artifactTitle,
    namespace = "default",
    scopeLabel,
    currentRoute,
    feedback,
    unreadThreadIds,
    notifications,
    remoteThreads,
    initialThreadId,
    initialNotificationId,
  } = props;
  const { view, query, caret, localOnly, selectedKinds, stickyKeys } = state;
  return useMemo(
    () =>
      deriveWorkbench({
        artifactId,
        artifactTitle,
        namespace,
        scopeLabel,
        currentRoute,
        feedback,
        unreadThreadIds,
        notifications,
        remoteThreads,
        initialThreadId,
        initialNotificationId,
        hubs,
        search,
        staleRunMinutes,
        nowMs: clock.nowMs,
        staleAllowed: clock.staleAllowed,
        view,
        query,
        caret,
        localOnly,
        selectedKinds,
        stickyKeys,
      }),
    [
      artifactId,
      artifactTitle,
      namespace,
      scopeLabel,
      currentRoute,
      feedback,
      unreadThreadIds,
      notifications,
      remoteThreads,
      initialThreadId,
      initialNotificationId,
      hubs,
      search,
      staleRunMinutes,
      clock.nowMs,
      clock.staleAllowed,
      view,
      query,
      caret,
      localOnly,
      selectedKinds,
      stickyKeys,
    ],
  );
}

function useHubsModel(props: CommandSheetProps, state: WorkbenchState) {
  const { artifactId, hubBase = "" } = props;
  const { hubs, loaded, busyIds } = useHubsSnapshot(hubBase);
  const seenMap = useHubSeenMap();
  useHubsRefreshSignal(hubBase, props.hubsRefreshSignal);
  useRecordCurrentHubSeen(
    hubs.find((item) => item.artifactId === artifactId),
    hubBase,
  );
  const lastVisitedId = useMemo(
    () => readLastVisitedHubId(artifactId),
    [artifactId],
  );
  return {
    ...deriveHubs({
      hubs,
      currentArtifactId: artifactId,
      lastVisitedId,
      query: state.query,
      statusFilter: state.hubStatusFilter,
      selectedKind: state.hubSelectedKind,
      selectedHubId: state.selectedHubId,
      expandedSections: state.expandedHubSections,
    }),
    all: hubs,
    loaded,
    busyIds,
    seenMap,
    lastVisitedId,
    unseenCount: computeTotalHubUnseenCount(hubs, seenMap, artifactId),
  };
}

export function useCommandSheetModel(props: CommandSheetProps) {
  const { workbenchStore, hubBase = "" } = props;
  const state = useWorkbenchStore(workbenchStore);
  const data = useDerivedWorkbench(props, state);
  const hubs = useHubsModel(props, state);
  useHubSearchSync({
    hubBase,
    query: data.parsedQuery.searchText,
    namespace: data.parsedQuery.token?.value || null,
    defaultNamespace: props.namespace,
  });
  const inboxOrder = useInboxIncomingSections({
    rawSections: data.sections,
    epochKey: data.orderEpochKey,
    trackIncomingUnread: state.view === "inbox" && !data.isFiltered,
  });
  const visibleItems = inboxOrder.sections.flatMap((section) => section.items);
  const selected = resolveSelectedWorkbenchItem({
    ...props,
    visibleItems,
    selectedKey: state.selectedKey,
  });
  const completion =
    state.view === "hubs" || state.completionDismissed
      ? null
      : detectNamespaceCompletion({
          raw: state.query,
          caret: state.caret,
          knownNamespaces: data.knownNamespaces,
        });
  return {
    client: getHubDataClient(hubBase),
    isHubsView: state.view === "hubs",
    state,
    data,
    hubs,
    completion,
    inboxOrder,
    visibleItems,
    selected,
    active: selectActiveDraft(state, selected),
  };
}

export type SheetModel = ReturnType<typeof useCommandSheetModel>;

export interface WorkbenchContextValue {
  readonly props: CommandSheetProps;
  readonly model: SheetModel;
  readonly handlers: SheetHandlers;
  readonly paneVisible: boolean;
  readonly isNarrow: boolean;
  readonly onStepMatch?: (delta: -1 | 1) => void;
}

export const WorkbenchContext = createContext<WorkbenchContextValue | null>(
  null,
);

export function useWorkbenchContext(): WorkbenchContextValue {
  const ctx = useContext(WorkbenchContext);
  if (!ctx) throw new Error("WorkbenchContext missing");
  return ctx;
}
