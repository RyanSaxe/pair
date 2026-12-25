/**
 * Settings modal: tab rail plus the Appearance, Notifications, Shortcuts, or
 * host-registered (`settingsSections`) tab it selects.
 */
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from "react";
import { useRef, useState } from "react";
import { Bell, Keyboard, Palette, SlidersHorizontal } from "lucide-react";
import { useSurfaceInteraction } from "../hooks/surfaceInteraction.ts";
import { useThemeConfigSync } from "../hooks/useThemeConfigSync.ts";
import { useOverlayContext } from "../OverlayContext.tsx";
import { isCoarsePointer, useSurfaceMode } from "../viewport.ts";
import { resolveTablistNextIndex } from "./OverlayControls.tsx";
import { OverlaySurface, SurfaceHeader } from "./OverlaySurface.tsx";
import { AppearanceTab } from "./SettingsAppearance.tsx";
import {
  ExtensionTab,
  NotificationsTab,
  ShortcutsTab,
} from "./SettingsTabs.tsx";

interface SettingsTab {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactElement;
  readonly pane: ReactElement | null;
}

/** Appearance has no static pane: its theme state outlives tab switches. */
const CORE_TABS: readonly SettingsTab[] = [
  {
    id: "appearance",
    label: "Appearance",
    icon: <Palette size={14} />,
    pane: null,
  },
  {
    id: "notifications",
    label: "Notifications",
    icon: <Bell size={14} />,
    pane: <NotificationsTab />,
  },
  {
    id: "shortcuts",
    label: "Shortcuts",
    icon: <Keyboard size={14} />,
    pane: <ShortcutsTab />,
  },
];

export function SettingsModal(props: {
  readonly initialTab?: string;
}): ReactElement {
  const { initialTab } = props;
  const { actions, dockActions, hostElement, hubBase } = useOverlayContext();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const surfaceMode = useSurfaceMode();
  const [picked, setPicked] = useState({ initialTab, tab: initialTab });
  const interaction = useSurfaceInteraction({
    key: "settings",
    surfaceRef: dialogRef,
    tall: true,
    onCollapse: actions.closeSurface,
  });

  const themeSync = useThemeConfigSync({ hubBase, hostElement });

  const tabs: readonly SettingsTab[] = [
    ...CORE_TABS,
    ...dockActions.settingsSections.map((section) => ({
      id: section.id,
      label: section.label,
      icon: <SlidersHorizontal size={14} />,
      pane: <ExtensionTab key={section.id} section={section} />,
    })),
  ];
  const wantedId = picked.initialTab === initialTab ? picked.tab : initialTab;
  const activeIndex = Math.max(
    0,
    tabs.findIndex((tab) => tab.id === wantedId),
  );
  const selectTab = (tab: string): void => setPicked({ initialTab, tab });

  const handleRailKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    const nextIdx = resolveTablistNextIndex(e.key, activeIndex, tabs.length);
    const nextTab = tabs[nextIdx];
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
      onDismiss={actions.closeSurface}
    >
      <SurfaceHeader
        title={<span className="settings-title">Settings</span>}
        closeLabel="Close settings"
        onClose={actions.closeSurface}
      />
      <div className="settings-layout">
        <div
          className="settings-rail ov-col ov-fixed ov-gap-2"
          role="tablist"
          tabIndex={-1}
          aria-label="Settings categories"
          onKeyDown={handleRailKeyDown}
        >
          {tabs.map((tab, idx) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              className="settings-tab ov-row ov-truncate ov-block ov-fg-2 ov-gap-8"
              aria-selected={idx === activeIndex}
              onClick={() => selectTab(tab.id)}
            >
              <span className="settings-tab-ic ov-glyph" aria-hidden="true">
                {tab.icon}
              </span>
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
        <div className="settings-pane ov-col ov-scroll ov-min0" role="tabpanel">
          {tabs[activeIndex]?.pane ?? <AppearanceTab themeSync={themeSync} />}
        </div>
      </div>
    </OverlaySurface>
  );
}
