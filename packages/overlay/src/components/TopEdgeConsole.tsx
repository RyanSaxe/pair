/**
 * Unified Top-Edge Console: floating .ink sibling of the Pair dock driven by
 * the flat `deriveConsoleModel` view model.
 */
import type { ReactElement } from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChevronDown, Minus } from "lucide-react";
import type { DeliveryReceipt } from "@ryansaxe/pair-protocol/overlay-types";
import { useBoxMorph } from "../hooks/useBoxMorph.ts";
import { usePresencePhase } from "../hooks/usePresencePhase.ts";
import type { PastRevisionConsoleInfo } from "../overlayPresentation.ts";
import {
  deriveConsoleModel,
  hasInlineChips,
  resolveRunAction,
  resolveStatusSlotAttrs,
  resolveUnsuppressedStatus,
  type CalmRunSummary,
  type ConsoleViewModel,
} from "../state/consoleModel.ts";
import type { StatusSlot } from "../state/dockModel.ts";
import {
  readActiveStatusSlot,
  readActiveStatusVisibility,
  readOverlayPrefs,
  subscribeOverlayPrefs,
  type ActivityBarMode,
  type StatusVisibility,
} from "../state/overlayPrefs.ts";
import type { StatusPillAction, StatusPillModel } from "../state/status.ts";
import type { WakeRetryRequest } from "../transport.ts";
import { useVisualViewportSelect } from "../viewport.ts";
import {
  ConsoleShelves,
  CopyFallbackPanel,
  FoldShelf,
  OfflineDrawerBody,
  RunRow,
  StatusActionButtons,
  StatusPips,
} from "./TopEdgeConsoleParts.tsx";

export interface TopEdgeConsoleProps {
  readonly status: StatusPillModel | null;
  readonly idleStatus?: StatusPillModel | null;
  readonly pastRevision?: PastRevisionConsoleInfo | null;
  readonly hidden?: boolean;
  readonly openThreadId?: string | null;
  readonly onStatusAction: (action: StatusPillAction) => void;
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
  readonly onPingRun?: (runId: string) => Promise<void> | void;
}

function RunDrawer(props: {
  readonly status: StatusPillModel;
  readonly openThreadId?: string | null;
  readonly staleRunMinutes: number;
  readonly onBeforeLayoutChange: () => void;
  readonly onOpenRun: (run: CalmRunSummary) => void;
  readonly onPingRun?: (runId: string) => Promise<void> | void;
  readonly onCopyFallback: (text: string) => void;
}): ReactElement {
  const runs = props.status.runs ?? [];
  const active = runs.filter((r) => r.state !== "done");
  const done = runs.filter((r) => r.state === "done");
  const primary = active.length > 0 ? active : done;
  const earlier = active.length > 0 ? done : [];
  const [expandedId, setExpandedId] = useState<string | null>(
    () => primary[0]?.runId ?? null,
  );
  const [showEarlier, setShowEarlier] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const hasRunning = active.some((r) => r.state === "running");

  useEffect(() => {
    if (!hasRunning) return undefined;
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return (): void => window.clearInterval(id);
  }, [hasRunning]);

  const toggle = (id: string): void => {
    props.onBeforeLayoutChange();
    setExpandedId((prev) => (prev === id ? null : id));
  };
  const renderRow = (run: CalmRunSummary, solo: boolean): ReactElement => (
    <RunRow
      key={run.runId}
      run={run}
      expanded={solo || expandedId === run.runId}
      canToggle={!solo}
      openThreadId={props.openThreadId}
      staleRunMinutes={props.staleRunMinutes}
      nowMs={nowMs}
      onToggle={() => (solo ? undefined : toggle(run.runId))}
      onOpenRun={props.onOpenRun}
      onPingRun={props.onPingRun}
    />
  );

  return (
    <section className="tec-drawer" aria-label="Agent activity">
      {props.status.drawerOfflineHandoff ? (
        <OfflineDrawerBody
          copyText={props.status.copyText}
          onCopyFallback={props.onCopyFallback}
        />
      ) : (
        primary.map((run) => renderRow(run, primary.length === 1))
      )}
      {earlier.length > 0 && (
        <div className="tec-earlier">
          <button
            type="button"
            className="tec-earlier-btn"
            aria-expanded={showEarlier}
            onClick={() => {
              props.onBeforeLayoutChange();
              setShowEarlier((prev) => !prev);
            }}
          >
            <span>Earlier · {earlier.length}</span>
            <ChevronDown size={13} aria-hidden="true" />
          </button>
          <FoldShelf
            value={showEarlier ? earlier : null}
            render={(rows) => <>{rows.map((run) => renderRow(run, false))}</>}
          />
        </div>
      )}
    </section>
  );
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
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: TopEdgeConsoleProps["onRetryWake"];
  readonly onCopyFallback: (text: string) => void;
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
        <StatusActionButtons
          item={status}
          onStatusAction={props.onStatusAction}
          onDismissWake={props.onDismissWake}
          onRetryWake={props.onRetryWake}
          onCopyFallback={props.onCopyFallback}
        />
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

function useConsoleDismiss(
  active: boolean,
  consoleRef: { current: HTMLOutputElement | null },
  onDismiss: () => void,
): void {
  useEffect(() => {
    if (!active) return undefined;
    const onPointerDown = (ev: PointerEvent): void => {
      const node = consoleRef.current;
      if (node && !ev.composedPath().includes(node)) onDismiss();
    };
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      onDismiss();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return (): void => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [active, consoleRef, onDismiss]);
}

const selectViewportSizeKey = (snap: {
  readonly width: number;
  readonly height: number;
}): string => `${Math.round(snap.width)}x${Math.round(snap.height)}`;

const selectViewportClassKey = (snap: {
  readonly narrow: boolean;
  readonly coarse: boolean;
}): string => `${snap.narrow ? 1 : 0}:${snap.coarse ? 1 : 0}`;

function useConsolePreferences(): {
  readonly statusSlot: StatusSlot;
  readonly statusVisibility: StatusVisibility;
  readonly activityBar: ActivityBarMode;
  readonly staleRunMinutes: number;
} {
  const vpKey = useVisualViewportSelect(selectViewportSizeKey);
  const [, setTick] = useState(0);
  useEffect(() => subscribeOverlayPrefs(() => setTick((n) => n + 1)), []);
  const [vw, vh] = vpKey.split("x").map((v) => Number(v) || undefined);
  const prefs = readOverlayPrefs();
  return {
    statusSlot: readActiveStatusSlot(vw, vh),
    statusVisibility: readActiveStatusVisibility(vw, vh),
    activityBar: prefs.activityBar,
    staleRunMinutes: prefs.staleRunMinutes,
  };
}

function readShortcutAction(event: Event): string | null {
  const detail: unknown = event instanceof CustomEvent ? event.detail : null;
  const action =
    typeof detail === "object" && detail !== null
      ? Reflect.get(detail, "action")
      : null;
  return typeof action === "string" ? action : null;
}

function useConsoleShortcuts(opts: {
  readonly visible: boolean;
  readonly model: ConsoleViewModel;
  readonly onToggleDrawer: () => void;
  readonly onUntuckAndOpen: () => void;
  readonly onTuck: () => void;
  readonly onExpand: () => void;
}): void {
  const optsRef = useRef(opts);
  useEffect(() => {
    optsRef.current = opts;
  });
  useEffect(() => {
    const onShortcut = (event: Event): void => {
      const cur = optsRef.current;
      if (!cur.visible) return;
      const action = readShortcutAction(event);
      if (action === "toggle_tuck") {
        if (cur.model.tucked) cur.onExpand();
        else if (cur.model.canRetract) cur.onTuck();
      } else if (action === "toggle_drawer") {
        if (cur.model.tucked) cur.onUntuckAndOpen();
        else if (cur.model.hasDrawer) cur.onToggleDrawer();
      }
    };
    window.addEventListener("pair-overlay:console-shortcut", onShortcut);
    return (): void => {
      window.removeEventListener("pair-overlay:console-shortcut", onShortcut);
    };
  }, []);
}

interface ShownConsoleSnapshot {
  readonly status: StatusPillModel | null;
  readonly past: PastRevisionConsoleInfo | null;
}

const EMPTY_SHOWN: ShownConsoleSnapshot = { status: null, past: null };

function useShownConsole(opts: {
  readonly status: StatusPillModel | null;
  readonly pastRevision: PastRevisionConsoleInfo | null;
  readonly hidden: boolean;
  readonly consoleRef: { current: HTMLOutputElement | null };
}) {
  const { status, pastRevision, hidden, consoleRef } = opts;
  const visible = (status !== null || pastRevision !== null) && !hidden;
  const [shown, setShown] = useState(() =>
    visible ? { status, past: pastRevision } : EMPTY_SHOWN,
  );
  if (visible && (shown.status !== status || shown.past !== pastRevision)) {
    setShown({ status, past: pastRevision });
  }
  const active = visible ? { status, past: pastRevision } : shown;
  const handleExited = useCallback(() => setShown(EMPTY_SHOWN), []);
  usePresencePhase({
    targets: [consoleRef],
    present: active.status !== null || active.past !== null,
    closing: !visible,
    onExited: handleExited,
  });
  return { shownStatus: active.status, shownPast: active.past, visible };
}

function resolveSteadyStatusHeight(opts: {
  readonly el: HTMLElement | null;
  readonly tucked: boolean;
  readonly narrow: boolean;
  readonly coarse: boolean;
}): number {
  const { el, tucked, narrow, coarse } = opts;
  const target = el?.querySelector(tucked ? ".tec-tuck-btn" : ".tec-row");
  if (target instanceof HTMLElement) {
    const measured = Math.round(target.getBoundingClientRect().height);
    if (measured > 0) return measured;
  }
  if (tucked) {
    if (narrow) return 22;
    return coarse ? 28 : 26;
  }
  return narrow || coarse ? 44 : 38;
}

function useSyncStatusClearanceVars(opts: {
  readonly consoleRef: { current: HTMLElement | null };
  readonly active: boolean;
  readonly edge: "top" | "bottom";
  readonly tucked: boolean;
  readonly narrow: boolean;
  readonly coarse: boolean;
}): void {
  const { consoleRef, active, edge, tucked, narrow, coarse } = opts;
  useLayoutEffect(() => {
    const root = document.documentElement;
    const h = active
      ? resolveSteadyStatusHeight({
          el: consoleRef.current,
          tucked,
          narrow,
          coarse,
        })
      : 0;
    root.style.setProperty(
      "--pair-status-top",
      edge === "top" ? `${h}px` : "0px",
    );
    root.style.setProperty(
      "--pair-status-bottom",
      edge === "bottom" ? `${h}px` : "0px",
    );
  }, [consoleRef, active, edge, tucked, narrow, coarse]);
  useEffect(
    () => (): void => {
      document.documentElement.style.removeProperty("--pair-status-top");
      document.documentElement.style.removeProperty("--pair-status-bottom");
    },
    [],
  );
}

function useConsoleController(opts: {
  readonly status: StatusPillModel | null;
  readonly pastRevision: PastRevisionConsoleInfo | null;
  readonly statusVisibility: StatusVisibility;
  readonly statusSlot: StatusSlot;
  readonly visible: boolean;
  readonly consoleRef: { current: HTMLOutputElement | null };
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [tuckedForKey, setTuckedForKey] = useState<string | null>(null);
  const [expandedForKey, setExpandedForKey] = useState<string | null>(null);
  const [drawerMorphTick, setDrawerMorphTick] = useState(0);
  const [dismissedReplies, setDismissedReplies] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [copyFallback, setCopyFallback] = useState<{
    key: string;
    text: string;
  } | null>(null);

  const model = deriveConsoleModel({
    status: opts.status,
    pastRevision: opts.pastRevision,
    dismissedReplies,
    statusVisibility: opts.statusVisibility,
    drawerOpen,
    tuckedForKey,
    expandedForKey,
    copyFallback,
    drawerMorphTick,
  });
  if (drawerOpen && !model.hasDrawer) setDrawerOpen(false);

  const { captureRect } = useBoxMorph(opts.consoleRef, {
    morphKey: model.morphKey,
    resetKey: opts.statusSlot,
    observeResize: true,
    disabled: model.morphKey === "hidden",
    requireOpenPhase: true,
  });
  const onBeforeLayoutChange = useCallback((): void => {
    captureRect();
    setDrawerMorphTick((n) => n + 1);
  }, [captureRect]);
  const collapse = useCallback((): void => {
    captureRect();
    setDrawerOpen(false);
    setCopyFallback(null);
  }, [captureRect]);
  const onExpand = useCallback((): void => {
    captureRect();
    setTuckedForKey(null);
    setExpandedForKey(model.attentionKey);
  }, [captureRect, model.attentionKey]);
  const onToggleDrawer = useCallback((): void => {
    captureRect();
    setDrawerOpen((prev) => !prev);
  }, [captureRect]);
  const onTuck = useCallback((): void => {
    collapse();
    setTuckedForKey(model.attentionKey);
    setExpandedForKey(null);
  }, [collapse, model.attentionKey]);
  const onUntuckAndOpen = useCallback((): void => {
    onExpand();
    if (model.hasDrawer) setDrawerOpen(true);
  }, [onExpand, model.hasDrawer]);
  const onOpenRun = useCallback(
    (run: CalmRunSummary): void => {
      const action = resolveRunAction(run);
      if (!action) return;
      captureRect();
      setDrawerOpen(false);
      opts.onStatusAction(action);
    },
    [captureRect, opts],
  );
  const onCopyFallback = useCallback(
    (text: string | null): void => {
      captureRect();
      setCopyFallback(text ? { key: model.attentionKey, text } : null);
    },
    [captureRect, model.attentionKey],
  );
  const onDismissReply = useCallback((key: string): void => {
    setDismissedReplies((prev) =>
      prev.has(key) ? prev : new Set([...prev, key]),
    );
  }, []);

  useConsoleShortcuts({
    visible: opts.visible,
    model,
    onToggleDrawer,
    onUntuckAndOpen,
    onTuck,
    onExpand,
  });
  useConsoleDismiss(
    opts.visible &&
      !model.tucked &&
      Boolean(model.showDrawer || model.copyFallbackText),
    opts.consoleRef,
    collapse,
  );
  return {
    model,
    onDismissReply,
    onExpand,
    onToggleDrawer,
    onTuck,
    onBeforeLayoutChange,
    onOpenRun,
    onCopyFallback,
  };
}

function ConsoleExpandedBody(props: {
  readonly model: ConsoleViewModel;
  readonly openThreadId?: string | null;
  readonly staleRunMinutes: number;
  readonly ctrl: ReturnType<typeof useConsoleController>;
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: TopEdgeConsoleProps["onRetryWake"];
  readonly onPingRun?: (runId: string) => Promise<void> | void;
}): ReactElement {
  const { model, ctrl } = props;
  const onCopyText = (text: string): void => ctrl.onCopyFallback(text);
  return (
    <>
      {model.primary && (
        <PrimaryRow
          status={model.primary}
          hasDrawer={model.hasDrawer}
          drawerOpen={model.showDrawer}
          retractable={model.canRetract}
          onToggleDrawer={ctrl.onToggleDrawer}
          onTuck={ctrl.onTuck}
          onStatusAction={props.onStatusAction}
          onDismissWake={props.onDismissWake}
          onRetryWake={props.onRetryWake}
          onCopyFallback={onCopyText}
        />
      )}
      <ConsoleShelves
        hasPrimary={model.primary !== null}
        shelves={model.shelves}
        pastRevision={model.pastRevision}
        replyShelf={model.replyShelf}
        onDismissReply={ctrl.onDismissReply}
        onStatusAction={props.onStatusAction}
        onDismissWake={props.onDismissWake}
        onRetryWake={props.onRetryWake}
        onCopyFallback={onCopyText}
      />
      <FoldShelf
        value={model.primary && model.showDrawer ? model.primary : null}
        render={(status) => (
          <RunDrawer
            status={status}
            openThreadId={props.openThreadId}
            staleRunMinutes={props.staleRunMinutes}
            onBeforeLayoutChange={ctrl.onBeforeLayoutChange}
            onOpenRun={ctrl.onOpenRun}
            onPingRun={props.onPingRun}
            onCopyFallback={onCopyText}
          />
        )}
      />
      <FoldShelf
        value={model.copyFallbackText}
        render={(text) => (
          <CopyFallbackPanel
            text={text}
            onClose={() => ctrl.onCopyFallback(null)}
          />
        )}
      />
    </>
  );
}

function ConsoleStage(props: {
  readonly model: ConsoleViewModel;
  readonly visible: boolean;
  readonly narrow: boolean;
  readonly edge: "top" | "bottom";
  readonly align: "left" | "center" | "right";
  readonly activityBar: ActivityBarMode;
  readonly staleRunMinutes: number;
  readonly openThreadId?: string | null;
  readonly consoleRef: { current: HTMLOutputElement | null };
  readonly ctrl: ReturnType<typeof useConsoleController>;
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: TopEdgeConsoleProps["onRetryWake"];
  readonly onPingRun?: (runId: string) => Promise<void> | void;
}): ReactElement {
  const { model, visible, edge, align, activityBar, ctrl } = props;
  return (
    <div
      className="tec-stage"
      data-pair-ignore="1"
      data-edge={edge}
      data-align={align}
      aria-hidden={visible ? undefined : "true"}
      inert={!visible || undefined}
    >
      <output
        ref={props.consoleRef}
        className={model.shellClass}
        aria-live="polite"
        data-tone={model.shellTone}
        data-edge={edge}
        data-activity-bar={activityBar}
        data-busy={model.primary?.busy ? "true" : undefined}
        data-idle={model.primary?.idle ? "true" : undefined}
      >
        {model.tucked && model.primary ? (
          <ConsoleTuckedContent
            status={model.primary}
            narrow={props.narrow}
            edge={edge}
            onExpand={ctrl.onExpand}
          />
        ) : (
          <ConsoleExpandedBody
            model={model}
            openThreadId={props.openThreadId}
            staleRunMinutes={props.staleRunMinutes}
            ctrl={ctrl}
            onStatusAction={props.onStatusAction}
            onDismissWake={props.onDismissWake}
            onRetryWake={props.onRetryWake}
            onPingRun={props.onPingRun}
          />
        )}
        {model.primary && (
          <ConsoleHairline status={model.primary} activityBar={activityBar} />
        )}
      </output>
    </div>
  );
}

export function TopEdgeConsole(
  props: TopEdgeConsoleProps,
): ReactElement | null {
  const { status, idleStatus, hidden, openThreadId, onStatusAction } = props;
  const pastRevision = props.pastRevision ?? null;
  const { statusSlot, statusVisibility, activityBar, staleRunMinutes } =
    useConsolePreferences();
  const [narrowFlag, coarseFlag] = useVisualViewportSelect(
    selectViewportClassKey,
  ).split(":");
  const narrow = narrowFlag === "1";
  const consoleRef = useRef<HTMLOutputElement | null>(null);
  const effectiveStatus = useMemo(
    () =>
      resolveUnsuppressedStatus(status, idleStatus, {
        hidden: Boolean(hidden),
        statusVisibility,
      }),
    [status, idleStatus, hidden, statusVisibility],
  );
  const { shownStatus, shownPast, visible } = useShownConsole({
    status: effectiveStatus,
    pastRevision,
    hidden: Boolean(hidden),
    consoleRef,
  });
  const ctrl = useConsoleController({
    status: shownStatus,
    pastRevision: shownPast,
    statusVisibility,
    statusSlot,
    visible,
    consoleRef,
    onStatusAction,
  });
  const { edge, align } = resolveStatusSlotAttrs(statusSlot);
  useSyncStatusClearanceVars({
    consoleRef,
    active: Boolean(effectiveStatus || pastRevision),
    edge,
    tucked: Boolean(ctrl.model.tucked && shownStatus),
    narrow,
    coarse: coarseFlag === "1",
  });
  if (!ctrl.model.primary && !ctrl.model.pastRevision) return null;
  return (
    <ConsoleStage
      model={ctrl.model}
      visible={visible}
      narrow={narrow}
      edge={edge}
      align={align}
      activityBar={activityBar}
      staleRunMinutes={staleRunMinutes}
      openThreadId={openThreadId}
      consoleRef={consoleRef}
      ctrl={ctrl}
      onStatusAction={onStatusAction}
      onDismissWake={props.onDismissWake}
      onRetryWake={props.onRetryWake}
      onPingRun={props.onPingRun}
    />
  );
}
