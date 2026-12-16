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
  Monitor,
  Moon,
  Palette,
  SlidersHorizontal,
  Sun,
  X,
} from "lucide-react";
import {
  THEME_PRESETS,
  THEME_PRESET_IDS,
  type ThemeMode,
  type ThemePresetId,
} from "@ryansaxe/pair-protocol";
import type {
  SettingsFieldConfig,
  SettingsSectionConfig,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import {
  composeSurfaceTranslate,
  surfaceSizeKey,
  useDraggableSurface,
} from "../hooks/useDraggableSurface.ts";
import { useModalFocus } from "../hooks/useModalFocus.ts";
import { useResizableSurface } from "../hooks/useResizableSurface.ts";
import { isCoarsePointer } from "../viewport.ts";
import {
  getDesktopNotifPermission,
  readDesktopNotifEnabled,
  readNotifSoundEnabled,
  requestDesktopNotifPermission,
  writeDesktopNotifEnabled,
  writeNotifSoundEnabled,
  type DesktopNotifPermission,
} from "../state/desktopNotifications.ts";
import { ResizeHandles } from "./ResizeHandles.tsx";

const SCRIM_DISMISS_GUARD_MS = 250;
const LIVE_THEME_STYLE_ID = "__pair_live_theme__";
const SHADOW_THEME_STYLE_ID = "__pair_shadow_theme__";

const PRESET_DISPLAY_LABELS: Readonly<Record<ThemePresetId, string>> = {
  catppuccin: "Catppuccin",
  warm: "Warm",
  neutral: "Neutral",
  "tokyo-night": "Tokyo Night",
  "rose-pine": "Rosé Pine",
};

interface ConfigThemePayload {
  preset: ThemePresetId;
  mode: ThemeMode;
  themeCss?: string;
  overlayThemeCss?: string;
}

export interface SettingsModalProps {
  hubBase: string;
  theme: PageTheme;
  hostElement: HTMLElement;
  sections: readonly SettingsSectionConfig[];
  onSettingChange: (
    section: SettingsSectionConfig,
    fieldId: string,
    value: unknown,
  ) => void;
  onClose: () => void;
}

function isThemePresetId(raw: unknown): raw is ThemePresetId {
  return (
    typeof raw === "string" && THEME_PRESET_IDS.some((preset) => preset === raw)
  );
}

function isThemeMode(raw: unknown): raw is ThemeMode {
  return raw === "system" || raw === "light" || raw === "dark";
}

function readInitialThemeState(): { preset: ThemePresetId; mode: ThemeMode } {
  const root =
    typeof document === "undefined" ? null : document.documentElement;
  const rawPreset = root?.getAttribute("data-theme-preset");
  const rawMode = root?.getAttribute("data-theme-mode");
  return {
    preset: isThemePresetId(rawPreset) ? rawPreset : "catppuccin",
    mode: isThemeMode(rawMode) ? rawMode : "system",
  };
}

function asObject(raw: unknown): object | null {
  return typeof raw === "object" && raw !== null ? raw : null;
}

function parseConfigResponse(raw: unknown): ConfigThemePayload | null {
  const root = asObject(raw);
  const config = root ? asObject(Reflect.get(root, "config")) : null;
  const theme = config ? asObject(Reflect.get(config, "theme")) : null;
  if (!root || !theme) return null;
  const rawPreset: unknown = Reflect.get(theme, "preset");
  const rawMode: unknown = Reflect.get(theme, "mode");
  const themeCss: unknown = Reflect.get(root, "themeCss");
  const overlayThemeCss: unknown = Reflect.get(root, "overlayThemeCss");
  return {
    preset: isThemePresetId(rawPreset) ? rawPreset : "catppuccin",
    mode: isThemeMode(rawMode) ? rawMode : "system",
    themeCss: typeof themeCss === "string" ? themeCss : undefined,
    overlayThemeCss:
      typeof overlayThemeCss === "string" ? overlayThemeCss : undefined,
  };
}

function applyLiveThemeToDom(
  payload: ConfigThemePayload,
  hostElement: HTMLElement,
): void {
  const root = document.documentElement;
  root.setAttribute("data-theme-preset", payload.preset);
  root.setAttribute("data-theme-mode", payload.mode);
  if (payload.mode === "light" || payload.mode === "dark") {
    root.setAttribute("data-theme", payload.mode);
  } else {
    root.removeAttribute("data-theme");
  }
  if (payload.themeCss) {
    let liveStyle = document.getElementById(LIVE_THEME_STYLE_ID);
    if (!liveStyle) {
      liveStyle = document.createElement("style");
      liveStyle.id = LIVE_THEME_STYLE_ID;
      (document.head ?? root).append(liveStyle);
    }
    liveStyle.textContent = payload.themeCss;
  }
  if (payload.overlayThemeCss && hostElement.shadowRoot) {
    let shadowStyle = hostElement.shadowRoot.getElementById(
      SHADOW_THEME_STYLE_ID,
    );
    if (!shadowStyle) {
      shadowStyle = document.createElement("style");
      shadowStyle.id = SHADOW_THEME_STYLE_ID;
      hostElement.shadowRoot.append(shadowStyle);
    }
    shadowStyle.textContent = payload.overlayThemeCss;
  }
  window.dispatchEvent(
    new CustomEvent("pair-overlay:theme-changed", {
      detail: { preset: payload.preset, mode: payload.mode },
    }),
  );
}

function AppearanceTab(props: {
  preset: ThemePresetId;
  mode: ThemeMode;
  resolvedTheme: PageTheme;
  saving: boolean;
  error: string | null;
  onSelectMode: (mode: ThemeMode) => void;
  onSelectPreset: (preset: ThemePresetId) => void;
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
        <div className="settings-pane-desc">
          Color mode and theme palette apply immediately across pages and the
          overlay.
        </div>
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
            <span className="settings-row-desc">
              Show a browser notification when a reply arrives in the
              background.
            </span>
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
            <span className="settings-row-desc">
              Play a subtle chime when an agent replies while the tab is hidden.
            </span>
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
  return "btn";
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
  const [themeState, setThemeState] = useState(readInitialThemeState);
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
        const parsed = parseConfigResponse(raw);
        if (parsed) {
          const next = { preset: parsed.preset, mode: parsed.mode };
          lastConfirmedRef.current = next;
          setThemeState(next);
        }
      })
      .catch(() => undefined);
    return (): void => {
      active = false;
    };
  }, [configUrl]);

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
        const parsed = parseConfigResponse(raw);
        if (parsed) {
          const confirmed = { preset: parsed.preset, mode: parsed.mode };
          lastConfirmedRef.current = confirmed;
          setThemeState(confirmed);
          applyLiveThemeToDom(parsed, hostElement);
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

export function SettingsModal(props: SettingsModalProps): ReactElement {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [activeTab, setActiveTab] = useState<string>("appearance");
  const resize = useResizableSurface("settings");
  const drag = useDraggableSurface({
    surfaceRef: dialogRef,
    clampKey: surfaceSizeKey(resize.size),
  });
  const openedAtRef = useModalFocus(dialogRef, {
    autoFocus: !isCoarsePointer(),
    focusContainer: true,
    restoreSelector: '[data-act="settings"], [data-act="more"]',
  });
  const themeSync = useThemeConfigSync({
    hubBase: props.hubBase,
    hostElement: props.hostElement,
  });

  const activeExtension = props.sections.find((s) => s.id === activeTab);
  const currentTabId =
    activeTab === "appearance" ||
    activeTab === "notifications" ||
    activeExtension
      ? activeTab
      : "appearance";

  return (
    <div
      className="settings-scrim"
      onPointerDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (performance.now() - openedAtRef.current < SCRIM_DISMISS_GUARD_MS) {
          return;
        }
        props.onClose();
      }}
    >
      <dialog
        ref={dialogRef}
        open
        className="settings-modal"
        data-dragging={drag.draggingAttr}
        aria-label="Settings"
        tabIndex={-1}
        style={{
          ...resize.size,
          outline: "none",
          translate: composeSurfaceTranslate({
            resize: resize.shift,
            drag: drag.offset,
          }),
        }}
      >
        <div className="settings-hd" {...drag.handleProps}>
          <span className="settings-title">Settings</span>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close settings"
            onClick={props.onClose}
          >
            <X size={15} />
          </button>
        </div>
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
              onClick={() => setActiveTab("appearance")}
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
              onClick={() => setActiveTab("notifications")}
            >
              <span className="settings-tab-ic" aria-hidden="true">
                <Bell size={14} />
              </span>
              <span>Notifications</span>
            </button>
            {props.sections.map((section) => (
              <button
                key={section.id}
                type="button"
                role="tab"
                className="settings-tab"
                aria-selected={currentTabId === section.id}
                onClick={() => setActiveTab(section.id)}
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
                resolvedTheme={props.theme}
                saving={themeSync.saving}
                error={themeSync.error}
                onSelectMode={(mode) => themeSync.patchTheme({ mode })}
                onSelectPreset={(preset) => themeSync.patchTheme({ preset })}
              />
            )}
            {currentTabId === "notifications" && <NotificationsTab />}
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
        <ResizeHandles control={resize.handles} />
      </dialog>
    </div>
  );
}
