/**
 * Appearance settings tab: color mode, theme presets, bar placement, working
 * status visibility, stale threshold, activity bar, default comment mode, and
 * quick reaction slots.
 */
import type { ReactElement } from "react";
import { useRef, useState } from "react";
import { Clock, Monitor, Moon, Plus, Smartphone, Sun, X } from "lucide-react";
import {
  THEME_PRESETS,
  THEME_PRESET_IDS,
  type ThemeMode,
  type ThemePresetId,
} from "@ryansaxe/pair-protocol";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import { useMenuDismiss } from "../hooks/useWorkbenchLifecycle.ts";
import type {
  useOverlayPrefsSnapshot,
  useThemeConfigSync,
} from "../hooks/useSurfaceLifecycle.ts";
import {
  DOCK_SLOT_META,
  isStatusSlot,
  type DockSlot,
  type StatusSlot,
} from "../dock/dockGeometry.ts";
import {
  setActivityBarMode,
  setAttachToFrame,
  setBarPlacementSlot,
  setDefaultCommentMode,
  setQuickReactions,
  setStaleRunMinutes,
  setStatusVisibility,
  type ActivityBarMode,
  type DefaultCommentMode,
  type LayoutBucket,
  type PlacementTarget,
  type StatusVisibility,
} from "../state/overlayPrefs.ts";
import { EmojiPickerPopover } from "./MessageReactions.tsx";
import { OverlaySwitch } from "./OverlayControls.tsx";

const PRESET_DISPLAY_LABELS: Readonly<Record<ThemePresetId, string>> = {
  catppuccin: "Catppuccin",
  warm: "Warm",
  neutral: "Neutral",
  "tokyo-night": "Tokyo Night",
  "rose-pine": "Rosé Pine",
};

const TOP_SLOTS: readonly DockSlot[] = ["tl", "tc", "tr"];
const LEFT_DOCK_SLOTS: readonly DockSlot[] = ["lt", "lm", "lb"];
const RIGHT_DOCK_SLOTS: readonly DockSlot[] = ["rt", "rm", "rb"];
const BOTTOM_DOCK_SLOTS: readonly DockSlot[] = ["bl", "bc", "br"];

const ACTIVITY_BAR_OPTIONS: ReadonlyArray<{
  id: ActivityBarMode;
  label: string;
}> = [
  { id: "sweep", label: "Sweep" },
  { id: "pulse", label: "Pulse" },
  { id: "calm", label: "Calm" },
  { id: "off", label: "Off" },
];

const COMMENT_MODE_OPTIONS: ReadonlyArray<{
  id: DefaultCommentMode;
  label: string;
}> = [
  { id: "note", label: "Note" },
  { id: "ask", label: "Ask" },
];

const VISIBILITY_OPTIONS: ReadonlyArray<{
  id: StatusVisibility;
  label: string;
}> = [
  { id: "visible", label: "Always" },
  { id: "active", label: "When active" },
  { id: "tucked", label: "Auto-tuck" },
  { id: "hidden", label: "Hidden" },
];

const STALE_OPTIONS: ReadonlyArray<{ id: number; label: string }> = [
  { id: 0, label: "Off" },
  { id: 5, label: "5m" },
  { id: 10, label: "10m" },
  { id: 15, label: "15m" },
  { id: 30, label: "30m" },
];

function SegmentedFieldset<T extends string | number>(props: {
  readonly ariaLabel: string;
  readonly value: T;
  readonly options: ReadonlyArray<{
    readonly id: T;
    readonly label: string;
    readonly icon?: ReactElement;
  }>;
  readonly dataAttrName?: string;
  readonly extraDataAttrs?: Readonly<Record<string, string>>;
  readonly saving?: boolean;
  readonly onSelect: (id: T) => void;
}): ReactElement {
  return (
    <fieldset
      className="settings-seg"
      aria-label={props.ariaLabel}
      data-saving={props.saving ? "true" : undefined}
    >
      {props.options.map((opt) => (
        <button
          key={String(opt.id)}
          type="button"
          className="settings-seg-btn"
          {...props.extraDataAttrs}
          {...(props.dataAttrName
            ? { [props.dataAttrName]: String(opt.id) }
            : {})}
          aria-pressed={props.value === opt.id}
          onClick={() => props.onSelect(opt.id)}
        >
          {opt.icon}
          <span>{opt.label}</span>
        </button>
      ))}
    </fieldset>
  );
}

function updateQuickSlot(
  current: readonly string[],
  slotIndex: 0 | 1,
  emoji: string | null,
): readonly string[] {
  const slots: [string | null, string | null] = [
    current[0] ?? null,
    current[1] ?? null,
  ];
  slots[slotIndex] = emoji;
  const out: string[] = [];
  for (const item of slots) {
    if (item && !out.includes(item)) out.push(item);
  }
  return out;
}

function QuickReactionSlotControl(props: {
  readonly slotIndex: 0 | 1;
  readonly emoji: string | null;
  readonly allSelected: readonly string[];
  readonly onChange: (emoji: string | null) => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = (restore: boolean): void => {
    setOpen((wasOpen) => {
      if (wasOpen && restore) {
        triggerRef.current?.focus({ preventScroll: true });
      }
      return false;
    });
  };
  useMenuDismiss(open, rootRef, close);
  const label = `Quick reaction ${props.slotIndex + 1}`;
  return (
    <div className="settings-qr-slot" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="settings-qr-btn"
        data-qr-slot={String(props.slotIndex + 1)}
        aria-label={
          props.emoji ? `${label}: ${props.emoji} (change)` : `${label}: none`
        }
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        {props.emoji ? (
          <span className="settings-qr-emoji">{props.emoji}</span>
        ) : (
          <span className="settings-qr-empty">
            <Plus size={13} aria-hidden="true" />
            <span>None</span>
          </span>
        )}
      </button>
      {props.emoji && (
        <button
          type="button"
          className="settings-qr-clear"
          aria-label={`Clear ${label}`}
          onClick={() => {
            close(false);
            props.onChange(null);
          }}
        >
          <X size={12} aria-hidden="true" />
        </button>
      )}
      {open && (
        <EmojiPickerPopover
          anchor={triggerRef}
          selected={props.allSelected}
          onPick={(picked) => {
            close(true);
            props.onChange(picked);
          }}
        />
      )}
    </div>
  );
}

function isSlotAllowed(
  slotId: DockSlot,
  target: PlacementTarget,
  bucket: LayoutBucket,
): boolean {
  if (bucket === "compact") return slotId === "tc" || slotId === "bc";
  return target === "status" ? isStatusSlot(slotId) : true;
}

function slotButtonClass(orientation: string, isTop: boolean): string {
  if (orientation === "vertical") return "settings-slot-btn is-vert";
  return isTop
    ? "settings-slot-btn is-horiz is-top"
    : "settings-slot-btn is-horiz";
}

function DockSlotPicker(props: {
  dockSlot: DockSlot;
  statusSlot: StatusSlot;
  bucket: LayoutBucket;
  hasFrameSeam?: boolean;
  attachToFrame: boolean;
  onSelectSlot: (target: PlacementTarget, slot: DockSlot) => void;
  onToggleAttachToFrame: (enabled: boolean) => void;
}): ReactElement {
  const [target, setTarget] = useState<PlacementTarget>("dock");
  const activeSlot: DockSlot =
    target === "dock" ? props.dockSlot : props.statusSlot;
  const otherSlot: DockSlot =
    target === "dock" ? props.statusSlot : props.dockSlot;
  const targetLabel = target === "dock" ? "Dock" : "Status bar";
  const otherLabel = target === "dock" ? "Status bar" : "Dock";

  const renderSlotBtn = (slotId: DockSlot, isTop = false): ReactElement => {
    const meta = DOCK_SLOT_META[slotId];
    const isOther = otherSlot === slotId;
    return (
      <button
        key={slotId}
        type="button"
        className={slotButtonClass(meta.orientation, isTop)}
        data-dock-slot={target === "dock" ? slotId : undefined}
        data-status-slot={target === "status" ? slotId : undefined}
        data-other-bar={isOther ? "true" : undefined}
        title={
          isOther
            ? `${otherLabel} is here · Click to swap`
            : `${targetLabel} at ${meta.shortLabel}`
        }
        aria-label={`${targetLabel} at ${meta.shortLabel}${isOther ? ` (currently ${otherLabel})` : ""}`}
        aria-pressed={activeSlot === slotId}
        disabled={!isSlotAllowed(slotId, target, props.bucket)}
        onClick={() => props.onSelectSlot(target, slotId)}
      />
    );
  };

  return (
    <div className="settings-group">
      <span className="settings-group-label">Bar placement</span>
      <div className="settings-slot-stage">
        <fieldset
          className="settings-slot-frame"
          aria-label={`${targetLabel} position on viewport edge`}
        >
          <span className="settings-slot-preview-lines" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <div className="settings-slot-top">
            {TOP_SLOTS.map((id) => renderSlotBtn(id, true))}
          </div>
          <div className="settings-slot-rail is-left">
            {LEFT_DOCK_SLOTS.map((id) => renderSlotBtn(id))}
          </div>
          <div className="settings-slot-rail is-right">
            {RIGHT_DOCK_SLOTS.map((id) => renderSlotBtn(id))}
          </div>
          <div className="settings-slot-bottom">
            {BOTTOM_DOCK_SLOTS.map((id) => renderSlotBtn(id))}
          </div>
        </fieldset>
        <div className="settings-slot-side">
          <SegmentedFieldset
            ariaLabel="Bar to position"
            value={target}
            options={[
              { id: "dock", label: "Dock" },
              { id: "status", label: "Status bar" },
            ]}
            onSelect={setTarget}
          />
          <div className="settings-slot-meta">
            <div
              className="settings-slot-meta-row"
              data-active={target === "dock" ? "true" : undefined}
            >
              <span>Dock</span>
              <span className="settings-slot-meta-v">
                {DOCK_SLOT_META[props.dockSlot].shortLabel}
              </span>
            </div>
            <div
              className="settings-slot-meta-row"
              data-active={target === "status" ? "true" : undefined}
            >
              <span>Status bar</span>
              <span className="settings-slot-meta-v">
                {DOCK_SLOT_META[props.statusSlot].shortLabel}
              </span>
            </div>
          </div>
        </div>
      </div>
      {props.hasFrameSeam && props.bucket === "desktop" && (
        <div className="settings-row">
          <div className="settings-row-copy">
            <span className="settings-row-label">
              Attach dock to page frame
            </span>
            <span className="settings-row-desc">
              Fuse onto the page edge when outer space allows.
            </span>
          </div>
          <OverlaySwitch
            label="Attach dock to page frame"
            checked={props.attachToFrame}
            dataAttr={{ "data-attach-frame-toggle": "true" }}
            onChange={props.onToggleAttachToFrame}
          />
        </div>
      )}
    </div>
  );
}

export function AppearanceTab(props: {
  readonly themeSync: ReturnType<typeof useThemeConfigSync>;
  readonly prefs: ReturnType<typeof useOverlayPrefsSnapshot>;
  readonly bucket: LayoutBucket;
  readonly resolvedTheme: PageTheme;
  readonly hasFrameSeam?: boolean;
}): ReactElement {
  const { themeSync, prefs, bucket } = props;
  const activeSlot = bucket === "compact" ? prefs.compact : prefs.desktop;
  const previewPaletteKey: "light" | "dark" =
    themeSync.mode === "system" ? props.resolvedTheme : themeSync.mode;

  return (
    <>
      <div className="settings-pane-hd">
        <div className="settings-pane-title">Appearance</div>
      </div>
      {themeSync.error && (
        <div className="settings-error" role="alert">
          {themeSync.error}
        </div>
      )}
      <div className="settings-group">
        <span className="settings-group-label">Color mode</span>
        <SegmentedFieldset<ThemeMode>
          ariaLabel="Color mode"
          value={themeSync.mode}
          saving={themeSync.saving}
          dataAttrName="data-theme-mode"
          options={[
            { id: "system", label: "System", icon: <Monitor size={14} /> },
            { id: "light", label: "Light", icon: <Sun size={14} /> },
            { id: "dark", label: "Dark", icon: <Moon size={14} /> },
          ]}
          onSelect={(mode) => themeSync.patchTheme({ mode })}
        />
      </div>
      <div className="settings-group">
        <span className="settings-group-label">Theme preset</span>
        <fieldset className="settings-presets" aria-label="Theme preset">
          {THEME_PRESET_IDS.map((id) => {
            const palette = THEME_PRESETS[id][previewPaletteKey];
            return (
              <button
                key={id}
                type="button"
                className="settings-preset-card"
                data-preset={id}
                aria-pressed={themeSync.preset === id}
                onClick={() => themeSync.patchTheme({ preset: id })}
              >
                <span className="settings-preset-name">
                  {PRESET_DISPLAY_LABELS[id]}
                </span>
                <span className="settings-swatches" aria-hidden="true">
                  <span
                    className="settings-swatch"
                    style={{ background: palette.page }}
                  />
                  <span
                    className="settings-swatch"
                    style={{ background: palette.fg }}
                  />
                  <span
                    className="settings-swatch"
                    style={{ background: palette.accent }}
                  />
                </span>
              </button>
            );
          })}
        </fieldset>
      </div>
      <DockSlotPicker
        dockSlot={activeSlot.dockSlot}
        statusSlot={activeSlot.statusSlot}
        bucket={bucket}
        hasFrameSeam={props.hasFrameSeam}
        attachToFrame={prefs.desktop.attachToFrame}
        onSelectSlot={(target, slot) =>
          setBarPlacementSlot({ bucket, target, slot })
        }
        onToggleAttachToFrame={setAttachToFrame}
      />
      <div className="settings-group">
        <span className="settings-group-label">Working status</span>
        <div className="settings-vis-rows">
          <div className="settings-vis-row">
            <span className="settings-vis-label">
              <Monitor size={13} aria-hidden="true" />
              <span>Desktop</span>
            </span>
            <SegmentedFieldset
              ariaLabel="Desktop working status visibility"
              value={prefs.desktop.statusVisibility}
              options={VISIBILITY_OPTIONS}
              dataAttrName="data-status-vis-opt"
              extraDataAttrs={{ "data-status-vis-bucket": "desktop" }}
              onSelect={(v) => setStatusVisibility("desktop", v)}
            />
          </div>
          <div className="settings-vis-row">
            <span className="settings-vis-label">
              <Smartphone size={13} aria-hidden="true" />
              <span>Mobile</span>
            </span>
            <SegmentedFieldset
              ariaLabel="Mobile working status visibility"
              value={prefs.compact.statusVisibility}
              options={VISIBILITY_OPTIONS}
              dataAttrName="data-status-vis-opt"
              extraDataAttrs={{ "data-status-vis-bucket": "compact" }}
              onSelect={(v) => setStatusVisibility("compact", v)}
            />
          </div>
          <div className="settings-vis-row">
            <span
              className="settings-vis-label"
              title="Flag quiet running agents and show Ping after this duration"
            >
              <Clock size={13} aria-hidden="true" />
              <span>Stale</span>
            </span>
            <SegmentedFieldset
              ariaLabel="Stale run alert threshold"
              value={prefs.staleRunMinutes}
              options={STALE_OPTIONS}
              dataAttrName="data-stale-minutes-opt"
              onSelect={setStaleRunMinutes}
            />
          </div>
        </div>
      </div>
      <div className="settings-group">
        <span className="settings-group-label">Activity bar</span>
        <SegmentedFieldset
          ariaLabel="Activity bar style"
          value={prefs.activityBar}
          options={ACTIVITY_BAR_OPTIONS}
          dataAttrName="data-activity-bar-opt"
          onSelect={setActivityBarMode}
        />
      </div>
      <div className="settings-group">
        <span className="settings-group-label">Default comment mode</span>
        <SegmentedFieldset
          ariaLabel="Default comment mode"
          value={prefs.defaultCommentMode}
          options={COMMENT_MODE_OPTIONS}
          dataAttrName="data-comment-mode-opt"
          onSelect={setDefaultCommentMode}
        />
      </div>
      <div className="settings-group">
        <span className="settings-group-label">Quick reactions</span>
        <div className="settings-qr-row">
          {([0, 1] as const).map((slotIndex) => (
            <QuickReactionSlotControl
              key={slotIndex}
              slotIndex={slotIndex}
              emoji={prefs.quickReactions[slotIndex] ?? null}
              allSelected={prefs.quickReactions}
              onChange={(emoji) =>
                setQuickReactions(
                  updateQuickSlot(prefs.quickReactions, slotIndex, emoji),
                )
              }
            />
          ))}
        </div>
      </div>
    </>
  );
}
