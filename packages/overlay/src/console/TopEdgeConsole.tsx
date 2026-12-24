/**
 * Unified Top-Edge Console: pure UI component consuming `OverlayStore`,
 * `ConsoleStore`, `useOverlayPrefsLive`, and `useVisualViewport`, with all
 * external DOM/browser synchronization in `hooks/useConsoleLifecycle.ts`.
 */
import type { ReactElement } from "react";
import { useMemo, useRef } from "react";
import { ChevronDown, Minus } from "lucide-react";
import type { DeliveryReceipt } from "@ryansaxe/pair-protocol/overlay-types";
import { useOverlayPrefsLive } from "../dock/dockMachine.ts";
import {
  useConsoleLifecycle,
  useShownConsole,
  useSyncStatusClearanceVars,
} from "../hooks/useConsoleLifecycle.ts";
import {
  readActiveStatusSlot,
  readActiveStatusVisibility,
  type ActivityBarMode,
} from "../state/overlayPrefs.ts";
import { useOverlayStore } from "../store/overlayStore.ts";
import type { PastRevisionConsoleInfo } from "../store/presentation.ts";
import type { WakeRetryRequest } from "../transport.ts";
import { useVisualViewport } from "../viewport.ts";
import {
  deriveConsoleModel,
  hasInlineChips,
  resolveRunAction,
  resolveStatusSlotAttrs,
  resolveUnsuppressedStatus,
  useConsoleStore,
  type ConsoleStore,
} from "./consoleMachine.ts";
import {
  ConsoleShelves,
  CopyFallbackPanel,
  FoldShelf,
  RunDrawer,
  StatusActionButtons,
  StatusPips,
  type ConsoleItemActions,
} from "./RunDrawer.tsx";
import type {
  CalmRunSummary,
  StatusPillAction,
  StatusPillModel,
} from "./statusModel.ts";

export interface TopEdgeConsoleProps {
  readonly consoleStore: ConsoleStore;
  readonly status: StatusPillModel | null;
  readonly idleStatus?: StatusPillModel | null;
  readonly pastRevision?: PastRevisionConsoleInfo | null;
  readonly hidden?: boolean;
  readonly onStatusAction: (action: StatusPillAction) => void;
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
  readonly onPingRun?: (runId: string) => Promise<void> | void;
}

function PrimaryLabel(props: {
  readonly status: StatusPillModel;
}): ReactElement {
  const { status } = props;
  const title = status.calmLabel ?? status.shortText ?? status.text;
  const meta = status.calmLabel ? status.elapsedText : undefined;
  return (
    <span className="tec-label-wrap">
      <span className="tec-title">{title}</span>
      {meta && (
        <span
          className="tec-meta"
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
}): ReactElement {
  const { status, activityBar } = props;
  const draining = Boolean(status.drainDurationMs);
  const active =
    draining ||
    (activityBar !== "off" && (status.busy || status.tone === "danger"));
  const railClass = draining
    ? "tec-rail is-draining is-active"
    : "tec-rail" + (active ? " is-active" : "");
  let fillClass = "tec-fill";
  if (draining) fillClass = "tec-fill is-draining";
  else if (status.busy) fillClass = `tec-fill is-busy is-${activityBar}`;
  return (
    <div className={railClass} aria-hidden="true">
      <div
        key={
          draining
            ? `${status.tone}:${status.text}:${status.drainDurationMs}`
            : undefined
        }
        className={fillClass}
        data-tone={status.tone}
        style={
          draining
            ? { animationDuration: `${status.drainDurationMs}ms` }
            : undefined
        }
      />
    </div>
  );
}

function primaryRowKey(status: StatusPillModel): string {
  return [
    status.tone,
    status.busy ? "1" : "0",
    status.calmLabel ?? status.shortText ?? status.text,
    status.action?.kind ?? "",
    status.dismissKey ?? "",
  ].join("|");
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
  return (
    <div
      key={primaryRowKey(status)}
      className="tec-row"
      data-tone={status.tone}
    >
      {hasDrawer ? (
        <button
          type="button"
          className="tec-left tec-left-trigger"
          aria-expanded={drawerOpen}
          onClick={props.onToggleDrawer}
        >
          <StatusPips busy={status.busy} tone={status.tone} />
          <PrimaryLabel status={status} />
        </button>
      ) : (
        <div className="tec-left">
          <StatusPips busy={status.busy} tone={status.tone} />
          <PrimaryLabel status={status} />
        </div>
      )}
      <div className="tec-actions">
        <StatusActionButtons item={status} actions={props.actions} />
        {showSep && <span className="tec-sep" aria-hidden="true" />}
        {hasDrawer && (
          <button
            type="button"
            className="tec-ic-btn"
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
            className="tec-ic-btn"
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
  const label =
    props.status.calmLabel ?? props.status.shortText ?? props.status.text;
  const meta = props.status.calmLabel ? props.status.elapsedText : undefined;
  return (
    <button
      type="button"
      className={props.narrow ? "tec-tuck-btn is-minimal" : "tec-tuck-btn"}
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
        <span className="tec-label-wrap">
          <span>{label}</span>
          {meta && <span className="tec-tuck-meta">{meta}</span>}
        </span>
      )}
    </button>
  );
}

function ConsoleExpandedBody(props: {
  readonly model: ReturnType<typeof deriveConsoleModel>;
  readonly state: ReturnType<typeof useConsoleStore>;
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

const flag = (v: boolean | undefined): "true" | undefined =>
  v ? "true" : undefined;

export function TopEdgeConsole(
  props: TopEdgeConsoleProps,
): ReactElement | null {
  const { consoleStore, status, idleStatus, onStatusAction } = props;
  const pastRevision = props.pastRevision ?? null;
  const hidden = Boolean(props.hidden);

  const overlay = useOverlayStore();
  const state = useConsoleStore(consoleStore);
  const prefs = useOverlayPrefsLive();
  const vp = useVisualViewport();

  const statusSlot = readActiveStatusSlot(vp.width, vp.height);
  const statusVisibility = readActiveStatusVisibility(vp.width, vp.height);
  const { edge, align } = resolveStatusSlotAttrs(statusSlot);
  const consoleRef = useRef<HTMLOutputElement | null>(null);

  const effectiveStatus = useMemo(
    () =>
      resolveUnsuppressedStatus(status, idleStatus, {
        hidden,
        statusVisibility,
      }),
    [status, idleStatus, hidden, statusVisibility],
  );
  const { shownStatus, shownPast, visible } = useShownConsole({
    status: effectiveStatus,
    pastRevision,
    hidden,
    consoleRef,
  });
  const model = deriveConsoleModel({
    status: shownStatus,
    pastRevision: shownPast,
    statusVisibility,
    state,
  });
  const { captureRect } = useConsoleLifecycle({
    store: consoleStore,
    model,
    drawerOpen: state.drawerOpen,
    visible,
    statusSlot,
    consoleRef,
  });
  useSyncStatusClearanceVars({
    consoleRef,
    active: effectiveStatus !== null || pastRevision !== null,
    edge,
    tucked: model.tucked && shownStatus !== null,
    narrow: vp.narrow,
    coarse: vp.coarse,
  });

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
  const tuckedPrimary = model.tucked ? model.primary : null;

  return (
    <div
      className="tec-stage"
      data-pair-ignore="1"
      data-edge={edge}
      data-align={align}
      aria-hidden={flag(!visible)}
      inert={!visible}
    >
      <output
        ref={consoleRef}
        className={model.shellClass}
        aria-live="polite"
        data-tone={model.shellTone}
        data-edge={edge}
        data-activity-bar={prefs.activityBar}
        data-busy={flag(model.primary?.busy)}
        data-idle={flag(model.primary?.idle)}
      >
        {tuckedPrimary ? (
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
        ) : (
          <ConsoleExpandedBody
            model={model}
            state={state}
            consoleStore={consoleStore}
            openThreadId={overlay.effectiveOpenThreadId}
            staleRunMinutes={prefs.staleRunMinutes}
            nowMs={overlay.calmNowMs}
            actions={actions}
            onPingRun={props.onPingRun}
            captureRect={captureRect}
          />
        )}
        {model.primary && (
          <ConsoleHairline
            status={model.primary}
            activityBar={prefs.activityBar}
          />
        )}
      </output>
    </div>
  );
}
