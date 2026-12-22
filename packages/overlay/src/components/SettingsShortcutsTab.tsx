/**
 * Keyboard shortcuts reference tab rendered inside SettingsModal (also opened
 * directly via the `?` hotkey). Lists built-in overlay bindings alongside any
 * host-registered dockActions that declare a shortcut.
 */
import type { ReactElement } from "react";
import type { DockActionConfig } from "@ryansaxe/pair-protocol/overlay-types";

interface ShortcutItem {
  readonly label: string;
  readonly keys: readonly string[];
}

interface ShortcutGroup {
  readonly title: string;
  readonly items: readonly ShortcutItem[];
}

function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/i.test(
    navigator.platform || navigator.userAgent,
  );
}

function modKey(): string {
  return isApplePlatform() ? "⌘" : "Ctrl";
}

function splitShortcutTokens(raw: string): readonly string[] {
  const cleaned = raw.trim();
  if (!cleaned) return [];
  if (cleaned.includes("+")) {
    return cleaned
      .split("+")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
  }
  return [cleaned];
}

function buildNavigationItems(
  dockActions: readonly DockActionConfig[],
  hostOwnsNavigation: boolean,
  mod: string,
): readonly ShortcutItem[] {
  const hostItems: ShortcutItem[] = [];
  for (const action of dockActions) {
    if (!action.shortcut) continue;
    const keys = splitShortcutTokens(action.shortcut);
    if (keys.length === 0) continue;
    hostItems.push({ label: action.label, keys });
  }
  const builtIn: ShortcutItem[] = [
    { label: "Open Command panel (Search & Inbox)", keys: [`${mod}+K`, "/"] },
    { label: "Open Inbox", keys: ["B"] },
    { label: "Switch hub", keys: ["J"] },
    { label: "Next unread item", keys: ["U"] },
    { label: "Next unread on this page", keys: ["Shift", "U"] },
    { label: "Scroll down / up half page", keys: ["Ctrl+D", "Ctrl+U"] },
  ];
  if (!hostOwnsNavigation) {
    builtIn.push({ label: "Toggle outline", keys: ["O"] });
  }
  return [...hostItems, ...builtIn];
}

function buildShortcutGroups(
  dockActions: readonly DockActionConfig[],
  hostOwnsNavigation: boolean,
): readonly ShortcutGroup[] {
  const mod = modKey();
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
    {
      title: "Navigation & Inbox",
      items: buildNavigationItems(dockActions, hostOwnsNavigation, mod),
    },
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

function renderKeySequence(keys: readonly string[]): ReactElement {
  const isAlternatives = keys.some(
    (k) => k.includes("+") || k.includes("/") || k === "/",
  );
  if (isAlternatives && keys.length > 1) {
    return (
      <span className="settings-kbd-group">
        {keys.map((token, idx) => (
          <span key={token} className="settings-kbd-alt">
            {idx > 0 && <span className="settings-kbd-sep">or</span>}
            <kbd className="settings-kbd">{token}</kbd>
          </span>
        ))}
      </span>
    );
  }
  return (
    <span className="settings-kbd-group">
      {keys.map((token, idx) => (
        <span key={token} className="settings-kbd-chord">
          {idx > 0 && <span className="settings-kbd-plus">+</span>}
          <kbd className="settings-kbd">{token}</kbd>
        </span>
      ))}
    </span>
  );
}

export function SettingsShortcutsTab(props: {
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
            {group.items.map((item) => (
              <div key={item.label} className="settings-kbd-row">
                <span className="settings-kbd-label">{item.label}</span>
                {renderKeySequence(item.keys)}
              </div>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}
