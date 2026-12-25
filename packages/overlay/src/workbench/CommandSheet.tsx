/**
 * Split Command Workbench shell (`.sheet.cw`): connects the model, handlers, and
 * lifecycle hooks, and renders search, filters, list, reading pane, and hubs.
 */
import type { ReactElement } from "react";
import { useMemo, useRef } from "react";
import { OverlaySurface } from "../components/OverlaySurface.tsx";
import { useSurfaceInteraction } from "../hooks/surfaceInteraction.ts";
import { useWorkbenchLifecycle } from "../hooks/useWorkbenchLifecycle.ts";
import { isCoarsePointer, useVisualViewportSelect } from "../viewport.ts";
import {
  useCommandSheetModel,
  WorkbenchContext,
  type CommandSheetProps,
  type SheetLightboxRequest,
} from "./useCommandSheet.ts";
import { useSheetHandlers } from "./useSheetHandlers.ts";
import { WorkbenchDetailPane } from "./WorkbenchDetailPane.tsx";
import {
  WorkbenchFilterBar,
  WorkbenchHubFilterBar,
} from "./WorkbenchFilters.tsx";
import { WorkbenchSearchBar } from "./WorkbenchHeader.tsx";
import { WorkbenchHubList } from "./WorkbenchHubs.tsx";
import { WorkbenchHubPane } from "./WorkbenchHubPane.tsx";
import { WorkbenchList } from "./WorkbenchList.tsx";
import { handleWorkbenchDialogKeyDown } from "./workbenchNav.ts";

export type { CommandSheetProps, SheetLightboxRequest };

export function CommandSheet(props: CommandSheetProps): ReactElement {
  const isNarrow = useVisualViewportSelect((s) => s.narrow);
  const surfaceMode = useVisualViewportSelect((s) => s.surfaceMode);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const paneRef = useRef<HTMLElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const { workbenchStore: store } = props;

  const model = useCommandSheetModel(props);
  const { state, data, selected, isHubsView } = model;
  const paneVisible =
    (!isNarrow || state.mobileView === "detail") && !isHubsView;

  const interaction = useSurfaceInteraction({
    key: "sheet",
    surfaceRef: dialogRef,
    tall: true,
    onCollapse: props.onClose,
  });
  const handlers = useSheetHandlers(props, model, {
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

  const canStepMatches =
    data.parsedQuery.searchText !== "" && !isHubsView && selected !== null;
  const onStepMatch = useMemo(
    () =>
      canStepMatches
        ? (delta: -1 | 1): void => store.dispatch({ type: "step_match", delta })
        : undefined,
    [canStepMatches, store],
  );
  const ctxValue = useMemo(
    () => ({ props, model, handlers, paneVisible, onStepMatch }),
    [props, model, handlers, paneVisible, onStepMatch],
  );

  return (
    <WorkbenchContext.Provider value={ctxValue}>
      <OverlaySurface
        dialogRef={dialogRef}
        className="sheet cw"
        stageClassName="sheet-scrim"
        stageZIndex="var(--z-sheet, 2147483030)"
        placement={surfaceMode === "sheet" ? "sheet-bottom" : "center"}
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
        onKeyDown={(ev) => handleWorkbenchDialogKeyDown(ev, ctxValue)}
      >
        <WorkbenchSearchBar inputRef={searchRef} />
        {isHubsView ? (
          <>
            <WorkbenchHubFilterBar />
            <WorkbenchHubList />
            <WorkbenchHubPane paneRef={paneRef} />
          </>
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
