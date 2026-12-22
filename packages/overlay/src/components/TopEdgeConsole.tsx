/**
 * Unified Top-Edge Console: floating .ink sibling of the Pair dock.
 * Renders live agent runs (with unified single-click run rows and aligned step
 * timelines), attached hairline shelves (thread reply jump, past round/revision
 * read-only notice, stacked alerts), offline copy fallback, delete undo drain,
 * and floating micro-pill minimization with zero host layout shift.
 */
import type { ReactElement } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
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
import type { StatusSlot } from "../state/dockSlots.ts";
import type { WakeRetryRequest } from "../transport.ts";
import {
  useConsoleMorph,
  useSyncStatusClearanceVars,
} from "../hooks/useConsoleMorph.ts";
import { usePresencePhase } from "../hooks/usePresencePhase.ts";
import { useVisualViewportSelect } from "../viewport.ts";
import {
  CopyFallbackPanel,
  hasInlineChips,
  OfflineDrawerBody,
  RunRow,
  runThreadId,
  SecondaryReplyShelf,
  ShelfRow,
  StatusActionButtons,
  StatusPips,
} from "./TopEdgeConsoleParts.tsx";

export interface TopEdgeConsoleProps {
  readonly status: StatusPillModel | null;
  readonly idleStatus?: StatusPillModel | null;
  readonly hidden?: boolean;
  readonly openThreadId?: string | null;
  readonly onStatusAction: (action: StatusPillAction) => void;
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}

function PrimaryRunsBody(props: {
  readonly runs: readonly CalmRunSummary[];
  readonly expandedId: string | null;
  readonly openThreadId?: string | null;
  readonly onToggle: (id: string) => void;
  readonly onOpenRun: (run: CalmRunSummary) => void;
}): ReactElement {
  const { runs, expandedId, openThreadId, onToggle, onOpenRun } = props;
  if (runs.length === 1 && runs[0]) {
    return (
      <RunRow
        run={runs[0]}
        expanded
        canToggle={false}
        openThreadId={openThreadId}
        onToggle={() => undefined}
        onOpenRun={onOpenRun}
      />
    );
  }
  return (
    <>
      {runs.map((run) => (
        <RunRow
          key={run.runId}
          run={run}
          expanded={expandedId === run.runId}
          canToggle
          openThreadId={openThreadId}
          onToggle={() => onToggle(run.runId)}
          onOpenRun={onOpenRun}
        />
      ))}
    </>
  );
}

function RunDrawer(props: {
  readonly status: StatusPillModel;
  readonly openThreadId?: string | null;
  readonly onBeforeLayoutChange: () => void;
  readonly onOpenRun: (run: CalmRunSummary) => void;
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

  const toggle = (id: string): void => {
    props.onBeforeLayoutChange();
    setExpandedId((prev) => (prev === id ? null : id));
  };

  return (
    <section className="tec-drawer" aria-label="Agent activity">
      {props.status.drawerOfflineHandoff ? (
        <OfflineDrawerBody
          copyText={props.status.copyText}
          onCopyFallback={props.onCopyFallback}
        />
      ) : (
        <PrimaryRunsBody
          runs={primary}
          expandedId={expandedId}
          openThreadId={props.openThreadId}
          onToggle={toggle}
          onOpenRun={props.onOpenRun}
        />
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
          {showEarlier &&
            earlier.map((run) => (
              <RunRow
                key={run.runId}
                run={run}
                expanded={expandedId === run.runId}
                canToggle
                openThreadId={props.openThreadId}
                onToggle={() => toggle(run.runId)}
                onOpenRun={props.onOpenRun}
              />
            ))}
        </div>
      )}
    </section>
  );
}

function canRetractStatus(status: StatusPillModel): boolean {
  if (status.dismissKey) return false;
  if (status.action?.kind === "cancel_pick") return false;
  if (status.action?.kind === "cancel_capture") return false;
  if (status.action?.kind === "undo_delete") return false;
  return true;
}

function hasStatusDrawer(status: StatusPillModel): boolean {
  if (!status.drawerEnabled) return false;
  return (status.runs?.length ?? 0) > 0 || status.drawerOfflineHandoff === true;
}

function hasShelves(status: StatusPillModel): boolean {
  return Boolean(
    (status.secondaryLabel && status.secondaryAction) ||
    (status.extraStates && status.extraStates.length > 0),
  );
}

function isUrgentStatus(status: StatusPillModel): boolean {
  if (status.tone === "danger") return true;
  // Transient reconnect (`Reconnecting…`) is busy+warn; keep a tucked console
  // tucked instead of popping open during brief SSE drops.
  if (status.tone === "warn" && !status.busy) return true;
  const kind = status.action?.kind;
  return kind === "reload_revision" || kind === "open_thread";
}

function statusAttentionKey(status: StatusPillModel | null): string {
  if (!status) return "idle";
  const shelfKey = (status.extraStates ?? [])
    .map((item) => item.dismissKey ?? `${item.tone}:${item.text}`)
    .join("|");
  const secondaryKey = status.secondaryLabel ?? "";
  if (status.idle && !secondaryKey && !shelfKey) return "idle";
  const urgentKey = isUrgentStatus(status)
    ? `${status.tone}:${status.text}:${status.action?.kind ?? ""}`
    : "calm";
  return `${urgentKey}#${secondaryKey}#${shelfKey}`;
}

function resolveCalmMeta(status: StatusPillModel): string | null {
  return status.elapsedText ?? null;
}

function PrimaryLabel(props: {
  readonly status: StatusPillModel;
}): ReactElement {
  const { status } = props;
  if (status.calmLabel) {
    const meta = resolveCalmMeta(status);
    return (
      <span className="tec-label-wrap">
        <span className="tec-title">{status.calmLabel}</span>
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
  return (
    <span className="tec-label-wrap">
      <span className="tec-title">{status.shortText ?? status.text}</span>
    </span>
  );
}

function renderConsoleHairline(
  status: StatusPillModel,
  activityBar: ActivityBarMode,
): ReactElement {
  if (status.drainDurationMs) {
    return (
      <div className="tec-rail is-draining is-active" aria-hidden="true">
        <div
          key={`${status.tone}:${status.text}:${status.drainDurationMs}`}
          className="tec-fill is-draining"
          data-tone={status.tone}
          style={{ animationDuration: `${status.drainDurationMs}ms` }}
        />
      </div>
    );
  }
  const active =
    activityBar !== "off" && (status.busy || status.tone === "danger");
  const fillClass = status.busy
    ? `tec-fill is-busy is-${activityBar}`
    : "tec-fill";
  return (
    <div
      className={active ? "tec-rail is-active" : "tec-rail"}
      aria-hidden="true"
    >
      <div className={fillClass} data-tone={status.tone} />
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
  if (props.narrow) {
    return (
      <button
        type="button"
        className="tec-tuck-btn is-minimal"
        aria-label={`Expand status console (${label})`}
        onClick={props.onExpand}
      >
        <StatusPips status={props.status} />
        <ChevronDown
          size={12}
          className={
            props.edge === "bottom" ? "tec-tuck-chev is-up" : "tec-tuck-chev"
          }
          aria-hidden="true"
        />
      </button>
    );
  }
  return (
    <button
      type="button"
      className="tec-tuck-btn"
      aria-label="Expand status console"
      onClick={props.onExpand}
    >
      <StatusPips status={props.status} />
      <span className="tec-label-wrap">
        <span>{label}</span>
        {meta && <span className="tec-tuck-meta">{meta}</span>}
      </span>
    </button>
  );
}

function ConsoleShelves(props: {
  readonly status: StatusPillModel;
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: TopEdgeConsoleProps["onRetryWake"];
  readonly onCopyFallback: (text: string) => void;
}): ReactElement {
  const { status } = props;
  const extraStates = status.extraStates ?? [];
  return (
    <>
      {status.secondaryLabel && status.secondaryAction && (
        <SecondaryReplyShelf
          label={status.secondaryLabel}
          action={status.secondaryAction}
          onStatusAction={props.onStatusAction}
        />
      )}
      {extraStates.map((item) => (
        <ShelfRow
          key={item.dismissKey ?? `${item.tone}:${item.text}`}
          item={item}
          onStatusAction={props.onStatusAction}
          onDismissWake={props.onDismissWake}
          onRetryWake={props.onRetryWake}
          onCopyFallback={props.onCopyFallback}
        />
      ))}
    </>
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

function resolveShellClass(tucked: boolean, isCard: boolean): string {
  if (tucked) return "tec is-tucked";
  return isCard ? "tec is-card" : "tec";
}

function runsMorphSignature(
  runs: readonly CalmRunSummary[] | undefined,
): string {
  if (!runs || runs.length === 0) return "0";
  return runs
    .map(
      (run) =>
        `${run.runId}:${run.state}:${run.recentSteps.length}:${run.currentStep}`,
    )
    .join(",");
}

function extraStatesMorphSignature(
  extra: readonly StatusPillModel[] | undefined,
): string {
  if (!extra || extra.length === 0) return "0";
  return extra
    .map(
      (item) =>
        `${item.dismissKey ?? ""}:${item.tone}:${item.text}:${item.action?.kind ?? ""}:${item.copyText ? "1" : "0"}`,
    )
    .join(",");
}

function statusMorphSignature(status: StatusPillModel): string {
  return [
    status.tone,
    String(Boolean(status.busy)),
    status.calmLabel ?? "",
    status.shortText ?? "",
    status.text,
    status.elapsedText ?? "",
    status.action?.kind ?? "",
    status.actionLabel ?? "",
    status.secondaryLabel ?? "",
    status.dismissKey ?? "",
  ].join("|");
}

function buildMorphKey(opts: {
  readonly status: StatusPillModel | null;
  readonly ui: ConsoleDerivedState;
  readonly visible: boolean;
  readonly drawerMorphTick: number;
}): string {
  if (!opts.visible || !opts.status) return "hidden";
  const { status, ui } = opts;
  return [
    String(ui.tucked),
    String(ui.drawerOpen),
    String(Boolean(ui.copyFallbackText)),
    statusMorphSignature(status),
    String(hasStatusDrawer(status)),
    String(canRetractStatus(status)),
    runsMorphSignature(status.runs),
    extraStatesMorphSignature(status.extraStates),
    String(opts.drawerMorphTick),
  ].join("|");
}

function resolveRunAction(run: CalmRunSummary): StatusPillAction | null {
  const threadId = runThreadId(run);
  if (threadId) return { kind: "open_thread", threadId };
  if (run.href) return { kind: "navigate_href", href: run.href };
  return null;
}

function ConsoleExpandedBody(props: {
  readonly status: StatusPillModel;
  readonly hasDrawer: boolean;
  readonly drawerOpen: boolean;
  readonly copyFallbackText: string | null;
  readonly openThreadId?: string | null;
  readonly onToggleDrawer: () => void;
  readonly onTuck: () => void;
  readonly onBeforeLayoutChange: () => void;
  readonly onOpenRun: (run: CalmRunSummary) => void;
  readonly onCopyFallback: (text: string | null) => void;
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: TopEdgeConsoleProps["onRetryWake"];
}): ReactElement {
  const { status, hasDrawer, drawerOpen, copyFallbackText } = props;
  return (
    <>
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
        onCopyFallback={(text) => props.onCopyFallback(text)}
      />
      <ConsoleShelves
        status={status}
        onStatusAction={props.onStatusAction}
        onDismissWake={props.onDismissWake}
        onRetryWake={props.onRetryWake}
        onCopyFallback={(text) => props.onCopyFallback(text)}
      />
      {drawerOpen && (
        <RunDrawer
          status={status}
          openThreadId={props.openThreadId}
          onBeforeLayoutChange={props.onBeforeLayoutChange}
          onOpenRun={props.onOpenRun}
          onCopyFallback={(text) => props.onCopyFallback(text)}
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

function ConsoleShell(props: {
  readonly status: StatusPillModel;
  readonly tucked: boolean;
  readonly visible: boolean;
  readonly drawerOpen: boolean;
  readonly copyFallbackText: string | null;
  readonly openThreadId?: string | null;
  readonly statusSlot: StatusSlot;
  readonly activityBar: ActivityBarMode;
  readonly consoleRef: { current: HTMLOutputElement | null };
  readonly onExpand: () => void;
  readonly onToggleDrawer: () => void;
  readonly onTuck: () => void;
  readonly onBeforeLayoutChange: () => void;
  readonly onOpenRun: (run: CalmRunSummary) => void;
  readonly onCopyFallback: (text: string | null) => void;
  readonly onStatusAction: TopEdgeConsoleProps["onStatusAction"];
  readonly onDismissWake?: (key: string) => void;
  readonly onRetryWake: TopEdgeConsoleProps["onRetryWake"];
}): ReactElement {
  const { status, tucked, drawerOpen, copyFallbackText } = props;
  const narrow = useVisualViewportSelect((snap) => snap.narrow);
  const hasDrawer = hasStatusDrawer(status);
  const showDrawer = drawerOpen && hasDrawer;
  const isCard =
    !tucked && (showDrawer || Boolean(copyFallbackText) || hasShelves(status));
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
        className={resolveShellClass(tucked, isCard)}
        aria-live="polite"
        data-tone={status.tone}
        data-edge={edge}
        data-activity-bar={props.activityBar}
        data-busy={status.busy ? "true" : undefined}
        data-idle={status.idle ? "true" : undefined}
      >
        {tucked ? (
          <ConsoleTuckedContent
            status={status}
            narrow={narrow}
            edge={edge}
            onExpand={props.onExpand}
          />
        ) : (
          <ConsoleExpandedBody
            status={status}
            hasDrawer={hasDrawer}
            drawerOpen={showDrawer}
            copyFallbackText={copyFallbackText}
            openThreadId={props.openThreadId}
            onToggleDrawer={props.onToggleDrawer}
            onTuck={props.onTuck}
            onBeforeLayoutChange={props.onBeforeLayoutChange}
            onOpenRun={props.onOpenRun}
            onCopyFallback={props.onCopyFallback}
            onStatusAction={props.onStatusAction}
            onDismissWake={props.onDismissWake}
            onRetryWake={props.onRetryWake}
          />
        )}
        {renderConsoleHairline(status, props.activityBar)}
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
} {
  const vpKey = useVisualViewportSelect(selectViewportSizeKey);
  const [, setPrefsTick] = useState(0);
  useEffect(() => subscribeOverlayPrefs(() => setPrefsTick((n) => n + 1)), []);
  const [vwStr, vhStr] = vpKey.split("x");
  const vw = Number(vwStr) || undefined;
  const vh = Number(vhStr) || undefined;
  return {
    statusSlot: readActiveStatusSlot(vw, vh),
    statusVisibility: readActiveStatusVisibility(vw, vh),
    activityBar: readOverlayPrefs().activityBar,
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

/**
 * The console keeps showing its last status, at its last size, while it
 * slides away.
 */
function useShownStatus(
  status: StatusPillModel | null,
  hidden: boolean | undefined,
  consoleRef: { current: HTMLOutputElement | null },
): { readonly shown: StatusPillModel | null; readonly visible: boolean } {
  const visible = status !== null && !hidden;
  const [shown, setShown] = useState(visible ? status : null);
  if (visible && status !== shown) setShown(status);
  usePresencePhase({
    targets: [consoleRef],
    present: shown !== null,
    closing: !visible,
    onExited: () => setShown(null),
  });
  return { shown, visible };
}

function isInteractiveToolStatus(status: StatusPillModel): boolean {
  const kind = status.action?.kind;
  return (
    kind === "cancel_pick" ||
    kind === "cancel_capture" ||
    kind === "undo_delete"
  );
}

function isConsoleHidden(
  status: StatusPillModel | null,
  hidden: boolean | undefined,
  statusVisibility: StatusVisibility,
): boolean {
  if (hidden) return true;
  return (
    status !== null &&
    statusVisibility === "hidden" &&
    !isInteractiveToolStatus(status)
  );
}

function resolveEffectiveConsoleStatus(
  status: StatusPillModel | null,
  idleStatus: StatusPillModel | null | undefined,
  statusVisibility: StatusVisibility,
): StatusPillModel | null {
  if (status) return status;
  if (statusVisibility === "visible" || statusVisibility === "tucked") {
    return idleStatus ?? null;
  }
  return null;
}

const selectViewportClassKey = (snap: {
  readonly narrow: boolean;
  readonly coarse: boolean;
}): string => `${snap.narrow ? 1 : 0}:${snap.coarse ? 1 : 0}`;

export function TopEdgeConsole(
  props: TopEdgeConsoleProps,
): ReactElement | null {
  const { status, idleStatus, hidden, openThreadId, onStatusAction } = props;
  const { statusSlot, statusVisibility, activityBar } = useConsolePreferences();
  const vpClassKey = useVisualViewportSelect(selectViewportClassKey);
  const [narrowFlag, coarseFlag] = vpClassKey.split(":");
  const narrow = narrowFlag === "1";
  const coarse = coarseFlag === "1";
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [tuckedForKey, setTuckedForKey] = useState<string | null>(null);
  const [expandedForKey, setExpandedForKey] = useState<string | null>(null);
  const [drawerMorphTick, setDrawerMorphTick] = useState(0);
  const [copyFallback, setCopyFallback] = useState<{
    key: string;
    text: string;
  } | null>(null);
  const consoleRef = useRef<HTMLOutputElement | null>(null);
  const effectiveStatus = resolveEffectiveConsoleStatus(
    status,
    idleStatus,
    statusVisibility,
  );
  const { shown, visible } = useShownStatus(
    effectiveStatus,
    isConsoleHidden(effectiveStatus, hidden, statusVisibility),
    consoleRef,
  );
  const canOpenDrawer = shown !== null && hasStatusDrawer(shown);
  const canTuck = shown !== null && canRetractStatus(shown);
  if (drawerOpen && !canOpenDrawer) setDrawerOpen(false);
  const ui = deriveConsoleUiState(shown, {
    drawerOpen,
    tuckedForKey,
    expandedForKey,
    statusVisibility,
    copyFallback,
  });
  const morphKey = buildMorphKey({
    status: shown,
    ui,
    visible: shown !== null,
    drawerMorphTick,
  });
  const { captureRect } = useConsoleMorph(consoleRef, morphKey, statusSlot);
  const { edge } = resolveStatusSlotAttrs(statusSlot);
  useSyncStatusClearanceVars({
    consoleRef,
    active: effectiveStatus !== null && statusVisibility !== "hidden",
    edge,
    tucked: ui.tucked,
    narrow,
    coarse,
  });

  const bumpDrawerMorph = useCallback((): void => {
    captureRect();
    setDrawerMorphTick((n) => n + 1);
  }, [captureRect]);

  const collapseOverlayPanels = useCallback((): void => {
    captureRect();
    setDrawerOpen(false);
    setCopyFallback(null);
  }, [captureRect]);

  const handleExpand = useCallback((): void => {
    captureRect();
    setTuckedForKey(null);
    setExpandedForKey(ui.attentionKey);
  }, [captureRect, ui.attentionKey]);

  const handleToggleDrawer = useCallback((): void => {
    captureRect();
    setDrawerOpen((prev) => !prev);
  }, [captureRect]);

  const handleTuck = useCallback((): void => {
    captureRect();
    setDrawerOpen(false);
    setCopyFallback(null);
    setTuckedForKey(ui.attentionKey);
    setExpandedForKey(null);
  }, [captureRect, ui.attentionKey]);

  const handleUntuckAndOpen = useCallback((): void => {
    captureRect();
    setTuckedForKey(null);
    setExpandedForKey(ui.attentionKey);
    if (shown && hasStatusDrawer(shown)) setDrawerOpen(true);
  }, [captureRect, shown, ui.attentionKey]);

  useConsoleShortcuts({
    visible,
    canDrawer: canOpenDrawer,
    canTuck,
    tucked: ui.tucked,
    onToggleDrawer: handleToggleDrawer,
    onUntuckAndOpen: handleUntuckAndOpen,
    onTuck: handleTuck,
    onExpand: handleExpand,
  });

  const dismissActive =
    visible && !ui.tucked && (ui.drawerOpen || Boolean(ui.copyFallbackText));
  useConsoleDismiss(dismissActive, consoleRef, collapseOverlayPanels);

  const handleOpenRun = useCallback(
    (run: CalmRunSummary): void => {
      const action = resolveRunAction(run);
      if (!action) return;
      captureRect();
      setDrawerOpen(false);
      onStatusAction(action);
    },
    [captureRect, onStatusAction],
  );

  if (!shown) return null;

  return (
    <ConsoleShell
      status={shown}
      tucked={ui.tucked}
      visible={visible}
      drawerOpen={ui.drawerOpen}
      copyFallbackText={ui.copyFallbackText}
      openThreadId={openThreadId}
      statusSlot={statusSlot}
      activityBar={activityBar}
      consoleRef={consoleRef}
      onExpand={handleExpand}
      onToggleDrawer={handleToggleDrawer}
      onTuck={handleTuck}
      onBeforeLayoutChange={bumpDrawerMorph}
      onOpenRun={handleOpenRun}
      onCopyFallback={(text) => {
        captureRect();
        setCopyFallback(text ? { key: ui.attentionKey, text } : null);
      }}
      onStatusAction={onStatusAction}
      onDismissWake={props.onDismissWake}
      onRetryWake={props.onRetryWake}
    />
  );
}
