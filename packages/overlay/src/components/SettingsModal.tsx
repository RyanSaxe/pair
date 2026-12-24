/**
 * Extensible Core Settings modal: Appearance (delegated to
 * SettingsAppearance.tsx), Notifications, Shortcuts, and host-registered
 * extension tabs via `settingsSections`.
 */
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from "react";
import { useRef, useState } from "react";
import { Bell, Keyboard, Palette, SlidersHorizontal } from "lucide-react";
import type {
  DockActionConfig,
  SettingsFieldConfig,
  SettingsSectionConfig,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import { useSurfaceInteraction } from "../hooks/surfaceInteraction.ts";
import {
  useOverlayPrefsSnapshot,
  useThemeConfigSync,
} from "../hooks/useSurfaceLifecycle.ts";
import {
  getDesktopNotifPermission,
  readDesktopNotifEnabled,
  readNotifSoundEnabled,
  requestDesktopNotifPermission,
  writeDesktopNotifEnabled,
  writeNotifSoundEnabled,
  type DesktopNotifPermission,
} from "../state/desktopNotifications.ts";
import { resolveLayoutBucket } from "../state/overlayPrefs.ts";
import { isCoarsePointer, useVisualViewportSelect } from "../viewport.ts";
import { OverlaySwitch, resolveTablistNextIndex } from "./OverlayControls.tsx";
import { OverlaySurface, SurfaceHeader } from "./OverlaySurface.tsx";
import { AppearanceTab } from "./SettingsAppearance.tsx";

const selectViewportKey = (snap: {
  readonly width: number;
  readonly height: number;
}): string => `${Math.round(snap.width)}x${Math.round(snap.height)}`;

const selectSurfaceMode = (snap: {
  readonly surfaceMode: "floating" | "sheet";
}): "floating" | "sheet" => snap.surfaceMode;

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

function NotificationsTab(): ReactElement {
  const [permission, setPermission] = useState<DesktopNotifPermission>(
    getDesktopNotifPermission,
  );
  const [desktopEnabled, setDesktopEnabled] = useState(
    () =>
      readDesktopNotifEnabled() && getDesktopNotifPermission() === "granted",
  );
  const [soundEnabled, setSoundEnabled] = useState(readNotifSoundEnabled);

  const toggleDesktop = (): void => {
    if (permission === "unsupported" || permission === "denied") return;
    if (desktopEnabled || permission === "granted") {
      const next = !desktopEnabled;
      setDesktopEnabled(next);
      writeDesktopNotifEnabled(next);
      return;
    }
    void requestDesktopNotifPermission().then((nextPerm) => {
      setPermission(nextPerm);
      const granted = nextPerm === "granted";
      setDesktopEnabled(granted);
      writeDesktopNotifEnabled(granted);
    });
  };

  let statusNote: string | null = null;
  if (permission === "unsupported") {
    statusNote = "Desktop notifications are not supported in this browser.";
  } else if (permission === "denied") {
    statusNote =
      "Blocked by browser — allow notifications for this site in your browser settings.";
  }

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
          <OverlaySwitch
            label="Desktop notifications"
            checked={desktopEnabled}
            disabled={permission === "unsupported" || permission === "denied"}
            onChange={toggleDesktop}
          />
        </div>
        <div className="settings-row">
          <div className="settings-row-copy">
            <span className="settings-row-label">Notification sound</span>
          </div>
          <OverlaySwitch
            label="Notification sound"
            checked={soundEnabled}
            onChange={(next) => {
              setSoundEnabled(next);
              writeNotifSoundEnabled(next);
            }}
          />
        </div>
      </div>
    </>
  );
}

function buildShortcutGroups(
  dockActions: readonly DockActionConfig[],
  hostOwnsNavigation: boolean,
) {
  const isApple =
    typeof navigator !== "undefined" &&
    /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  const mod = isApple ? "⌘" : "Ctrl";
  const hostItems = dockActions.flatMap((action) => {
    const cleaned = action.shortcut?.trim();
    if (!cleaned) return [];
    const keys = cleaned.includes("+")
      ? cleaned
          .split("+")
          .map((p) => p.trim())
          .filter(Boolean)
      : [cleaned];
    return keys.length > 0 ? [{ label: action.label, keys }] : [];
  });
  const navItems = [
    ...hostItems,
    { label: "Open Command panel (Search & Inbox)", keys: [`${mod}+K`, "/"] },
    { label: "Open Inbox", keys: ["B"] },
    { label: "Switch hub", keys: ["J"] },
    { label: "Next unread item", keys: ["U"] },
    { label: "Next unread on this page", keys: ["Shift", "U"] },
    { label: "Scroll down / up half page", keys: ["Ctrl+D", "Ctrl+U"] },
    ...(hostOwnsNavigation ? [] : [{ label: "Toggle outline", keys: ["O"] }]),
  ];
  return [
    {
      title: "Annotating & comments",
      items: [
        { label: "Pick element to comment", keys: ["C"] },
        { label: "Capture region screenshot", keys: ["S"] },
        { label: "Add general note or ask", keys: ["G"] },
        { label: "Toggle comments drawer", keys: ["M"] },
        { label: "Send feedback / submit reply", keys: [mod, "↵"] },
      ],
    },
    { title: "Navigation & Inbox", items: navItems },
    {
      title: "Dock, status bar & settings",
      items: [
        { label: "Minimize or restore dock", keys: ["H"] },
        { label: "Flip dock orientation (bar / rail)", keys: ["Shift", "O"] },
        { label: "Expand or collapse working run list", keys: ["W"] },
        {
          label: "Minimize or restore working status bar",
          keys: ["Shift", "W"],
        },
        { label: "Open Settings", keys: [",", `${mod}+,`] },
        { label: "Open Keyboard Shortcuts", keys: ["?"] },
        { label: "Close panel or cancel mode", keys: ["Esc"] },
      ],
    },
    {
      title: "Command panel",
      items: [
        { label: "Move between rows", keys: ["↑ / ↓", "Ctrl+J / K"] },
        { label: "Focus reading pane", keys: ["Tab", "Ctrl+L"] },
        { label: "Return to list", keys: ["Shift+Tab", "Ctrl+H"] },
        { label: "Switch tabs", keys: ["[ / ]", "Ctrl+1–4"] },
      ],
    },
  ];
}

function ShortcutsTab(props: {
  readonly dockActions: readonly DockActionConfig[];
  readonly hostOwnsNavigation: boolean;
}): ReactElement {
  const groups = buildShortcutGroups(
    props.dockActions,
    props.hostOwnsNavigation,
  );
  return (
    <>
      <div className="settings-pane-hd">
        <div className="settings-pane-title">Shortcuts</div>
        <div className="settings-pane-desc">
          Press <kbd className="settings-kbd">?</kbd> anytime outside a text
          field to open this list. On mounted apps, app shortcuts take priority
          automatically.
        </div>
      </div>
      {groups.map((group) => (
        <div key={group.title} className="settings-group">
          <div className="settings-group-label">{group.title}</div>
          <div className="settings-kbd-list">
            {group.items.map((item) => {
              const isAlt =
                item.keys.length > 1 &&
                item.keys.some(
                  (k) => k.includes("+") || k.includes("/") || k === "/",
                );
              return (
                <div key={item.label} className="settings-kbd-row">
                  <span className="settings-kbd-label">{item.label}</span>
                  <span className="settings-kbd-group">
                    {item.keys.map((token, idx) => (
                      <span
                        key={token}
                        className={
                          isAlt ? "settings-kbd-alt" : "settings-kbd-chord"
                        }
                      >
                        {idx > 0 && (
                          <span
                            className={
                              isAlt ? "settings-kbd-sep" : "settings-kbd-plus"
                            }
                          >
                            {isAlt ? "or" : "+"}
                          </span>
                        )}
                        <kbd className="settings-kbd">{token}</kbd>
                      </span>
                    ))}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </>
  );
}

function ExtensionFieldControl(props: {
  field: SettingsFieldConfig;
  onChange: (value: unknown) => void;
}): ReactElement {
  const { field } = props;
  if (field.kind === "toggle") {
    return (
      <OverlaySwitch
        label={field.label}
        checked={field.value}
        disabled={field.disabled}
        onChange={props.onChange}
      />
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
    let cls = "btn settings-btn";
    if (field.tone === "accent") cls = "btn primary";
    else if (field.tone === "danger") cls = "btn settings-btn-danger";
    return (
      <button
        type="button"
        className={cls}
        disabled={field.disabled}
        onClick={() => props.onChange(true)}
      >
        {field.actionLabel}
      </button>
    );
  }
  return <span className="settings-info-val">{field.value}</span>;
}

function ExtensionSectionPane(props: {
  readonly section: SettingsSectionConfig;
  readonly onSettingChange: SettingsModalProps["onSettingChange"];
}): ReactElement {
  const { section } = props;
  return (
    <>
      <div className="settings-pane-hd">
        <div className="settings-pane-title">{section.label}</div>
        {section.description && (
          <div className="settings-pane-desc">{section.description}</div>
        )}
      </div>
      <div className="settings-rows">
        {section.fields.map((field) => (
          <div key={field.id} className="settings-row">
            <div className="settings-row-copy">
              <span className="settings-row-label">{field.label}</span>
              {field.description && (
                <span className="settings-row-desc">{field.description}</span>
              )}
            </div>
            <ExtensionFieldControl
              field={field}
              onChange={(value) =>
                props.onSettingChange(section, field.id, value)
              }
            />
          </div>
        ))}
      </div>
    </>
  );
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

function SettingsActivePane(props: {
  readonly currentTabId: string;
  readonly activeExtension: SettingsSectionConfig | undefined;
  readonly modalProps: SettingsModalProps;
  readonly themeSync: ReturnType<typeof useThemeConfigSync>;
  readonly prefs: ReturnType<typeof useOverlayPrefsSnapshot>;
  readonly bucket: ReturnType<typeof resolveLayoutBucket>;
}): ReactElement | null {
  if (props.currentTabId === "appearance") {
    return (
      <AppearanceTab
        themeSync={props.themeSync}
        prefs={props.prefs}
        bucket={props.bucket}
        resolvedTheme={props.modalProps.theme}
        hasFrameSeam={props.modalProps.hasFrameSeam}
      />
    );
  }
  if (props.currentTabId === "notifications") return <NotificationsTab />;
  if (props.currentTabId === "shortcuts") {
    return (
      <ShortcutsTab
        dockActions={props.modalProps.dockActions ?? []}
        hostOwnsNavigation={Boolean(props.modalProps.hostOwnsNavigation)}
      />
    );
  }
  if (!props.activeExtension) return null;
  return (
    <ExtensionSectionPane
      section={props.activeExtension}
      onSettingChange={props.modalProps.onSettingChange}
    />
  );
}

export function SettingsModal(props: SettingsModalProps): ReactElement {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const surfaceMode = useVisualViewportSelect(selectSurfaceMode);
  const vpKey = useVisualViewportSelect(selectViewportKey);
  const prefs = useOverlayPrefsSnapshot();
  const [vwStr, vhStr] = vpKey.split("x");
  const bucket = resolveLayoutBucket(
    Number(vwStr) || undefined,
    Number(vhStr) || undefined,
  );
  const [tabPick, setTabPick] = useState({
    base: props.initialTab,
    tab: props.initialTab ?? "appearance",
  });
  const activeTab =
    tabPick.base === props.initialTab
      ? tabPick.tab
      : (props.initialTab ?? "appearance");
  const selectTab = (next: string): void =>
    setTabPick({ base: props.initialTab, tab: next });

  const interaction = useSurfaceInteraction({
    key: "settings",
    surfaceRef: dialogRef,
    tall: true,
    onCollapse: props.onClose,
  });
  const themeSync = useThemeConfigSync({
    hubBase: props.hubBase,
    hostElement: props.hostElement,
  });

  const currentTabId = resolveSettingsTabId(activeTab, props.sections);
  const activeExtension = props.sections.find((s) => s.id === currentTabId);
  const tabs: ReadonlyArray<{ id: string; label: string; icon: ReactElement }> =
    [
      { id: "appearance", label: "Appearance", icon: <Palette size={14} /> },
      { id: "notifications", label: "Notifications", icon: <Bell size={14} /> },
      { id: "shortcuts", label: "Shortcuts", icon: <Keyboard size={14} /> },
      ...props.sections.map((section) => ({
        id: section.id,
        label: section.label,
        icon: <SlidersHorizontal size={14} />,
      })),
    ];

  const handleRailKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    const nextIdx = resolveTablistNextIndex(
      e.key,
      tabs.findIndex((t) => t.id === currentTabId),
      tabs.length,
    );
    const nextTab = nextIdx >= 0 ? tabs[nextIdx] : undefined;
    if (!nextTab) return;
    e.preventDefault();
    selectTab(nextTab.id);
    e.currentTarget
      .querySelectorAll<HTMLButtonElement>('button[role="tab"]')
      .item(nextIdx)
      ?.focus();
  };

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
      floatingStyle={{ ...interaction.size, outline: "none" }}
      interaction={interaction}
      modalFocus={{
        autoFocus: !isCoarsePointer(),
        focusContainer: true,
        restoreSelector: '[data-act="settings"], [data-act="more"]',
      }}
      onDismiss={props.onClose}
    >
      <SurfaceHeader
        title={<span className="settings-title">Settings</span>}
        closeLabel="Close settings"
        onClose={props.onClose}
      />
      <div className="settings-layout">
        <div
          className="settings-rail"
          role="tablist"
          tabIndex={-1}
          aria-label="Settings categories"
          onKeyDown={handleRailKeyDown}
        >
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              className="settings-tab"
              aria-selected={currentTabId === tab.id}
              onClick={() => selectTab(tab.id)}
            >
              <span className="settings-tab-ic" aria-hidden="true">
                {tab.icon}
              </span>
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
        <div className="settings-pane" role="tabpanel">
          <SettingsActivePane
            currentTabId={currentTabId}
            activeExtension={activeExtension}
            modalProps={props}
            themeSync={themeSync}
            prefs={prefs}
            bucket={bucket}
          />
        </div>
      </div>
    </OverlaySurface>
  );
}
