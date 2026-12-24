/**
 * Split Command Workbench shell (`.sheet.cw`): reads single-owner
 * `workbenchStore` and coalesced `HubDataClient`, provides `WorkbenchContext`,
 * wires `OverlaySurface` + `useSurfaceInteraction` + `useWorkbenchLifecycle`,
 * and renders header, filters, list, reading pane, and hubs split.
 * Pure UI — zero `useEffect`.
 */
import type { ReactElement } from "react";
import { useMemo, useRef } from "react";
import { OverlaySurface } from "../components/OverlaySurface.tsx";
import { useSurfaceInteraction } from "../hooks/surfaceInteraction.ts";
import { useWorkbenchLifecycle } from "../hooks/useWorkbenchLifecycle.ts";
import { isCoarsePointer, useVisualViewportSelect } from "../viewport.ts";
import {
  selectActiveDraftState,
  useCommandSheetModel,
  useSheetHandlers,
  WorkbenchContext,
  type CommandSheetProps,
  type SheetLightboxRequest,
} from "./useCommandSheet.ts";
import { WorkbenchDetailPane } from "./WorkbenchDetailPane.tsx";
import { WorkbenchFilterBar, WorkbenchSearchBar } from "./WorkbenchHeader.tsx";
import { WorkbenchHubsSplit } from "./WorkbenchHubs.tsx";
import { WorkbenchList } from "./WorkbenchList.tsx";
import {
  handleWorkbenchDialogKeyDown,
  resolveWorkbenchPlacement,
} from "./workbenchNav.ts";

export type { CommandSheetProps, SheetLightboxRequest };

const selectIsNarrow = (s: { readonly narrow: boolean }): boolean => s.narrow;
const selectSurfaceMode = (s: {
  readonly surfaceMode: "floating" | "sheet";
}): "floating" | "sheet" => s.surfaceMode;

export function CommandSheet(props: CommandSheetProps): ReactElement {
  const isNarrow = useVisualViewportSelect(selectIsNarrow);
  const surfaceMode = useVisualViewportSelect(selectSurfaceMode);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const paneRef = useRef<HTMLElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const { workbenchStore: store } = props;

  const model = useCommandSheetModel(props);
  const { state, data, selected } = model;
  const isHubsView = state.view === "hubs";
  const paneVisible =
    (!isNarrow || state.mobileView === "detail") && !isHubsView;

  const interaction = useSurfaceInteraction({
    key: "sheet",
    surfaceRef: dialogRef,
    tall: true,
    onCollapse: props.onClose,
  });
  const handlers = useSheetHandlers(props, model, {
    dialogRef,
    searchRef,
    paneRef,
    composerRef,
  });
  useWorkbenchLifecycle({
    store,
    dialogRef,
    escapeHandlerRef: props.escapeHandlerRef,
    onEscape: handlers.handleEscape,
    onCycleUnread: handlers.cycleUnread,
    paneVisible,
    allowAutoMarkRead: state.view === "inbox",
    selected,
    markItemRead: handlers.markItemRead,
    onActiveThreadChange: props.onActiveThreadChange,
    hasHubArchiveToast: state.hubArchiveToast !== null,
    onRestoreSearchFocus: handlers.focusSearchHome,
  });

  const active = selectActiveDraftState(state, selected);
  const matchActive =
    data.parsedQuery.searchText.trim().length > 0 &&
    !isHubsView &&
    model.visibleItems.length > 0 &&
    selected !== null;
  const onStepMatch = useMemo(
    () =>
      matchActive
        ? (delta: -1 | 1): void => store.dispatch({ type: "step_match", delta })
        : undefined,
    [matchActive, store],
  );
  const ctxValue = useMemo(
    () => ({ props, model, handlers, active, paneVisible, onStepMatch }),
    [props, model, handlers, active, paneVisible, onStepMatch],
  );

  return (
    <WorkbenchContext.Provider value={ctxValue}>
      <OverlaySurface
        dialogRef={dialogRef}
        className="sheet cw"
        stageClassName="sheet-scrim"
        stageZIndex="var(--z-sheet, 2147483030)"
        placement={resolveWorkbenchPlacement(surfaceMode)}
        scrim="always"
        ariaLabel="Inbox, hubs and search"
        ariaModal
        dialogAttrs={{
          "data-view": state.mobileView,
          "data-tray-tall": "true",
          "data-hubs": isHubsView ? "true" : undefined,
        }}
        floatingStyle={interaction.size}
        interaction={interaction}
        modalFocus={{
          autoFocus: !isCoarsePointer() && !props.initialThreadId,
          restoreSelector: '[data-act="bell"]',
        }}
        onDismiss={props.onClose}
        onKeyDown={(ev) =>
          handleWorkbenchDialogKeyDown(ev, {
            selected,
            draft: active.currentDraft,
            hasActiveToast: isHubsView && state.hubArchiveToast !== null,
            hasOpenFilterMenu: state.openFilterMenu !== null,
            currentView: state.view,
            isQueryEmpty: state.query.length === 0,
            onChangeView: handlers.changeView,
            onUndo: () => {
              if (isHubsView) handlers.undoArchive();
            },
            onActivateSelected: handlers.activateActive,
            onPickOption: (opt) => {
              if (!isHubsView && selected?.kind === "thread") {
                handlers.sendThreadReply(selected, opt.label, {
                  selectedOption: opt,
                });
              }
            },
            onMoveList: handlers.moveActiveList,
            onStepMatch,
            onCycleUnread: handlers.cycleUnread,
            onEnterPane: handlers.enterRightPane,
            onFocusSearch: handlers.focusSearchNow,
          })
        }
      >
        <WorkbenchSearchBar inputRef={searchRef} />
        {isHubsView ? (
          <WorkbenchHubsSplit paneRef={paneRef} />
        ) : (
          <>
            <WorkbenchFilterBar />
            <WorkbenchList />
            <WorkbenchDetailPane paneRef={paneRef} composerRef={composerRef} />
          </>
        )}
      </OverlaySurface>
    </WorkbenchContext.Provider>
  );
}
