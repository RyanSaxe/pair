/**
 * Appearance settings tab: color mode, theme presets, bar placement, working
 * status visibility, stale threshold, activity bar, default comment mode, and
 * quick reaction slots.
 */
import type { ReactElement } from "react";
import { Clock, Monitor, Moon, Plus, Smartphone, Sun, X } from "lucide-react";
import {
  THEME_PRESETS,
  THEME_PRESET_IDS,
  type ThemeMode,
  type ThemePresetId,
} from "@ryansaxe/pair-protocol";
import { useOverlayPrefsLive } from "../dock/dockMachine.ts";
import { usePopupMenu } from "../hooks/useDismiss.ts";
import type { ThemeConfigSync } from "../hooks/useThemeConfigSync.ts";
import { useOverlayContext } from "../OverlayContext.tsx";
import {
  resolveLayoutBucket,
  setActivityBarMode,
  setDefaultCommentMode,
  setQuickReactions,
  setStaleRunMinutes,
  setStatusVisibility,
  type ActivityBarMode,
  type DefaultCommentMode,
  type LayoutBucket,
  type StatusVisibility,
} from "../state/overlayPrefs.ts";
import { useVisualViewport } from "../viewport.ts";
import { EmojiPickerPopover } from "./MessageReactions.tsx";
import { DockPlacementGroup } from "./SettingsDockPlacement.tsx";
import { PaneHeader, SegmentedFieldset } from "./SettingsTabs.tsx";

const PRESET_DISPLAY_LABELS: Readonly<Record<ThemePresetId, string>> = {
  catppuccin: "Catppuccin",
  warm: "Warm",
  neutral: "Neutral",
  "tokyo-night": "Tokyo Night",
  "rose-pine": "Rosé Pine",
};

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
  const { open, rootRef, triggerRef, close, toggle } = usePopupMenu();
  const label = `Quick reaction ${props.slotIndex + 1}`;
  return (
    <div className="settings-qr-slot ov-row" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="settings-qr-btn ov-center ov-fill ov-fg ov-gap-6"
        data-qr-slot={String(props.slotIndex + 1)}
        aria-label={
          props.emoji ? `${label}: ${props.emoji} (change)` : `${label}: none`
        }
        aria-expanded={open}
        onClick={toggle}
      >
        {props.emoji ? (
          <span className="settings-qr-emoji">{props.emoji}</span>
        ) : (
          <span className="settings-qr-empty ov-inline ov-fg-3 ov-gap-5">
            <Plus size={13} aria-hidden="true" />
            <span>None</span>
          </span>
        )}
      </button>
      {props.emoji && (
        <button
          type="button"
          className="settings-qr-clear ov-glyph ov-fg-3"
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

function VisibilityRow(props: {
  readonly icon: ReactElement;
  readonly label: string;
  readonly title?: string;
  readonly children: ReactElement;
}): ReactElement {
  return (
    <div className="settings-vis-row">
      <span
        className="settings-vis-label ov-inline ov-fg-2 ov-gap-6"
        title={props.title}
      >
        {props.icon}
        <span>{props.label}</span>
      </span>
      {props.children}
    </div>
  );
}

function BucketVisibility(props: {
  readonly bucket: LayoutBucket;
  readonly label: string;
}): ReactElement {
  const prefs = useOverlayPrefsLive();
  return (
    <SegmentedFieldset
      ariaLabel={`${props.label} working status visibility`}
      value={prefs[props.bucket].statusVisibility}
      options={VISIBILITY_OPTIONS}
      dataAttrName="data-status-vis-opt"
      extraDataAttrs={{ "data-status-vis-bucket": props.bucket }}
      onSelect={(v) => setStatusVisibility(props.bucket, v)}
    />
  );
}

export function AppearanceTab(props: {
  readonly themeSync: ThemeConfigSync;
}): ReactElement {
  const { themeSync } = props;
  const { theme } = useOverlayContext().state;
  const prefs = useOverlayPrefsLive();
  const { width, height } = useVisualViewport();
  const palette = themeSync.mode === "system" ? theme : themeSync.mode;

  return (
    <>
      <PaneHeader title="Appearance" />
      {themeSync.error && (
        <div className="settings-error ov-fg" role="alert">
          {themeSync.error}
        </div>
      )}
      <div className="ov-col ov-gap-8">
        <span className="settings-group-label ov-fg-2">Color mode</span>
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
      <div className="ov-col ov-gap-8">
        <span className="settings-group-label ov-fg-2">Theme preset</span>
        <fieldset
          className="settings-presets ov-gap-8"
          aria-label="Theme preset"
        >
          {THEME_PRESET_IDS.map((id) => (
            <button
              key={id}
              type="button"
              className="settings-preset-card ov-split ov-min0 ov-gap-8"
              data-preset={id}
              aria-pressed={themeSync.preset === id}
              onClick={() => themeSync.patchTheme({ preset: id })}
            >
              <span className="settings-preset-name ov-truncate ov-min0 ov-fg">
                {PRESET_DISPLAY_LABELS[id]}
              </span>
              <span className="ov-inline ov-fixed ov-gap-4" aria-hidden="true">
                {(["page", "fg", "accent"] as const).map((token) => (
                  <span
                    key={token}
                    className="settings-swatch"
                    style={{ background: THEME_PRESETS[id][palette][token] }}
                  />
                ))}
              </span>
            </button>
          ))}
        </fieldset>
      </div>
      <DockPlacementGroup bucket={resolveLayoutBucket(width, height)} />
      <div className="ov-col ov-gap-8">
        <span className="settings-group-label ov-fg-2">Working status</span>
        <div className="settings-vis-rows">
          <VisibilityRow
            icon={<Monitor size={13} aria-hidden="true" />}
            label="Desktop"
          >
            <BucketVisibility bucket="desktop" label="Desktop" />
          </VisibilityRow>
          <VisibilityRow
            icon={<Smartphone size={13} aria-hidden="true" />}
            label="Mobile"
          >
            <BucketVisibility bucket="compact" label="Mobile" />
          </VisibilityRow>
          <VisibilityRow
            icon={<Clock size={13} aria-hidden="true" />}
            label="Stale"
            title="Flag quiet running agents and show Ping after this duration"
          >
            <SegmentedFieldset
              ariaLabel="Stale run alert threshold"
              value={prefs.staleRunMinutes}
              options={STALE_OPTIONS}
              dataAttrName="data-stale-minutes-opt"
              onSelect={setStaleRunMinutes}
            />
          </VisibilityRow>
        </div>
      </div>
      <div className="ov-col ov-gap-8">
        <span className="settings-group-label ov-fg-2">Activity bar</span>
        <SegmentedFieldset
          ariaLabel="Activity bar style"
          value={prefs.activityBar}
          options={ACTIVITY_BAR_OPTIONS}
          dataAttrName="data-activity-bar-opt"
          onSelect={setActivityBarMode}
        />
      </div>
      <div className="ov-col ov-gap-8">
        <span className="settings-group-label ov-fg-2">
          Default comment mode
        </span>
        <SegmentedFieldset
          ariaLabel="Default comment mode"
          value={prefs.defaultCommentMode}
          options={COMMENT_MODE_OPTIONS}
          dataAttrName="data-comment-mode-opt"
          onSelect={setDefaultCommentMode}
        />
      </div>
      <div className="ov-col ov-gap-8">
        <span className="settings-group-label ov-fg-2">Quick reactions</span>
        <div className="settings-qr-row ov-gap-8">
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
