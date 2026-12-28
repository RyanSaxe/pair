/**
 * Notifications, Shortcuts, and host-registered Settings tabs, plus the pane
 * header and row layout every tab shares.
 */
import { type ReactElement, type ReactNode, useState } from "react";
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
} from "../state/notifications.ts";
import { OverlaySwitch } from "./OverlayControls.tsx";

export function SettingsGroup(props: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className="ov-col ov-gap-8">
      <span className="settings-group-label ov-fg-2">{props.label}</span>
      {props.children}
    </div>
  );
}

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
  readonly title?: string;
  readonly description?: string;
  readonly warning?: string | null;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className="settings-row ov-split">
      <div className="ov-col ov-fill ov-gap-2">
        <span className="settings-row-label ov-fg" title={props.title}>
          {props.label}
        </span>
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

type ShortcutRow = readonly [
  label: string,
  keys: readonly string[],
  sep?: "/" | "or",
];

function formatHostShortcut(shortcut: string, isApple: boolean): string {
  const parts = shortcut
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length <= 1) return parts[0] ?? "";
  if (!isApple) return parts.join("+");
  const glyphs: Readonly<Record<string, string>> = {
    cmd: "⌘",
    meta: "⌘",
    ctrl: "⌃",
    shift: "⇧",
    alt: "⌥",
    opt: "⌥",
  };
  return parts.map((p) => glyphs[p.toLowerCase()] ?? p).join("");
}

function buildShortcutGroups(
  dockActions: readonly DockActionConfig[],
  hostOwnsNavigation: boolean,
): ReadonlyArray<readonly [string, readonly ShortcutRow[]]> {
  const isApple =
    typeof navigator !== "undefined" &&
    /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  const mod = (k: string): string => (isApple ? `⌘${k}` : `Ctrl+${k}`);
  const shift = (k: string): string => (isApple ? `⇧${k}` : `Shift+${k}`);
  const ctrl = (k: string): string => (isApple ? `⌃${k}` : `Ctrl+${k}`);
  const tab = isApple ? "⇥" : "Tab";

  const hostItems: ShortcutRow[] = dockActions.flatMap((a) => {
    const f = formatHostShortcut(a.shortcut?.trim() ?? "", isApple);
    return f ? [[a.label, [f]]] : [];
  });
  const navExtra: ShortcutRow[] = hostOwnsNavigation
    ? []
    : [
        ["Toggle outline", ["O"]],
        ["Previous / next page or revision (in Outline)", ["[", "]"], "/"],
      ];
  return [
    [
      "Annotating & comments",
      [
        ["Pick element to comment", ["C"]],
        ["Capture region screenshot", ["S"]],
        ["Add general note or ask", ["G"]],
        ["Toggle comments drawer", ["M"]],
        ["Send feedback / submit reply", [mod("↵")]],
      ],
    ],
    [
      "Navigation & Inbox",
      [
        ...hostItems,
        ["Open Command panel (Search & Inbox)", [mod("K"), "/"]],
        ["Open Inbox", ["B"]],
        ["Switch hub", ["J"]],
        ["Next unread item", ["U"]],
        ["Next unread on this page", [shift("U")]],
        ["Scroll down / up half page", [ctrl("D"), ctrl("U")], "/"],
        ...navExtra,
      ],
    ],
    [
      "Dock, status bar & settings",
      [
        ["Minimize or restore dock", ["H"]],
        ["Flip dock orientation (bar / rail)", [shift("O")]],
        ["Expand or collapse working run list", ["W"]],
        ["Minimize or restore working status bar", [shift("W")]],
        ["Open Settings", [",", mod(",")]],
        ["Open Keyboard Shortcuts", ["?"]],
        ["Close panel or cancel mode", ["Esc"]],
      ],
    ],
    [
      "Command panel",
      [
        [
          "Move between rows",
          ["↑/↓", `${ctrl("J")}/${ctrl("K")}`, `${ctrl("N")}/${ctrl("P")}`],
        ],
        ["Focus reading pane", [tab, ctrl("L")]],
        ["Return to list", [shift(tab), ctrl("H")]],
        ["Switch tabs", ["[/]", `${ctrl("1")}–4`]],
      ],
    ],
  ];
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
      {groups.map(([title, items]) => (
        <SettingsGroup key={title} label={title}>
          <div className="settings-kbd-list ov-col">
            {items.map(([label, keys, sep = "or"]) => (
              <div key={label} className="settings-kbd-row ov-split ov-fg">
                <span className="ov-min0 ov-fg">{label}</span>
                <span className="settings-kbd-group ov-inline ov-fixed ov-gap-4">
                  {keys.map((token, idx) => (
                    <span key={token} className="settings-kbd-item">
                      {idx > 0 && (
                        <span className="settings-kbd-sep">{sep}</span>
                      )}
                      <kbd className="settings-kbd ov-center ov-nowrap ov-fg">
                        {token}
                      </kbd>
                    </span>
                  ))}
                </span>
              </div>
            ))}
          </div>
        </SettingsGroup>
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
