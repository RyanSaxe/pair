/**
 * Unified Top-Edge Console: pure UI component consuming `OverlayStore`,
 * `ConsoleStore`, `useOverlayPrefsLive`, and `useVisualViewport`, with all
 * external DOM/browser synchronization in `hooks/useConsoleLifecycle.ts`.
 */
import { type ReactElement, useMemo, useRef, useState } from "react";
import { ChevronDown, Minus } from "lucide-react";
import { useOverlayPrefsLive } from "../state/overlayPrefs.ts";
import { useSyncStatusClearanceVars } from "../hooks/useDockLifecycle.ts";
import {
  useConsoleLifecycle,
  useShownConsole,
} from "../hooks/useModalFocus.ts";
import { flagAttr } from "../lib/dom.ts";
import { useLiveClock } from "../state/liveClock.ts";
import {
  readActiveStatusSlot,
  readActiveStatusVisibility,
  type ActivityBarMode,
} from "../state/overlayPrefs.ts";
import { resolveStaleRunMinutes } from "../state/runStatus.ts";
import { useReducerStore } from "../state/storeUtils.ts";
import { useOverlayStore } from "../store/overlayStore.ts";
import type { PastRevisionConsoleInfo } from "../store/presentation.ts";
import { useVisualViewport } from "../viewport.ts";
import {
  deriveConsoleModel,
  hasStatusDrawer,
  resolveRunAction,
  resolveStatusSlotAttrs,
  resolveUnsuppressedStatus,
  type ConsoleState,
  type ConsoleStore,
} from "./consoleMachine.ts";
import {
  CopyFallbackPanel,
  DrainRail,
  FoldShelf,
  hasInlineChips,
  readPillLabel,
  StatusActionButtons,
  StatusPips,
  type ConsoleItemActions,
  ConsoleShelves,
} from "./ConsoleShelves.tsx";
import { RunDrawer } from "./RunDrawer.tsx";
import type { CalmRunSummary, StatusPillModel } from "./statusTypes.ts";

interface TopEdgeConsoleProps extends Omit<
  ConsoleItemActions,
  "onCopyFallback"
> {
  readonly consoleStore: ConsoleStore;
  readonly status: StatusPillModel | null;
  readonly idleStatus?: StatusPillModel | null;
  readonly pastRevision?: PastRevisionConsoleInfo | null;
  readonly hidden?: boolean;
  readonly onGuardPageClick?: (ms: number) => void;
  readonly onPingRun?: (runId: string) => Promise<void> | void;
}

function PrimaryLabel(props: {
  readonly status: StatusPillModel;
}): ReactElement {
  const { status } = props;
  const { label, meta } = readPillLabel(status);
  const [swap, setSwap] = useState({ label, animated: false });
  if (swap.label !== label) setSwap({ label, animated: true });
  return (
    <span className="tec-label-wrap ov-min0">
      <span
        key={label}
        className={
          swap.animated
            ? "tec-title ov-truncate ov-fg is-swapped"
            : "tec-title ov-truncate ov-fg"
        }
      >
        {label}
      </span>
      {meta && (
        <span
          className="tec-meta ov-num ov-fixed ov-nowrap ov-fg-3"
          data-just-now={status.elapsedIsJustNow ? "true" : undefined}
        >
          {meta}
        </span>
      )}
    </span>
  );
}

function ConsoleHairline(props: {
  readonly status: StatusPillModel;
  readonly activityBar: ActivityBarMode;
  readonly tucked: boolean;
  readonly width: number;
}): ReactElement {
  const { status, activityBar, tucked, width } = props;
  if (status.drainDurationMs) {
    return <DrainRail item={status} />;
  }
  const active =
    activityBar !== "off" && (status.busy || status.tone === "danger");
  const sweepKey = `${tucked ? "t" : "e"}:${Math.round(width / 80)}`;
  return (
    <div
      className={active ? "tec-rail is-active" : "tec-rail"}
      aria-hidden="true"
    >
      <div
        key={sweepKey}
        className={
          status.busy ? `tec-fill is-busy is-${activityBar}` : "tec-fill"
        }
        data-tone={status.tone}
      />
    </div>
  );
}

function PrimaryRow(props: {
  readonly status: StatusPillModel;
  readonly hasDrawer: boolean;
  readonly drawerOpen: boolean;
  readonly retractable: boolean;
  readonly onToggleDrawer: () => void;
  readonly onTuck: () => void;
  readonly actions: ConsoleItemActions;
}): ReactElement {
  const { status, hasDrawer, drawerOpen, retractable } = props;
  const showSep = hasInlineChips(status) && (hasDrawer || retractable);
  const label = (
    <>
      <StatusPips busy={status.busy} tone={status.tone} />
      <PrimaryLabel status={status} />
    </>
  );
  return (
    <div className="tec-row ov-split ov-fixed" data-tone={status.tone}>
      {hasDrawer ? (
        <button
          type="button"
          className="tec-left ov-row ov-min0 ov-gap-8 tec-left-trigger"
          aria-expanded={drawerOpen}
          onClick={props.onToggleDrawer}
        >
          {label}
        </button>
      ) : (
        <div className="tec-left ov-row ov-min0 ov-gap-8">{label}</div>
      )}
      <div className="tec-actions ov-inline ov-fixed">
        <StatusActionButtons item={status} actions={props.actions} />
        {showSep && <span className="tec-sep ov-fixed" aria-hidden="true" />}
        {hasDrawer && (
          <button
            type="button"
            className="tec-ic-btn ov-glyph ov-fg-2"
            aria-label="Toggle run list"
            title="Toggle run list · W"
            aria-expanded={drawerOpen}
            onClick={props.onToggleDrawer}
          >
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        )}
        {retractable && (
          <button
            type="button"
            className="tec-ic-btn ov-glyph ov-fg-2"
            aria-label="Retract status console"
            title="Minimize status bar · Shift+W"
            onClick={props.onTuck}
          >
            <Minus size={14} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}

function ConsoleTuckedContent(props: {
  readonly status: StatusPillModel;
  readonly narrow: boolean;
  readonly edge: "top" | "bottom";
  readonly onExpand: () => void;
}): ReactElement {
  const { label, meta } = readPillLabel(props.status);
  return (
    <button
      type="button"
      className={`tec-tuck-btn ov-center ov-nowrap ov-fg${props.narrow ? " is-minimal" : ""}`}
      aria-label={
        props.narrow
          ? `Expand status console (${label})`
          : "Expand status console"
      }
      onClick={props.onExpand}
    >
      <StatusPips busy={props.status.busy} tone={props.status.tone} />
      {props.narrow ? (
        <ChevronDown
          size={12}
          className={
            props.edge === "bottom" ? "tec-tuck-chev is-up" : "tec-tuck-chev"
          }
          aria-hidden="true"
        />
      ) : (
        <span className="tec-label-wrap ov-min0">
          <span>{label}</span>
          {meta && (
            <span className="tec-tuck-meta ov-nowrap ov-fg-3 ov-num">
              {meta}
            </span>
          )}
        </span>
      )}
    </button>
  );
}

function ConsoleExpandedBody(props: {
  readonly model: ReturnType<typeof deriveConsoleModel>;
  readonly state: ConsoleState;
  readonly consoleStore: ConsoleStore;
  readonly openThreadId: string | null;
  readonly staleRunMinutes: number;
  readonly nowMs: number;
  readonly actions: ConsoleItemActions;
  readonly onPingRun?: (runId: string) => Promise<void> | void;
  readonly captureRect: () => void;
}): ReactElement {
  const { model, state, consoleStore, actions, captureRect } = props;
  const dispatchMorph = (action: Parameters<ConsoleStore["dispatch"]>[0]) => {
    captureRect();
    consoleStore.dispatch(action);
  };
  const onOpenRun = (run: CalmRunSummary): void => {
    const action = resolveRunAction(run);
    if (!action) return;
    dispatchMorph({ type: "close_drawer" });
    actions.onStatusAction(action);
  };
  return (
    <>
      {model.primary && (
        <PrimaryRow
          status={model.primary}
          hasDrawer={model.hasDrawer}
          drawerOpen={model.showDrawer}
          retractable={model.canRetract}
          onToggleDrawer={() =>
            dispatchMorph({ type: "toggle_drawer", hasDrawer: model.hasDrawer })
          }
          onTuck={() =>
            dispatchMorph({ type: "tuck", attentionKey: model.attentionKey })
          }
          actions={actions}
        />
      )}
      <ConsoleShelves
        hasPrimary={model.primary !== null}
        shelves={model.shelves}
        pastRevision={model.pastRevision}
        replyShelf={model.replyShelf}
        onDismissReply={(key) =>
          consoleStore.dispatch({ type: "dismiss_reply", key })
        }
        actions={actions}
      />
      <FoldShelf
        value={model.primary && model.showDrawer ? model.primary : null}
        render={(s) => (
          <RunDrawer
            status={s}
            expandedRunId={state.expandedRunId}
            showEarlier={state.showEarlier}
            openThreadId={props.openThreadId}
            staleRunMinutes={props.staleRunMinutes}
            nowMs={props.nowMs}
            onToggleRun={(runId, activeRunId) =>
              dispatchMorph({ type: "toggle_run", runId, activeRunId })
            }
            onToggleEarlier={() => dispatchMorph({ type: "toggle_earlier" })}
            onOpenRun={onOpenRun}
            onPingRun={props.onPingRun}
            onCopyFallback={actions.onCopyFallback}
          />
        )}
      />
      <FoldShelf
        value={model.copyFallbackText}
        render={(text) => (
          <CopyFallbackPanel
            text={text}
            onClose={() => dispatchMorph({ type: "clear_copy_fallback" })}
          />
        )}
      />
    </>
  );
}

function useTuckSwapClass(tucked: boolean): string {
  const [swap, setSwap] = useState({ tucked, swapped: false });
  if (swap.tucked !== tucked) setSwap({ tucked, swapped: true });
  return swap.swapped ? "tec-morph-body is-swapped" : "tec-morph-body";
}

function shouldAutoTuckEmptyIdle(
  vp: { readonly narrow: boolean; readonly coarse: boolean },
  status: StatusPillModel | null,
): boolean {
  return Boolean(
    vp.narrow && vp.coarse && status?.idle && !status.runs?.length,
  );
}

export function TopEdgeConsole(
  props: TopEdgeConsoleProps,
): ReactElement | null {
  const { consoleStore, status, idleStatus, onStatusAction } = props;
  const pastRevision = props.pastRevision ?? null;
  const hidden = Boolean(props.hidden);

  const overlay = useOverlayStore();
  const clock = useLiveClock();
  const state = useReducerStore(consoleStore);
  const prefs = useOverlayPrefsLive();
  const vp = useVisualViewport();

  const statusSlot = readActiveStatusSlot(vp.width, vp.height);
  const statusVisibility = readActiveStatusVisibility(vp.width, vp.height);
  const { edge, align } = resolveStatusSlotAttrs(statusSlot);
  const consoleRef = useRef<HTMLOutputElement | null>(null);

  const resolvedStatus = useMemo(
    () => resolveUnsuppressedStatus(status, idleStatus, statusVisibility),
    [status, idleStatus, statusVisibility],
  );
  const { shownStatus, shownPast, visible } = useShownConsole({
    status: resolvedStatus,
    pastRevision,
    hidden,
    hydrated: overlay.hydrated,
    consoleRef,
  });
  const model = deriveConsoleModel({
    status: shownStatus,
    pastRevision: shownPast,
    statusVisibility,
    state,
    autoTuckEmptyIdle: shouldAutoTuckEmptyIdle(vp, shownStatus),
  });
  const { captureRect } = useConsoleLifecycle({
    store: consoleStore,
    model,
    heldHasDrawer: hasStatusDrawer(shownStatus),
    drawerOpen: state.drawerOpen,
    visible,
    statusSlot,
    consoleRef,
    onGuardPageClick: props.onGuardPageClick,
  });
  useSyncStatusClearanceVars({
    consoleRef,
    active: resolvedStatus !== null || pastRevision !== null,
    hydrated: overlay.hydrated,
    edge,
    tucked: model.tucked && shownStatus !== null,
    narrow: vp.narrow,
    coarse: vp.coarse,
  });

  const tuckedPrimary = model.tucked ? model.primary : null;
  const morphBodyClass = useTuckSwapClass(tuckedPrimary !== null);

  if (model.morphKey === "hidden") return null;

  const actions: ConsoleItemActions = {
    onStatusAction,
    onDismissWake: props.onDismissWake,
    onRetryWake: props.onRetryWake,
    onCopyFallback: (text: string): void => {
      captureRect();
      consoleStore.dispatch({
        type: "set_copy_fallback",
        key: model.attentionKey,
        text,
      });
    },
  };

  return (
    <div
      className="tec-stage"
      data-pair-ignore="1"
      data-edge={edge}
      data-align={align}
      data-drawer-open={flagAttr(model.showDrawer)}
      aria-hidden={flagAttr(!visible)}
      inert={!visible}
    >
      <output
        ref={consoleRef}
        className={model.shellClass}
        aria-live="polite"
        data-tone={model.shellTone}
        data-edge={edge}
        data-activity-bar={prefs.activityBar}
        data-busy={flagAttr(model.primary?.busy)}
        data-idle={flagAttr(model.primary?.idle)}
        data-drawer-open={flagAttr(model.showDrawer)}
      >
        {tuckedPrimary ? (
          <div key="tucked" className={morphBodyClass}>
            <ConsoleTuckedContent
              status={tuckedPrimary}
              narrow={vp.narrow}
              edge={edge}
              onExpand={() => {
                captureRect();
                consoleStore.dispatch({
                  type: "expand",
                  attentionKey: model.attentionKey,
                });
              }}
            />
          </div>
        ) : (
          <div key="expanded" className={morphBodyClass}>
            <ConsoleExpandedBody
              model={model}
              state={state}
              consoleStore={consoleStore}
              openThreadId={overlay.effectiveOpenThreadId}
              staleRunMinutes={resolveStaleRunMinutes(
                prefs.staleRunMinutes,
                clock,
              )}
              nowMs={clock.nowMs}
              actions={actions}
              onPingRun={props.onPingRun}
              captureRect={captureRect}
            />
          </div>
        )}
        {model.primary && (
          <ConsoleHairline
            status={model.primary}
            activityBar={prefs.activityBar}
            tucked={tuckedPrimary !== null}
            width={vp.width}
          />
        )}
      </output>
    </div>
  );
}
