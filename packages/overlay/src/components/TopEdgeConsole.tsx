/**
 * Unified Top-Edge Console: floating .ink sibling of the Pair dock.
 * Renders live agent runs (with unified single-click run rows and aligned step
 * timelines), attached hairline shelves (thread reply jump, past round/revision
 * read-only notice, stacked alerts), offline copy fallback, delete undo drain,
 * and floating micro-pill minimization with zero host layout shift.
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
import type { CalmRunSummary } from "../state/calmStatus.ts";
import type { StatusPillAction, StatusPillModel } from "../state/status.ts";
import {
  readActiveStatusSlot,
  readActiveStatusVisibility,
  readOverlayPrefs,
  subscribeOverlayPrefs,
  type ActivityBarMode,
  type StatusVisibility,
} from "../state/overlayPrefs.ts";
import type { StatusSlot } from "../state/dockModel.ts";
import type { WakeRetryRequest } from "../transport.ts";
import { useBoxMorph } from "../hooks/useBoxMorph.ts";
import { usePresencePhase } from "../hooks/usePresencePhase.ts";
import { useVisualViewportSelect } from "../viewport.ts";
import type { PastRevisionConsoleInfo } from "../overlayPresentation.ts";
import {
  buildReplyShelfData,
  canRetractStatus,
  ConsoleShelves,
  CopyFallbackPanel,
  hasInlineChips,
  hasShelves,
  hasStatusDrawer,
  OfflineDrawerBody,
  resolveRunAction,
  resolveUnsuppressedStatus,
  RunRow,
  StatusActionButtons,
  statusAttentionKey,
  StatusPips,
  type ReplyShelfData,
} from "./TopEdgeConsoleParts.tsx";

interface ConsoleActionCallbacks {
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: TopEdgeConsoleProps["onRetryWake"];
  readonly onCopyFallback: (text: string) => void;
}

interface ConsoleExpandedCallbacks extends Omit<
  ConsoleActionCallbacks,
  "onCopyFallback"
> {
  readonly onDismissReply: (key: string) => void;
  readonly onToggleDrawer: () => void;
  readonly onTuck: () => void;
  readonly onBeforeLayoutChange: () => void;
  readonly onOpenRun: (run: CalmRunSummary) => void;
  readonly onPingRun?: (runId: string) => Promise<void> | void;
  readonly onCopyFallback: (text: string | null) => void;
}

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
          {showEarlier && earlier.map((run) => renderRow(run, false))}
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

function renderConsoleHairline(
  status: StatusPillModel,
  activityBar: ActivityBarMode,
): ReactElement {
  const draining = Boolean(status.drainDurationMs);
  const active =
    draining ||
    (activityBar !== "off" && (status.busy || status.tone === "danger"));
  let railClass = "tec-rail";
  if (draining) railClass = "tec-rail is-draining is-active";
  else if (active) railClass = "tec-rail is-active";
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

function primaryRowTransitionKey(status: StatusPillModel): string {
  return [
    status.tone,
    status.busy ? "1" : "0",
    status.calmLabel ?? status.shortText ?? status.text,
    status.action?.kind ?? "",
    status.dismissKey ?? "",
  ].join("|");
}

function PrimaryRow(
  props: ConsoleActionCallbacks & {
    readonly status: StatusPillModel;
    readonly hasDrawer: boolean;
    readonly drawerOpen: boolean;
    readonly retractable: boolean;
    readonly onToggleDrawer: () => void;
    readonly onTuck: () => void;
  },
): ReactElement {
  const { status, hasDrawer, drawerOpen, retractable } = props;
  const showWindowControls = hasDrawer || retractable;
  const showChipSep = hasInlineChips(status) && showWindowControls;
  return (
    <div
      key={primaryRowTransitionKey(status)}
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
          <StatusPips status={status} />
          <PrimaryLabel status={status} />
        </button>
      ) : (
        <div className="tec-left">
          <StatusPips status={status} />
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
        {showChipSep && <span className="tec-sep" aria-hidden="true" />}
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
      <StatusPips status={props.status} />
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
      if (!node) return;
      if (!ev.composedPath().includes(node)) {
        onDismiss();
      }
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

function buildMorphKey(opts: {
  readonly status: StatusPillModel | null;
  readonly pastRevision: PastRevisionConsoleInfo | null;
  readonly replyShelfKey: string;
  readonly ui: ConsoleDerivedState;
  readonly visible: boolean;
  readonly drawerMorphTick: number;
}): string {
  if (!opts.visible || (!opts.status && !opts.pastRevision)) return "hidden";
  const s = opts.status;
  return JSON.stringify([
    opts.ui.tucked,
    opts.ui.drawerOpen,
    Boolean(opts.ui.copyFallbackText),
    s && [
      s.tone,
      Boolean(s.busy),
      s.calmLabel,
      s.text,
      s.elapsedText,
      s.action?.kind,
      s.dismissKey,
      hasStatusDrawer(s),
      canRetractStatus(s),
      s.runs?.map(
        (r) => `${r.runId}:${r.state}:${r.recentSteps.length}:${r.currentStep}`,
      ),
      s.extraStates?.map(
        (x) =>
          `${x.dismissKey ?? ""}:${x.tone}:${x.text}:${x.action?.kind ?? ""}`,
      ),
    ],
    opts.pastRevision?.currentRevision,
    opts.pastRevision?.latestRevision,
    opts.replyShelfKey,
    opts.drawerMorphTick,
  ]);
}

interface ConsoleBodyProps extends ConsoleExpandedCallbacks {
  readonly status: StatusPillModel | null;
  readonly pastRevision: PastRevisionConsoleInfo | null;
  readonly replyShelf: ReplyShelfData | null;
  readonly drawerOpen: boolean;
  readonly staleRunMinutes: number;
  readonly copyFallbackText: string | null;
  readonly openThreadId?: string | null;
}

function ConsoleExpandedBody(
  props: ConsoleBodyProps & { readonly hasDrawer: boolean },
): ReactElement {
  const { status, hasDrawer, drawerOpen, copyFallbackText } = props;
  const onCopyText = (text: string): void => props.onCopyFallback(text);
  return (
    <>
      {status && (
        <PrimaryRow
          status={status}
          hasDrawer={hasDrawer}
          drawerOpen={drawerOpen}
          retractable={canRetractStatus(status)}
          onToggleDrawer={props.onToggleDrawer}
          onTuck={props.onTuck}
          onStatusAction={props.onStatusAction}
          onDismissWake={props.onDismissWake}
          onRetryWake={props.onRetryWake}
          onCopyFallback={onCopyText}
        />
      )}
      <ConsoleShelves
        status={status}
        pastRevision={props.pastRevision}
        replyShelf={props.replyShelf}
        onDismissReply={props.onDismissReply}
        onStatusAction={props.onStatusAction}
        onDismissWake={props.onDismissWake}
        onRetryWake={props.onRetryWake}
        onCopyFallback={onCopyText}
      />
      {status && drawerOpen && (
        <RunDrawer
          status={status}
          openThreadId={props.openThreadId}
          staleRunMinutes={props.staleRunMinutes}
          onBeforeLayoutChange={props.onBeforeLayoutChange}
          onOpenRun={props.onOpenRun}
          onPingRun={props.onPingRun}
          onCopyFallback={onCopyText}
        />
      )}
      {copyFallbackText && (
        <CopyFallbackPanel
          text={copyFallbackText}
          onClose={() => props.onCopyFallback(null)}
        />
      )}
    </>
  );
}

function resolveStatusSlotAttrs(slot: StatusSlot): {
  readonly edge: "top" | "bottom";
  readonly align: "left" | "center" | "right";
} {
  const edge = slot.startsWith("b") ? "bottom" : "top";
  if (slot.endsWith("l")) return { edge, align: "left" };
  if (slot.endsWith("r")) return { edge, align: "right" };
  return { edge, align: "center" };
}

function resolveShellTone(
  status: StatusPillModel | null,
  pastRevision: ConsoleBodyProps["pastRevision"],
): StatusPillModel["tone"] {
  return status?.tone ?? (pastRevision ? "warn" : "neutral");
}

function deriveShellViewFlags(
  props: Pick<
    ConsoleBodyProps,
    "status" | "pastRevision" | "replyShelf" | "drawerOpen" | "copyFallbackText"
  > & { readonly tucked: boolean },
) {
  const {
    status,
    pastRevision,
    replyShelf,
    tucked,
    drawerOpen,
    copyFallbackText,
  } = props;
  const hasDrawer = status !== null && hasStatusDrawer(status);
  const showDrawer = drawerOpen && hasDrawer;
  const shelfActive = hasShelves(status, pastRevision, replyShelf);
  const effectiveTucked = tucked && status !== null && !shelfActive;
  const isCard =
    !effectiveTucked &&
    (showDrawer || Boolean(copyFallbackText) || shelfActive);
  const shellClass = effectiveTucked
    ? "tec is-tucked"
    : "tec" + (isCard ? " is-card" : "");
  return {
    hasDrawer,
    showDrawer,
    effectiveTucked,
    shellClass,
    shellTone: resolveShellTone(status, pastRevision),
  };
}

function ConsoleShell(
  props: ConsoleBodyProps & {
    readonly tucked: boolean;
    readonly visible: boolean;
    readonly statusSlot: StatusSlot;
    readonly activityBar: ActivityBarMode;
    readonly consoleRef: { current: HTMLOutputElement | null };
    readonly onExpand: () => void;
  },
): ReactElement {
  const { status } = props;
  const narrow = useVisualViewportSelect((snap) => snap.narrow);
  const view = deriveShellViewFlags(props);
  const { edge, align } = resolveStatusSlotAttrs(props.statusSlot);
  return (
    <div
      className="tec-stage"
      data-pair-ignore="1"
      data-edge={edge}
      data-align={align}
      aria-hidden={props.visible ? undefined : "true"}
      inert={!props.visible || undefined}
    >
      <output
        ref={props.consoleRef}
        className={view.shellClass}
        aria-live="polite"
        data-tone={view.shellTone}
        data-edge={edge}
        data-activity-bar={props.activityBar}
        data-busy={status?.busy ? "true" : undefined}
        data-idle={status?.idle ? "true" : undefined}
      >
        {view.effectiveTucked && status ? (
          <ConsoleTuckedContent
            status={status}
            narrow={narrow}
            edge={edge}
            onExpand={props.onExpand}
          />
        ) : (
          <ConsoleExpandedBody
            {...props}
            hasDrawer={view.hasDrawer}
            drawerOpen={view.showDrawer}
          />
        )}
        {status && renderConsoleHairline(status, props.activityBar)}
      </output>
    </div>
  );
}

interface ConsoleDerivedState {
  readonly attentionKey: string;
  readonly drawerOpen: boolean;
  readonly tucked: boolean;
  readonly copyFallbackText: string | null;
}

function deriveConsoleUiState(
  status: StatusPillModel | null,
  keys: {
    drawerOpen: boolean;
    tuckedForKey: string | null;
    expandedForKey: string | null;
    statusVisibility: StatusVisibility;
    copyFallback: { key: string; text: string } | null;
  },
): ConsoleDerivedState {
  const attentionKey = statusAttentionKey(status);
  if (!status) {
    return {
      attentionKey,
      drawerOpen: false,
      tucked: false,
      copyFallbackText: null,
    };
  }
  const retractable = canRetractStatus(status);
  const tucked =
    retractable &&
    (keys.statusVisibility === "tucked"
      ? keys.expandedForKey !== attentionKey
      : keys.tuckedForKey === attentionKey);
  return {
    attentionKey,
    drawerOpen: hasStatusDrawer(status) && keys.drawerOpen,
    tucked,
    copyFallbackText:
      keys.copyFallback?.key === attentionKey ? keys.copyFallback.text : null,
  };
}

const selectViewportSizeKey = (snap: {
  readonly width: number;
  readonly height: number;
}): string => `${Math.round(snap.width)}x${Math.round(snap.height)}`;

function useConsolePreferences(): {
  readonly statusSlot: StatusSlot;
  readonly statusVisibility: StatusVisibility;
  readonly activityBar: ActivityBarMode;
  readonly staleRunMinutes: number;
} {
  const vpKey = useVisualViewportSelect(selectViewportSizeKey);
  const [, setPrefsTick] = useState(0);
  useEffect(() => subscribeOverlayPrefs(() => setPrefsTick((n) => n + 1)), []);
  const [vw, vh] = vpKey.split("x").map((v) => Number(v) || undefined);
  const prefs = readOverlayPrefs();
  return {
    statusSlot: readActiveStatusSlot(vw, vh),
    statusVisibility: readActiveStatusVisibility(vw, vh),
    activityBar: prefs.activityBar,
    staleRunMinutes: prefs.staleRunMinutes,
  };
}

function readConsoleShortcutAction(event: Event): string | null {
  const detail: unknown = event instanceof CustomEvent ? event.detail : null;
  const action =
    typeof detail === "object" && detail !== null
      ? Reflect.get(detail, "action")
      : null;
  return typeof action === "string" ? action : null;
}

function useConsoleShortcuts(opts: {
  readonly visible: boolean;
  readonly canDrawer: boolean;
  readonly canTuck: boolean;
  readonly tucked: boolean;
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
      const action = readConsoleShortcutAction(event);
      if (action === "toggle_tuck") {
        if (cur.tucked) cur.onExpand();
        else if (cur.canTuck) cur.onTuck();
        return;
      }
      if (action === "toggle_drawer") {
        if (cur.tucked) cur.onUntuckAndOpen();
        else if (cur.canDrawer) cur.onToggleDrawer();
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

const EMPTY_SHOWN_CONSOLE: ShownConsoleSnapshot = { status: null, past: null };

function useShownConsole(opts: {
  readonly status: StatusPillModel | null;
  readonly pastRevision: PastRevisionConsoleInfo | null;
  readonly hidden: boolean;
  readonly consoleRef: { current: HTMLOutputElement | null };
}): {
  readonly shownStatus: StatusPillModel | null;
  readonly shownPast: PastRevisionConsoleInfo | null;
  readonly visible: boolean;
} {
  const { status, pastRevision, hidden, consoleRef } = opts;
  const visible = (status !== null || pastRevision !== null) && !hidden;
  const [shown, setShown] = useState<ShownConsoleSnapshot>(() =>
    visible ? { status, past: pastRevision } : EMPTY_SHOWN_CONSOLE,
  );
  if (visible && (shown.status !== status || shown.past !== pastRevision)) {
    setShown({ status, past: pastRevision });
  }
  const active = visible ? { status, past: pastRevision } : shown;
  const present = active.status !== null || active.past !== null;
  const handleExited = useCallback((): void => {
    setShown(EMPTY_SHOWN_CONSOLE);
  }, []);
  usePresencePhase({
    targets: [consoleRef],
    present,
    closing: !visible,
    onExited: handleExited,
  });
  return {
    shownStatus: active.status,
    shownPast: active.past,
    visible,
  };
}

const selectViewportClassKey = (snap: {
  readonly narrow: boolean;
  readonly coarse: boolean;
}): string => `${snap.narrow ? 1 : 0}:${snap.coarse ? 1 : 0}`;

function useDismissedReplyKeys(): {
  readonly dismissed: ReadonlySet<string>;
  readonly dismiss: (key: string) => void;
} {
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const dismiss = useCallback((key: string): void => {
    setDismissed((prev) => (prev.has(key) ? prev : new Set([...prev, key])));
  }, []);
  return { dismissed, dismiss };
}

function isConsoleDismissActive(
  visible: boolean,
  ui: ConsoleDerivedState,
): boolean {
  return visible && !ui.tucked && Boolean(ui.drawerOpen || ui.copyFallbackText);
}

function useConsoleInteractiveState(opts: {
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
  const [copyFallback, setCopyFallback] = useState<{
    key: string;
    text: string;
  } | null>(null);
  const replies = useDismissedReplyKeys();
  const canOpenDrawer = opts.status !== null && hasStatusDrawer(opts.status);
  const canTuck = opts.status !== null && canRetractStatus(opts.status);
  const effectiveDrawerOpen = drawerOpen && canOpenDrawer;
  if (drawerOpen && !canOpenDrawer) setDrawerOpen(false);
  const replyShelf = useMemo(
    () => buildReplyShelfData(opts.status, replies.dismissed),
    [opts.status, replies.dismissed],
  );
  const ui = deriveConsoleUiState(opts.status, {
    drawerOpen: effectiveDrawerOpen,
    tuckedForKey,
    expandedForKey,
    statusVisibility: opts.statusVisibility,
    copyFallback,
  });
  const morphKey = buildMorphKey({
    status: opts.status,
    pastRevision: opts.pastRevision,
    replyShelfKey: replyShelf?.key ?? "",
    ui,
    visible: Boolean(opts.status || opts.pastRevision),
    drawerMorphTick,
  });
  const { captureRect } = useBoxMorph(opts.consoleRef, {
    morphKey,
    resetKey: opts.statusSlot,
    observeResize: true,
    disabled: morphKey === "hidden",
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
    setExpandedForKey(ui.attentionKey);
  }, [captureRect, ui.attentionKey]);
  const onToggleDrawer = useCallback((): void => {
    captureRect();
    setDrawerOpen((prev) => !prev);
  }, [captureRect]);
  const onTuck = useCallback((): void => {
    collapse();
    setTuckedForKey(ui.attentionKey);
    setExpandedForKey(null);
  }, [collapse, ui.attentionKey]);
  const onUntuckAndOpen = useCallback((): void => {
    onExpand();
    if (canOpenDrawer) setDrawerOpen(true);
  }, [onExpand, canOpenDrawer]);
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
      setCopyFallback(text ? { key: ui.attentionKey, text } : null);
    },
    [captureRect, ui.attentionKey],
  );
  useConsoleShortcuts({
    visible: opts.visible,
    canDrawer: canOpenDrawer,
    canTuck,
    tucked: ui.tucked,
    onToggleDrawer,
    onUntuckAndOpen,
    onTuck,
    onExpand,
  });
  useConsoleDismiss(
    isConsoleDismissActive(opts.visible, ui),
    opts.consoleRef,
    collapse,
  );
  return {
    ui,
    replyShelf,
    onDismissReply: replies.dismiss,
    onExpand,
    onToggleDrawer,
    onTuck,
    onBeforeLayoutChange,
    onOpenRun,
    onCopyFallback,
  };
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
  const ctrl = useConsoleInteractiveState({
    status: shownStatus,
    pastRevision: shownPast,
    statusVisibility,
    statusSlot,
    visible,
    consoleRef,
    onStatusAction,
  });
  useSyncStatusClearanceVars({
    consoleRef,
    active: Boolean(effectiveStatus || pastRevision),
    edge: resolveStatusSlotAttrs(statusSlot).edge,
    tucked: Boolean(ctrl.ui.tucked && shownStatus),
    narrow: narrowFlag === "1",
    coarse: coarseFlag === "1",
  });

  if (!shownStatus && !shownPast) return null;
  return (
    <ConsoleShell
      {...ctrl}
      status={shownStatus}
      pastRevision={shownPast}
      tucked={ctrl.ui.tucked}
      visible={visible}
      drawerOpen={ctrl.ui.drawerOpen}
      staleRunMinutes={staleRunMinutes}
      copyFallbackText={ctrl.ui.copyFallbackText}
      openThreadId={openThreadId}
      statusSlot={statusSlot}
      activityBar={activityBar}
      consoleRef={consoleRef}
      onPingRun={props.onPingRun}
      onStatusAction={onStatusAction}
      onDismissWake={props.onDismissWake}
      onRetryWake={props.onRetryWake}
    />
  );
}
