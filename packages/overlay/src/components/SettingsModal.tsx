/**
 * Extensible Core Settings modal: Appearance (System/Light/Dark mode + all 5
 * real theme presets with live Shadow DOM and document CSS updates),
 * Notifications (real Notification API toggle + localStorage chime toggle),
 * and host-registered extension tabs via settingsSections.
 */
import type { ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import {
  Bell,
  Keyboard,
  Monitor,
  Moon,
  Palette,
  SlidersHorizontal,
  Sun,
} from "lucide-react";
import {
  THEME_PRESETS,
  THEME_PRESET_IDS,
  type ThemeMode,
  type ThemePresetId,
} from "@ryansaxe/pair-protocol";
import type {
  DockActionConfig,
  SettingsFieldConfig,
  SettingsSectionConfig,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import {
  DOCK_SLOT_META,
  isStatusSlot,
  type DockSlot,
  type StatusSlot,
} from "../state/dockSlots.ts";
import {
  readOverlayPrefs,
  resolveLayoutBucket,
  setActivityBarMode,
  setAttachToFrame,
  setBarPlacementSlot,
  setDefaultCommentMode,
  setQuickReactions,
  setStatusVisibility,
  subscribeOverlayPrefs,
  type ActivityBarMode,
  type DefaultCommentMode,
  type LayoutBucket,
  type PlacementTarget,
  type StatusVisibility,
} from "../state/overlayPrefs.ts";
import {
  surfaceSizeKey,
  useDraggableSurface,
} from "../hooks/useDraggableSurface.ts";
import { useResizableSurface } from "../hooks/useResizableSurface.ts";
import { useSheetResize } from "../hooks/useSheetResize.ts";
import {
  applyOverlayThemeToDom,
  parseThemeConfigResponse,
  readInitialOverlayTheme,
} from "../overlayPresentation.ts";
import { isCoarsePointer, useVisualViewportSelect } from "../viewport.ts";
import {
  getDesktopNotifPermission,
  readDesktopNotifEnabled,
  readNotifSoundEnabled,
  requestDesktopNotifPermission,
  writeDesktopNotifEnabled,
  writeNotifSoundEnabled,
  type DesktopNotifPermission,
} from "../state/desktopNotifications.ts";
import { OverlaySurface } from "./OverlaySurface.tsx";
import { QuickReactionsSetting } from "./QuickReactionsSetting.tsx";
import { SettingsShortcutsTab } from "./SettingsShortcutsTab.tsx";
import { StatusVisibilitySetting } from "./StatusVisibilitySetting.tsx";
import { SurfaceHeader } from "./SurfaceHeader.tsx";

const selectViewportKey = (snap: {
  readonly width: number;
  readonly height: number;
}): string => `${Math.round(snap.width)}x${Math.round(snap.height)}`;

const selectSurfaceMode = (snap: {
  readonly surfaceMode: "floating" | "sheet";
}): "floating" | "sheet" => snap.surfaceMode;

const PRESET_DISPLAY_LABELS: Readonly<Record<ThemePresetId, string>> = {
  catppuccin: "Catppuccin",
  warm: "Warm",
  neutral: "Neutral",
  "tokyo-night": "Tokyo Night",
  "rose-pine": "Rosé Pine",
};

export interface SettingsModalProps {
  hubBase: string;
  theme: PageTheme;
  hostElement: HTMLElement;
  sections: readonly SettingsSectionConfig[];
  initialTab?: string;
  dockActions?: readonly DockActionConfig[];
  hostOwnsNavigation?: boolean;
  hasFrameSeam?: boolean;
  onSettingChange: (
    section: SettingsSectionConfig,
    fieldId: string,
    value: unknown,
  ) => void;
  onClose: () => void;
}

const TOP_SLOTS: readonly DockSlot[] = ["tl", "tc", "tr"];
const LEFT_DOCK_SLOTS: readonly DockSlot[] = ["lt", "lm", "lb"];
const RIGHT_DOCK_SLOTS: readonly DockSlot[] = ["rt", "rm", "rb"];
const BOTTOM_DOCK_SLOTS: readonly DockSlot[] = ["bl", "bc", "br"];

const ACTIVITY_BAR_OPTIONS: ReadonlyArray<{
  readonly id: ActivityBarMode;
  readonly label: string;
}> = [
  { id: "sweep", label: "Sweep" },
  { id: "pulse", label: "Pulse" },
  { id: "calm", label: "Calm" },
  { id: "off", label: "Off" },
];

const COMMENT_MODE_OPTIONS: ReadonlyArray<{
  readonly id: DefaultCommentMode;
  readonly label: string;
}> = [
  { id: "note", label: "Note" },
  { id: "ask", label: "Ask" },
];

function isSlotAllowedForTarget(
  slotId: DockSlot,
  target: PlacementTarget,
  bucket: LayoutBucket,
): boolean {
  if (bucket === "compact") return slotId === "tc" || slotId === "bc";
  if (target === "status") return isStatusSlot(slotId);
  return true;
}

function resolveSlotButtonClass(
  orientation: "vertical" | "horizontal",
  isTop: boolean,
): string {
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
    const active = activeSlot === slotId;
    const isOther = otherSlot === slotId;
    const allowed = isSlotAllowedForTarget(slotId, target, props.bucket);
    const shapeClass = resolveSlotButtonClass(meta.orientation, isTop);
    return (
      <button
        key={slotId}
        type="button"
        className={shapeClass}
        data-dock-slot={target === "dock" ? slotId : undefined}
        data-status-slot={target === "status" ? slotId : undefined}
        data-other-bar={isOther ? "true" : undefined}
        title={
          isOther
            ? `${otherLabel} is here · Click to swap`
            : `${targetLabel} at ${meta.shortLabel}`
        }
        aria-label={`${targetLabel} at ${meta.shortLabel}${isOther ? ` (currently ${otherLabel})` : ""}`}
        aria-pressed={active}
        disabled={!allowed}
        onClick={() => props.onSelectSlot(target, slotId)}
      />
    );
  };

  const dockMeta = DOCK_SLOT_META[props.dockSlot];
  const statusMeta = DOCK_SLOT_META[props.statusSlot];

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
          <fieldset
            className="settings-slot-target-seg"
            aria-label="Bar to position"
          >
            <button
              type="button"
              className="settings-slot-target-btn"
              aria-pressed={target === "dock"}
              onClick={() => setTarget("dock")}
            >
              Dock
            </button>
            <button
              type="button"
              className="settings-slot-target-btn"
              aria-pressed={target === "status"}
              onClick={() => setTarget("status")}
            >
              Status bar
            </button>
          </fieldset>
          <div className="settings-slot-meta">
            <div
              className="settings-slot-meta-row"
              data-active={target === "dock" ? "true" : undefined}
            >
              <span className="settings-slot-meta-k">Dock</span>
              <span className="settings-slot-meta-v">
                {dockMeta.shortLabel}
              </span>
            </div>
            <div
              className="settings-slot-meta-row"
              data-active={target === "status" ? "true" : undefined}
            >
              <span className="settings-slot-meta-k">Status bar</span>
              <span className="settings-slot-meta-v">
                {statusMeta.shortLabel}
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
          <button
            type="button"
            role="switch"
            aria-label="Attach dock to page frame"
            aria-checked={props.attachToFrame}
            data-attach-frame-toggle="true"
            className="settings-switch"
            onClick={() => props.onToggleAttachToFrame(!props.attachToFrame)}
          >
            <span className="settings-switch-thumb" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}

function AppearanceTab(props: {
  preset: ThemePresetId;
  mode: ThemeMode;
  bucket: LayoutBucket;
  dockSlot: DockSlot;
  statusSlot: StatusSlot;
  hasFrameSeam?: boolean;
  attachToFrame: boolean;
  desktopStatusVisibility: StatusVisibility;
  compactStatusVisibility: StatusVisibility;
  activityBar: ActivityBarMode;
  defaultCommentMode: DefaultCommentMode;
  quickReactions: readonly string[];
  resolvedTheme: PageTheme;
  saving: boolean;
  error: string | null;
  onSelectMode: (mode: ThemeMode) => void;
  onSelectPreset: (preset: ThemePresetId) => void;
  onSelectSlot: (target: PlacementTarget, slot: DockSlot) => void;
  onToggleAttachToFrame: (enabled: boolean) => void;
  onSelectStatusVisibility: (
    bucket: LayoutBucket,
    value: StatusVisibility,
  ) => void;
  onSelectActivityBar: (mode: ActivityBarMode) => void;
  onSelectCommentMode: (mode: DefaultCommentMode) => void;
  onSelectQuickReactions: (emojis: readonly string[]) => void;
}): ReactElement {
  const modeOptions: ReadonlyArray<{
    id: ThemeMode;
    label: string;
    icon: ReactElement;
  }> = [
    { id: "system", label: "System", icon: <Monitor size={14} /> },
    { id: "light", label: "Light", icon: <Sun size={14} /> },
    { id: "dark", label: "Dark", icon: <Moon size={14} /> },
  ];
  const previewPaletteKey: "light" | "dark" =
    props.mode === "system" ? props.resolvedTheme : props.mode;

  return (
    <>
      <div className="settings-pane-hd">
        <div className="settings-pane-title">Appearance</div>
      </div>

      {props.error && (
        <div className="settings-error" role="alert">
          {props.error}
        </div>
      )}

      <div className="settings-group">
        <span className="settings-group-label">Color mode</span>
        <fieldset
          className="settings-seg"
          aria-label="Color mode"
          data-saving={props.saving ? "true" : undefined}
        >
          {modeOptions.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className="settings-seg-btn"
              data-theme-mode={opt.id}
              aria-pressed={props.mode === opt.id}
              onClick={() => props.onSelectMode(opt.id)}
            >
              {opt.icon}
              <span>{opt.label}</span>
            </button>
          ))}
        </fieldset>
      </div>

      <div className="settings-group">
        <span className="settings-group-label">Theme preset</span>
        <fieldset className="settings-presets" aria-label="Theme preset">
          {THEME_PRESET_IDS.map((id) => {
            const preset = THEME_PRESETS[id];
            const palette = preset[previewPaletteKey];
            const label = PRESET_DISPLAY_LABELS[id];
            return (
              <button
                key={id}
                type="button"
                className="settings-preset-card"
                data-preset={id}
                aria-pressed={props.preset === id}
                onClick={() => props.onSelectPreset(id)}
              >
                <span className="settings-preset-name">{label}</span>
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
        dockSlot={props.dockSlot}
        statusSlot={props.statusSlot}
        bucket={props.bucket}
        hasFrameSeam={props.hasFrameSeam}
        attachToFrame={props.attachToFrame}
        onSelectSlot={props.onSelectSlot}
        onToggleAttachToFrame={props.onToggleAttachToFrame}
      />

      <StatusVisibilitySetting
        desktop={props.desktopStatusVisibility}
        compact={props.compactStatusVisibility}
        onChange={props.onSelectStatusVisibility}
      />

      <div className="settings-group">
        <span className="settings-group-label">Activity bar</span>
        <fieldset className="settings-seg" aria-label="Activity bar style">
          {ACTIVITY_BAR_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className="settings-seg-btn"
              data-activity-bar-opt={opt.id}
              aria-pressed={props.activityBar === opt.id}
              onClick={() => props.onSelectActivityBar(opt.id)}
            >
              <span>{opt.label}</span>
            </button>
          ))}
        </fieldset>
      </div>

      <div className="settings-group">
        <span className="settings-group-label">Default comment mode</span>
        <fieldset className="settings-seg" aria-label="Default comment mode">
          {COMMENT_MODE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className="settings-seg-btn"
              data-comment-mode-opt={opt.id}
              aria-pressed={props.defaultCommentMode === opt.id}
              onClick={() => props.onSelectCommentMode(opt.id)}
            >
              <span>{opt.label}</span>
            </button>
          ))}
        </fieldset>
      </div>

      <QuickReactionsSetting
        quickReactions={props.quickReactions}
        onChange={props.onSelectQuickReactions}
      />
    </>
  );
}

function desktopNotifStatusText(
  permission: DesktopNotifPermission,
): string | null {
  if (permission === "unsupported") {
    return "Desktop notifications are not supported in this browser.";
  }
  if (permission === "denied") {
    return "Blocked by browser — allow notifications for this site in your browser settings.";
  }
  return null;
}

function NotificationsTab(): ReactElement {
  const [permission, setPermission] = useState<DesktopNotifPermission>(
    getDesktopNotifPermission,
  );
  const [desktopEnabled, setDesktopEnabled] = useState<boolean>(
    () =>
      readDesktopNotifEnabled() && getDesktopNotifPermission() === "granted",
  );
  const [soundEnabled, setSoundEnabled] = useState<boolean>(
    readNotifSoundEnabled,
  );

  const toggleDesktop = (): void => {
    if (permission === "unsupported") return;
    if (desktopEnabled) {
      setDesktopEnabled(false);
      writeDesktopNotifEnabled(false);
      return;
    }
    if (permission === "granted") {
      setDesktopEnabled(true);
      writeDesktopNotifEnabled(true);
      return;
    }
    if (permission === "denied") return;
    void requestDesktopNotifPermission().then((nextPerm) => {
      setPermission(nextPerm);
      const granted = nextPerm === "granted";
      setDesktopEnabled(granted);
      writeDesktopNotifEnabled(granted);
    });
  };

  const toggleSound = (): void => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    writeNotifSoundEnabled(next);
  };

  const statusNote = desktopNotifStatusText(permission);
  const desktopDisabled =
    permission === "unsupported" || permission === "denied";

  return (
    <>
      <div className="settings-pane-hd">
        <div className="settings-pane-title">Notifications</div>
        <div className="settings-pane-desc">
          Alerts trigger when an agent replies while this tab is in the
          background.
        </div>
      </div>

      <div className="settings-rows">
        <div className="settings-row">
          <div className="settings-row-copy">
            <span className="settings-row-label">Desktop notifications</span>
            {statusNote && (
              <span className="settings-row-warn">{statusNote}</span>
            )}
          </div>
          <button
            type="button"
            role="switch"
            aria-label="Desktop notifications"
            aria-checked={desktopEnabled}
            disabled={desktopDisabled}
            className="settings-switch"
            onClick={toggleDesktop}
          >
            <span className="settings-switch-thumb" aria-hidden="true" />
          </button>
        </div>

        <div className="settings-row">
          <div className="settings-row-copy">
            <span className="settings-row-label">Notification sound</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-label="Notification sound"
            aria-checked={soundEnabled}
            className="settings-switch"
            onClick={toggleSound}
          >
            <span className="settings-switch-thumb" aria-hidden="true" />
          </button>
        </div>
      </div>
    </>
  );
}

function actionButtonClass(tone?: "neutral" | "accent" | "danger"): string {
  if (tone === "accent") return "btn primary";
  if (tone === "danger") return "btn settings-btn-danger";
  return "btn settings-btn";
}

function ExtensionFieldControl(props: {
  field: SettingsFieldConfig;
  onChange: (value: unknown) => void;
}): ReactElement {
  const { field } = props;
  if (field.kind === "toggle") {
    return (
      <button
        type="button"
        role="switch"
        aria-label={field.label}
        aria-checked={field.value}
        disabled={field.disabled}
        className="settings-switch"
        onClick={() => props.onChange(!field.value)}
      >
        <span className="settings-switch-thumb" aria-hidden="true" />
      </button>
    );
  }
  if (field.kind === "select") {
    return (
      <select
        className="settings-select"
        aria-label={field.label}
        value={field.value}
        disabled={field.disabled}
        onChange={(e) => props.onChange(e.currentTarget.value)}
      >
        {field.options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    );
  }
  if (field.kind === "action") {
    return (
      <button
        type="button"
        className={actionButtonClass(field.tone)}
        disabled={field.disabled}
        onClick={() => props.onChange(true)}
      >
        {field.actionLabel}
      </button>
    );
  }
  return <span className="settings-info-val">{field.value}</span>;
}

function ExtensionSectionTab(props: {
  section: SettingsSectionConfig;
  onSettingChange: (fieldId: string, value: unknown) => void;
}): ReactElement {
  return (
    <>
      <div className="settings-pane-hd">
        <div className="settings-pane-title">{props.section.label}</div>
        {props.section.description && (
          <div className="settings-pane-desc">{props.section.description}</div>
        )}
      </div>
      <div className="settings-rows">
        {props.section.fields.map((field) => (
          <div key={field.id} className="settings-row">
            <div className="settings-row-copy">
              <span className="settings-row-label">{field.label}</span>
              {field.description && (
                <span className="settings-row-desc">{field.description}</span>
              )}
            </div>
            <ExtensionFieldControl
              field={field}
              onChange={(value) => props.onSettingChange(field.id, value)}
            />
          </div>
        ))}
      </div>
    </>
  );
}

function useThemeConfigSync(options: {
  hubBase: string;
  hostElement: HTMLElement;
}): {
  preset: ThemePresetId;
  mode: ThemeMode;
  saving: boolean;
  error: string | null;
  patchTheme: (patch: { preset?: ThemePresetId; mode?: ThemeMode }) => void;
} {
  const { hubBase, hostElement } = options;
  const [themeState, setThemeState] = useState(() =>
    readInitialOverlayTheme(hostElement),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reqSeqRef = useRef(0);
  const lastConfirmedRef = useRef(themeState);
  const configUrl = `${hubBase}/api/config`;

  useEffect(() => {
    let active = true;
    void fetch(configUrl, { headers: { Accept: "application/json" } })
      .then((res) => (res.ok ? res.json() : null))
      .then((raw: unknown) => {
        if (!active || reqSeqRef.current > 0) return;
        const parsed = parseThemeConfigResponse(raw);
        if (parsed) {
          const next = { preset: parsed.preset, mode: parsed.mode };
          lastConfirmedRef.current = next;
          setThemeState(next);
          applyOverlayThemeToDom(parsed, hostElement);
        }
      })
      .catch(() => undefined);
    return (): void => {
      active = false;
    };
  }, [configUrl, hostElement]);

  const patchTheme = (patch: {
    preset?: ThemePresetId;
    mode?: ThemeMode;
  }): void => {
    const seq = ++reqSeqRef.current;
    setError(null);
    setThemeState((prev) => ({
      preset: patch.preset ?? prev.preset,
      mode: patch.mode ?? prev.mode,
    }));
    setSaving(true);
    void fetch(configUrl, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme: patch }),
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const raw: unknown = await res.json();
        if (seq !== reqSeqRef.current) return;
        const parsed = parseThemeConfigResponse(raw);
        if (parsed) {
          const confirmed = { preset: parsed.preset, mode: parsed.mode };
          lastConfirmedRef.current = confirmed;
          setThemeState(confirmed);
          applyOverlayThemeToDom(parsed, hostElement);
        }
      })
      .catch(() => {
        if (seq !== reqSeqRef.current) return;
        setThemeState(lastConfirmedRef.current);
        setError("Could not save appearance settings. Check connection.");
      })
      .finally(() => {
        if (seq === reqSeqRef.current) setSaving(false);
      });
  };

  return {
    preset: themeState.preset,
    mode: themeState.mode,
    saving,
    error,
    patchTheme,
  };
}

function useSettingsOverlayPrefs(): {
  readonly bucket: LayoutBucket;
  readonly dockSlot: DockSlot;
  readonly statusSlot: StatusSlot;
  readonly attachToFrame: boolean;
  readonly desktopStatusVisibility: StatusVisibility;
  readonly compactStatusVisibility: StatusVisibility;
  readonly activityBar: ActivityBarMode;
  readonly defaultCommentMode: DefaultCommentMode;
  readonly quickReactions: readonly string[];
  readonly selectSlot: (target: PlacementTarget, next: DockSlot) => void;
  readonly toggleAttachToFrame: (enabled: boolean) => void;
  readonly selectStatusVisibility: (
    targetBucket: LayoutBucket,
    value: StatusVisibility,
  ) => void;
  readonly selectActivityBar: (mode: ActivityBarMode) => void;
  readonly selectCommentMode: (mode: DefaultCommentMode) => void;
  readonly selectQuickReactions: (emojis: readonly string[]) => void;
} {
  const vpKey = useVisualViewportSelect(selectViewportKey);
  const [prefs, setPrefs] = useState(readOverlayPrefs);
  useEffect(
    () => subscribeOverlayPrefs(() => setPrefs(readOverlayPrefs())),
    [],
  );
  const [vwStr, vhStr] = vpKey.split("x");
  const bucket = resolveLayoutBucket(
    Number(vwStr) || undefined,
    Number(vhStr) || undefined,
  );
  const active = bucket === "compact" ? prefs.compact : prefs.desktop;
  return {
    bucket,
    dockSlot: active.dockSlot,
    statusSlot: active.statusSlot,
    attachToFrame: prefs.desktop.attachToFrame,
    desktopStatusVisibility: prefs.desktop.statusVisibility,
    compactStatusVisibility: prefs.compact.statusVisibility,
    activityBar: prefs.activityBar,
    defaultCommentMode: prefs.defaultCommentMode,
    quickReactions: prefs.quickReactions,
    selectSlot: (target, next) =>
      setPrefs(setBarPlacementSlot({ bucket, target, slot: next })),
    toggleAttachToFrame: (enabled) => setPrefs(setAttachToFrame(enabled)),
    selectStatusVisibility: (targetBucket, value) =>
      setPrefs(setStatusVisibility(targetBucket, value)),
    selectActivityBar: (mode) => setPrefs(setActivityBarMode(mode)),
    selectCommentMode: (mode) => setPrefs(setDefaultCommentMode(mode)),
    selectQuickReactions: (emojis) => setPrefs(setQuickReactions(emojis)),
  };
}

function resolveSettingsTabId(
  tab: string,
  sections: readonly SettingsSectionConfig[],
): string {
  if (tab === "appearance" || tab === "notifications" || tab === "shortcuts") {
    return tab;
  }
  return sections.some((s) => s.id === tab) ? tab : "appearance";
}

export function SettingsModal(props: SettingsModalProps): ReactElement {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const surfaceMode = useVisualViewportSelect(selectSurfaceMode);
  const [tabPick, setTabPick] = useState<{
    readonly base: string | undefined;
    readonly tab: string;
  }>(() => ({ base: props.initialTab, tab: props.initialTab ?? "appearance" }));
  const activeTab =
    tabPick.base === props.initialTab
      ? tabPick.tab
      : (props.initialTab ?? "appearance");
  const selectTab = (next: string): void =>
    setTabPick({ base: props.initialTab, tab: next });
  const overlayPrefs = useSettingsOverlayPrefs();
  const resize = useResizableSurface("settings");
  const drag = useDraggableSurface({
    surfaceRef: dialogRef,
    clampKey: surfaceSizeKey(resize.size),
    pauseClamp: resize.resizing,
  });
  const sheetResize = useSheetResize({
    key: "settings",
    tall: true,
    onCollapse: props.onClose,
  });
  const themeSync = useThemeConfigSync({
    hubBase: props.hubBase,
    hostElement: props.hostElement,
  });

  const currentTabId = resolveSettingsTabId(activeTab, props.sections);
  const activeExtension = props.sections.find((s) => s.id === currentTabId);

  return (
    <OverlaySurface
      dialogRef={dialogRef}
      className="settings-modal"
      stageClassName="settings-scrim"
      stageZIndex="var(--z-settings, 2147483032)"
      placement={surfaceMode === "sheet" ? "sheet-bottom" : "center"}
      scrim="always"
      ariaLabel="Settings"
      ariaModal
      dialogAttrs={{ "data-tray-tall": "true" }}
      floatingStyle={{ ...resize.size, outline: "none" }}
      sheetStyle={sheetResize.style}
      drag={drag}
      resizeShift={resize.shift}
      resizeHandles={resize.handles}
      resizing={resize.resizing || sheetResize.dragging}
      modalFocus={{
        autoFocus: !isCoarsePointer(),
        focusContainer: true,
        restoreSelector: '[data-act="settings"], [data-act="more"]',
      }}
      onDismiss={props.onClose}
    >
      <SurfaceHeader
        className="settings-hd"
        title={<span className="settings-title">Settings</span>}
        closeLabel="Close settings"
        dragHandleProps={drag.handleProps}
        sheetHandle={sheetResize.handle}
        onClose={props.onClose}
      />
      <div className="settings-layout">
        <div
          className="settings-rail"
          role="tablist"
          aria-label="Settings categories"
        >
          <button
            type="button"
            role="tab"
            className="settings-tab"
            aria-selected={currentTabId === "appearance"}
            onClick={() => selectTab("appearance")}
          >
            <span className="settings-tab-ic" aria-hidden="true">
              <Palette size={14} />
            </span>
            <span>Appearance</span>
          </button>
          <button
            type="button"
            role="tab"
            className="settings-tab"
            aria-selected={currentTabId === "notifications"}
            onClick={() => selectTab("notifications")}
          >
            <span className="settings-tab-ic" aria-hidden="true">
              <Bell size={14} />
            </span>
            <span>Notifications</span>
          </button>
          <button
            type="button"
            role="tab"
            className="settings-tab"
            aria-selected={currentTabId === "shortcuts"}
            onClick={() => selectTab("shortcuts")}
          >
            <span className="settings-tab-ic" aria-hidden="true">
              <Keyboard size={14} />
            </span>
            <span>Shortcuts</span>
          </button>
          {props.sections.map((section) => (
            <button
              key={section.id}
              type="button"
              role="tab"
              className="settings-tab"
              aria-selected={currentTabId === section.id}
              onClick={() => selectTab(section.id)}
            >
              <span className="settings-tab-ic" aria-hidden="true">
                <SlidersHorizontal size={14} />
              </span>
              <span>{section.label}</span>
            </button>
          ))}
        </div>

        <div className="settings-pane" role="tabpanel">
          {currentTabId === "appearance" && (
            <AppearanceTab
              preset={themeSync.preset}
              mode={themeSync.mode}
              bucket={overlayPrefs.bucket}
              dockSlot={overlayPrefs.dockSlot}
              statusSlot={overlayPrefs.statusSlot}
              hasFrameSeam={props.hasFrameSeam}
              attachToFrame={overlayPrefs.attachToFrame}
              desktopStatusVisibility={overlayPrefs.desktopStatusVisibility}
              compactStatusVisibility={overlayPrefs.compactStatusVisibility}
              activityBar={overlayPrefs.activityBar}
              defaultCommentMode={overlayPrefs.defaultCommentMode}
              quickReactions={overlayPrefs.quickReactions}
              resolvedTheme={props.theme}
              saving={themeSync.saving}
              error={themeSync.error}
              onSelectMode={(mode) => themeSync.patchTheme({ mode })}
              onSelectPreset={(preset) => themeSync.patchTheme({ preset })}
              onSelectSlot={overlayPrefs.selectSlot}
              onToggleAttachToFrame={overlayPrefs.toggleAttachToFrame}
              onSelectStatusVisibility={overlayPrefs.selectStatusVisibility}
              onSelectActivityBar={overlayPrefs.selectActivityBar}
              onSelectCommentMode={overlayPrefs.selectCommentMode}
              onSelectQuickReactions={overlayPrefs.selectQuickReactions}
            />
          )}
          {currentTabId === "notifications" && <NotificationsTab />}
          {currentTabId === "shortcuts" && (
            <SettingsShortcutsTab
              dockActions={props.dockActions ?? []}
              hostOwnsNavigation={Boolean(props.hostOwnsNavigation)}
            />
          )}
          {activeExtension && (
            <ExtensionSectionTab
              section={activeExtension}
              onSettingChange={(fieldId, value) =>
                props.onSettingChange(activeExtension, fieldId, value)
              }
            />
          )}
        </div>
      </div>
    </OverlaySurface>
  );
}
