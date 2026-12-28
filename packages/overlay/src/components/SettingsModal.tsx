import {
  type ReactElement,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  useRef,
} from "react";
import {
  DOCK_SLOT_META,
  isStatusSlot,
  type DockSlot,
} from "../dock/dockGeometry.ts";
import { useOverlayPrefsLive } from "../state/overlayPrefs.ts";
import { useOverlayContext } from "../OverlayContext.tsx";
import {
  setAttachToFrame,
  setBarPlacementSlot,
  type LayoutBucket,
  type PlacementTarget,
  resolveLayoutBucket,
  setActivityBarMode,
  setCloseThreadOnSend,
  setDefaultCommentMode,
  setQuickReactions,
  setStaleRunMinutes,
  setStatusVisibility,
  type ActivityBarMode,
  type DefaultCommentMode,
  type StatusVisibility,
} from "../state/overlayPrefs.ts";
import { OverlaySwitch, resolveTablistNextIndex } from "./OverlayControls.tsx";
import {
  SegmentedFieldset,
  SettingsGroup,
  SettingsRow,
  PaneHeader,
  ExtensionTab,
  NotificationsTab,
  ShortcutsTab,
} from "./SettingsTabs.tsx";
import {
  Clock,
  Monitor,
  Moon,
  Plus,
  Smartphone,
  Sun,
  X,
  Bell,
  Keyboard,
  Palette,
  SlidersHorizontal,
} from "lucide-react";
import {
  THEME_PRESETS,
  THEME_PRESET_IDS,
  type ThemeMode,
  type ThemePresetId,
} from "@ryansaxe/pair-protocol";
import { usePopupMenu } from "../hooks/useDomPrimitives.ts";
import {
  type ThemeConfigSync,
  useThemeConfigSync,
} from "../hooks/useOverlayEffects.ts";
import {
  useVisualViewport,
  isCoarsePointer,
  useSurfaceMode,
} from "../viewport.ts";
import { EmojiPickerPopover } from "./MessageReactions.tsx";
import { useSurfaceInteraction } from "../hooks/surfaceDragResize.ts";
import { OverlaySurface, SurfaceHeader } from "./OverlaySurface.tsx";

function isSlotAllowed(
  slotId: DockSlot,
  target: PlacementTarget,
  bucket: LayoutBucket,
): boolean {
  if (bucket === "compact") return slotId === "tc" || slotId === "bc";
  return target === "status" ? isStatusSlot(slotId) : true;
}

const EDGE_SLOTS: ReadonlyArray<{
  readonly slots: readonly DockSlot[];
  readonly groupClass: string;
  readonly buttonClass: string;
}> = [
  {
    slots: ["tl", "tc", "tr"],
    groupClass: "settings-slot-top ov-gap-8",
    buttonClass: "settings-slot-btn is-horiz is-top",
  },
  {
    slots: ["lt", "lm", "lb"],
    groupClass: "settings-slot-rail ov-col ov-gap-6 is-left",
    buttonClass: "settings-slot-btn is-vert",
  },
  {
    slots: ["rt", "rm", "rb"],
    groupClass: "settings-slot-rail ov-col ov-gap-6 is-right",
    buttonClass: "settings-slot-btn is-vert",
  },
  {
    slots: ["bl", "bc", "br"],
    groupClass: "settings-slot-bottom ov-gap-8",
    buttonClass: "settings-slot-btn is-horiz",
  },
];

const BAR_LABELS: Readonly<Record<PlacementTarget, string>> = {
  dock: "Dock",
  status: "Status bar",
};
const BAR_OPTIONS: ReadonlyArray<{
  readonly id: PlacementTarget;
  readonly label: string;
}> = [
  { id: "dock", label: BAR_LABELS.dock },
  { id: "status", label: BAR_LABELS.status },
];

function DockPlacementGroup(props: {
  readonly bucket: LayoutBucket;
}): ReactElement {
  const { bucket } = props;
  const prefs = useOverlayPrefsLive();
  const { config } = useOverlayContext();
  const [target, setTarget] = useState<PlacementTarget>("dock");
  const other: PlacementTarget = target === "dock" ? "status" : "dock";
  const bars = bucket === "compact" ? prefs.compact : prefs.desktop;
  const slotOf = { dock: bars.dockSlot, status: bars.statusSlot };

  const renderSlot = (slot: DockSlot, className: string): ReactElement => {
    const { shortLabel } = DOCK_SLOT_META[slot];
    const isOther = slotOf[other] === slot;
    const label = `${BAR_LABELS[target]} at ${shortLabel}`;
    return (
      <button
        key={slot}
        type="button"
        className={className}
        {...{ [`data-${target}-slot`]: slot }}
        data-other-bar={isOther ? "true" : undefined}
        title={isOther ? `${BAR_LABELS[other]} is here · Click to swap` : label}
        aria-label={
          isOther ? `${label} (currently ${BAR_LABELS[other]})` : label
        }
        aria-pressed={slotOf[target] === slot}
        disabled={!isSlotAllowed(slot, target, bucket)}
        onClick={() => setBarPlacementSlot({ bucket, target, slot })}
      />
    );
  };

  return (
    <div className="settings-placement-group ov-col ov-gap-8">
      <span className="settings-group-label ov-fg-2">Bar placement</span>
      <div className="settings-slot-stage">
        <fieldset
          className="settings-slot-frame"
          aria-label={`${BAR_LABELS[target]} position on viewport edge`}
        >
          <span
            className="settings-slot-preview-lines ov-gap-6"
            aria-hidden="true"
          >
            <span />
            <span />
            <span />
          </span>
          {EDGE_SLOTS.map((edge) => (
            <div key={edge.groupClass} className={edge.groupClass}>
              {edge.slots.map((slot) => renderSlot(slot, edge.buttonClass))}
            </div>
          ))}
        </fieldset>
        <div className="settings-slot-side ov-col ov-min0">
          <SegmentedFieldset
            ariaLabel="Bar to position"
            value={target}
            options={BAR_OPTIONS}
            onSelect={setTarget}
          />
          <div className="settings-slot-meta ov-gap-4">
            {BAR_OPTIONS.map(({ id, label }) => (
              <div
                key={id}
                className="settings-slot-meta-row ov-split ov-fg-3 ov-gap-8"
                data-active={target === id ? "true" : undefined}
              >
                <span>{label}</span>
                <span className="settings-slot-meta-v ov-fg-2">
                  {DOCK_SLOT_META[slotOf[id]].shortLabel}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
      {config.frameSelector && bucket === "desktop" && (
        <SettingsRow
          label="Attach dock to page frame"
          description="Fuse onto the page edge when outer space allows."
        >
          <OverlaySwitch
            label="Attach dock to page frame"
            checked={prefs.desktop.attachToFrame}
            dataAttr={{ "data-attach-frame-toggle": "true" }}
            onChange={setAttachToFrame}
          />
        </SettingsRow>
      )}
    </div>
  );
}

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

function AppearanceTab(props: {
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
      <SettingsGroup label="Color mode">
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
      </SettingsGroup>
      <SettingsGroup label="Theme preset">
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
      </SettingsGroup>
      <DockPlacementGroup bucket={resolveLayoutBucket(width, height)} />
      <SettingsGroup label="Working status">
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
      </SettingsGroup>
      <SettingsGroup label="Activity bar">
        <SegmentedFieldset
          ariaLabel="Activity bar style"
          value={prefs.activityBar}
          options={ACTIVITY_BAR_OPTIONS}
          dataAttrName="data-activity-bar-opt"
          onSelect={setActivityBarMode}
        />
      </SettingsGroup>
      <SettingsGroup label="Default comment mode">
        <SegmentedFieldset
          ariaLabel="Default comment mode"
          value={prefs.defaultCommentMode}
          options={COMMENT_MODE_OPTIONS}
          dataAttrName="data-comment-mode-opt"
          onSelect={setDefaultCommentMode}
        />
        <SettingsRow
          label="Close thread modal on send"
          description="Closes anchored thread popovers right away on send. Inbox stays open."
        >
          <OverlaySwitch
            label="Close thread modal on send"
            checked={prefs.closeThreadOnSend}
            dataAttr={{ "data-close-thread-on-send-toggle": "true" }}
            onChange={setCloseThreadOnSend}
          />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup label="Quick reactions">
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
      </SettingsGroup>
    </>
  );
}

interface SettingsTab {
  readonly id: string;
  readonly label: string;
  readonly shortLabel?: string;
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
    shortLabel: "Alerts",
    icon: <Bell size={14} />,
    pane: <NotificationsTab />,
  },
  {
    id: "shortcuts",
    label: "Shortcuts",
    shortLabel: "Keys",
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
  const { narrow } = useVisualViewport();
  const [picked, setPicked] = useState({ initialTab, tab: initialTab });
  const interaction = useSurfaceInteraction({
    key: "settings",
    surfaceRef: dialogRef,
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
    const buttons = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="tab"]'),
    );
    const focusedIdx =
      e.target instanceof HTMLButtonElement ? buttons.indexOf(e.target) : -1;
    const fromIdx = focusedIdx >= 0 ? focusedIdx : activeIndex;
    const nextIdx = resolveTablistNextIndex(e.key, fromIdx, tabs.length);
    const nextTab = tabs[nextIdx];
    if (!nextTab) return;
    e.preventDefault();
    selectTab(nextTab.id);
    buttons[nextIdx]?.focus();
  };

  return (
    <OverlaySurface
      dialogRef={dialogRef}
      className="settings-modal"
      stageClassName="settings-scrim"
      stageZIndex="var(--z-settings, 2147483032)"
      placement={surfaceMode === "sheet" ? "sheet-top" : "center"}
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
              tabIndex={idx === activeIndex ? 0 : -1}
              className="settings-tab ov-row ov-truncate ov-block ov-fg-2 ov-gap-8"
              aria-selected={idx === activeIndex}
              title={narrow && tab.shortLabel ? tab.label : undefined}
              onClick={() => selectTab(tab.id)}
            >
              <span className="settings-tab-ic ov-glyph" aria-hidden="true">
                {tab.icon}
              </span>
              <span className="settings-tab-lbl ov-truncate">
                {narrow ? (tab.shortLabel ?? tab.label) : tab.label}
              </span>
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
