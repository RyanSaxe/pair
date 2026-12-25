/**
 * Notifications, Shortcuts, and host-registered Settings tabs, plus the pane
 * header and row layout every tab shares.
 */
import type { ReactElement, ReactNode } from "react";
import { useState } from "react";
import type {
  DockActionConfig,
  SettingsFieldConfig,
  SettingsSectionConfig,
} from "@ryansaxe/pair-protocol/overlay-types";
import { useOverlayContext } from "../OverlayContext.tsx";
import {
  getDesktopNotifPermission,
  readDesktopNotifEnabled,
  readNotifSoundEnabled,
  requestDesktopNotifPermission,
  writeDesktopNotifEnabled,
  writeNotifSoundEnabled,
} from "../state/desktopNotifications.ts";
import { OverlaySwitch } from "./OverlayControls.tsx";

export function PaneHeader(props: {
  readonly title: string;
  readonly children?: ReactNode;
}): ReactElement {
  return (
    <div className="settings-pane-hd ov-col">
      <div className="settings-pane-title ov-fg">{props.title}</div>
      {props.children && (
        <div className="settings-pane-desc ov-fg-3">{props.children}</div>
      )}
    </div>
  );
}

export function SettingsRow(props: {
  readonly label: string;
  readonly description?: string;
  readonly warning?: string | null;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className="settings-row ov-split">
      <div className="ov-col ov-fill ov-gap-2">
        <span className="settings-row-label ov-fg">{props.label}</span>
        {props.description && (
          <span className="settings-row-desc ov-fg-3">{props.description}</span>
        )}
        {props.warning && (
          <span className="settings-row-warn">{props.warning}</span>
        )}
      </div>
      {props.children}
    </div>
  );
}

export function SegmentedFieldset<T extends string | number>(props: {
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
      className="settings-seg ov-gap-4"
      aria-label={props.ariaLabel}
      data-saving={props.saving ? "true" : undefined}
    >
      {props.options.map((opt) => (
        <button
          key={String(opt.id)}
          type="button"
          className="settings-seg-btn ov-center ov-min0 ov-nowrap ov-fg-2 ov-gap-5"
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

export function NotificationsTab(): ReactElement {
  const [permission, setPermission] = useState(getDesktopNotifPermission);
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
      <PaneHeader title="Notifications">
        Alerts trigger when an agent replies while this tab is in the
        background.
      </PaneHeader>
      <div className="settings-rows">
        <SettingsRow label="Desktop notifications" warning={statusNote}>
          <OverlaySwitch
            label="Desktop notifications"
            checked={desktopEnabled}
            disabled={statusNote !== null}
            onChange={toggleDesktop}
          />
        </SettingsRow>
        <SettingsRow label="Notification sound">
          <OverlaySwitch
            label="Notification sound"
            checked={soundEnabled}
            onChange={(next) => {
              setSoundEnabled(next);
              writeNotifSoundEnabled(next);
            }}
          />
        </SettingsRow>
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
    const shortcut = action.shortcut?.trim() ?? "";
    const chord = shortcut.split("+").map((p) => p.trim());
    const keys = chord.every(Boolean) ? chord : [shortcut].filter(Boolean);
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

/** Keys listed as separate shortcuts read "a or b"; plain keys form a chord. */
const isAlternatives = (keys: readonly string[]): boolean =>
  keys.length > 1 && keys.some((k) => k.includes("+") || k.includes("/"));

function KeyGroup(props: { readonly keys: readonly string[] }): ReactElement {
  const isAlt = isAlternatives(props.keys);
  return (
    <span className="settings-kbd-group ov-inline ov-fixed ov-gap-4">
      {props.keys.map((token, idx) => (
        <span
          key={token}
          className={isAlt ? "settings-kbd-alt" : "settings-kbd-chord"}
        >
          {idx > 0 && (
            <span className={isAlt ? "settings-kbd-sep" : "settings-kbd-plus"}>
              {isAlt ? "or" : "+"}
            </span>
          )}
          <kbd className="settings-kbd ov-center ov-nowrap ov-fg">{token}</kbd>
        </span>
      ))}
    </span>
  );
}

export function ShortcutsTab(): ReactElement {
  const { config, dockActions } = useOverlayContext();
  const groups = buildShortcutGroups(
    dockActions.actions,
    config.hostOwnsNavigation === true,
  );
  return (
    <>
      <PaneHeader title="Shortcuts">
        Press <kbd className="settings-kbd ov-center ov-nowrap ov-fg">?</kbd>{" "}
        anytime outside a text field to open this list. On mounted apps, app
        shortcuts take priority automatically.
      </PaneHeader>
      {groups.map((group) => (
        <div key={group.title} className="ov-col ov-gap-8">
          <div className="settings-group-label ov-fg-2">{group.title}</div>
          <div className="settings-kbd-list ov-col">
            {group.items.map((item) => (
              <div key={item.label} className="settings-kbd-row ov-split ov-fg">
                <span className="ov-min0 ov-fg">{item.label}</span>
                <KeyGroup keys={item.keys} />
              </div>
            ))}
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
        className="settings-select ov-fixed ov-fg"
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
  return (
    <span className="settings-info-val ov-fixed ov-fg-2">{field.value}</span>
  );
}

export function ExtensionTab(props: {
  readonly section: SettingsSectionConfig;
}): ReactElement {
  const { section } = props;
  const { dockActions } = useOverlayContext();
  return (
    <>
      <PaneHeader title={section.label}>{section.description}</PaneHeader>
      <div className="settings-rows">
        {section.fields.map((field) => (
          <SettingsRow
            key={field.id}
            label={field.label}
            description={field.description}
          >
            <ExtensionFieldControl
              field={field}
              onChange={(value) =>
                dockActions.triggerSettingChange(section, field.id, value)
              }
            />
          </SettingsRow>
        ))}
      </div>
    </>
  );
}
