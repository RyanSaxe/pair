import { THEME_TOKEN_KEYS, resolveThemePalettes } from "@pair/protocol";
import type { ThemeConfig, ThemeTokens } from "@pair/protocol";

function formatTokenBlock(tokens: ThemeTokens): string {
  return THEME_TOKEN_KEYS.map((key) => `  --${key}: ${tokens[key]};`).join(
    "\n",
  );
}

const STATIC_OVERLAY_CSS = `
:host {
  --sans: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui, sans-serif;
  --mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;
  --ease: cubic-bezier(0.2, 0.8, 0.2, 1);
  --line: color-mix(in srgb, var(--fg) 13%, transparent);
  --line-2: color-mix(in srgb, var(--fg) 22%, transparent);
  --wash: color-mix(in srgb, var(--fg) 6%, transparent);
  --wash-2: color-mix(in srgb, var(--fg) 10%, transparent);
  --accent-soft: color-mix(in srgb, var(--accent) 12%, transparent);
  --shadow-pop: 0 0 0 1px color-mix(in srgb, var(--fg) 10%, transparent),
    0 4px 10px -2px color-mix(in srgb, var(--fg) 10%, transparent),
    0 18px 36px -10px color-mix(in srgb, var(--fg) 22%, transparent);
  --shadow-ink: 0 0 0 1px color-mix(in srgb, var(--fg) 13%, transparent),
    0 2px 6px color-mix(in srgb, var(--fg) 8%, transparent),
    0 12px 26px -8px color-mix(in srgb, var(--fg) 22%, transparent);
  font: 400 13px/1.45 var(--sans);
  color: var(--fg);
  -webkit-font-smoothing: antialiased;
}
:host([data-mode="dark"]) {
  --shadow-pop: 0 0 0 1px color-mix(in srgb, var(--fg) 9%, transparent),
    0 4px 10px -2px rgba(0, 0, 0, 0.35),
    0 20px 40px -10px rgba(0, 0, 0, 0.6);
  --shadow-ink: 0 0 0 1px color-mix(in srgb, var(--fg) 11%, transparent),
    0 12px 28px -8px rgba(0, 0, 0, 0.6);
}
* { box-sizing: border-box; }
button, input, textarea, select { font: inherit; color: inherit; }
button { border: 0; background: none; padding: 0; cursor: pointer; text-align: left; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
[hidden] { display: none !important; }

.pair-root {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 1;
}

.ic { display: inline-grid; place-items: center; width: 16px; height: 16px; flex: none; }
.ic svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }

/* Floating dock zone — Icon-only Comment + single Bell (275px desktop / 283px phone) */
.dock-zone {
  position: fixed;
  left: 50%;
  bottom: 14px;
  transform: translate3d(calc(-50% + var(--dock-x, 0px)), var(--dock-y, 0px), 0);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  pointer-events: none;
  max-width: calc(100vw - 16px);
  transition: transform 0.2s var(--ease);
}
.dock-zone.dragging { transition: none; }
.dock-zone > * { pointer-events: auto; }

.dock {
  --pad: 5px;
  --b: 32px;
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  width: 275px;
  justify-content: space-between;
  padding: var(--pad);
  border-radius: calc(var(--b) / 2 + var(--pad));
  background: var(--ink);
  color: var(--fg);
  box-shadow: var(--shadow-ink);
  user-select: none;
  transition: width 0.2s var(--ease), padding 0.2s var(--ease), transform 0.2s var(--ease);
}
.dock.min {
  --pad: 3px;
  width: auto;
  justify-content: center;
}
.dock.min > :not(.grip) { display: none; }

.db {
  position: relative;
  height: var(--b);
  min-width: var(--b);
  border-radius: calc(var(--b) / 2);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--fg-2);
  font: 500 13px/20px var(--sans);
  white-space: nowrap;
  transition: background 0.15s var(--ease), color 0.15s var(--ease);
}
.db:hover { background: var(--wash); color: var(--fg); }
.db.grip { color: var(--fg-3); cursor: grab; }
.db.grip:active { cursor: grabbing; }
.db.on { background: color-mix(in srgb, var(--accent) 22%, transparent); color: var(--accent); }
.db.send {
  background: var(--accent);
  color: var(--on-accent);
  font-weight: 600;
  padding: 0 11px;
}
.db.send:hover {
  background: color-mix(in srgb, var(--accent) 88%, var(--fg));
  color: var(--on-accent);
}
.dock-sep { width: 1px; height: 16px; background: var(--line); margin: 0 4px 0 2px; flex: none; }

.cnt {
  position: absolute;
  top: -5px;
  right: -5px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 8px;
  display: grid;
  place-items: center;
  background: var(--note);
  color: var(--on-accent);
  font: 700 10px/1 var(--sans);
  box-shadow: 0 0 0 2px var(--ink);
}
:host([data-mode="dark"]) .cnt { color: #1e1e2e; }

.bell-dot {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 2px var(--ink);
}

/* Offline status pill above dock */
.pill {
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 32px;
  max-width: calc(100vw - 16px);
  padding: 4px 5px 4px 12px;
  border-radius: 16px;
  background: var(--ink);
  color: var(--fg);
  box-shadow: var(--shadow-ink);
  font-weight: 500;
  font-size: 12.5px;
  animation: pair-pop-in 0.16s var(--ease);
}
.pill .dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--fg-3); opacity: 0.8; }
.pill .txt { min-width: 0; }
.pill .txt small { color: var(--fg-2); font-size: 12.5px; }
.pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 10px;
  border-radius: 12px;
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
  font-size: 12px;
  white-space: nowrap;
  flex: none;
}
.pill-btn:hover { background: color-mix(in srgb, var(--accent) 20%, transparent); }
.pill-btn .ic, .pill-btn .ic svg { width: 13px; height: 13px; }

/* Solid opaque popovers & modals */
.sheet {
  position: relative;
  width: 384px;
  max-width: calc(100vw - 16px);
  background: var(--raise);
  color: var(--fg);
  border-radius: 14px;
  box-shadow: var(--shadow-pop);
  animation: pair-pop-in 0.16s var(--ease);
  overflow: hidden;
}
.sheet.wide { width: 460px; }
.sheet-h {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px 8px;
}
.sheet-h b { font-size: 14px; font-weight: 620; }
.sheet-p { padding: 0 14px 12px; color: var(--fg-2); margin: 0; font-size: 12.5px; }
.sheet-b { padding: 4px 6px 8px; max-height: 372px; overflow-y: auto; }
.sheet-f {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 8px 14px 14px;
}
.icon-close {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  display: grid;
  place-items: center;
  color: var(--fg-3);
}
.icon-close:hover { background: var(--wash); color: var(--fg); }

.tabs { display: flex; gap: 2px; padding: 0 12px; border-bottom: 1px solid var(--line); }
.tabs button { padding: 7px 8px 9px; font-weight: 550; color: var(--fg-3); position: relative; }
.tabs button[aria-selected="true"] { color: var(--fg); }
.tabs button[aria-selected="true"]::after {
  content: "";
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: -1px;
  height: 2px;
  border-radius: 2px;
  background: var(--accent);
}

.switch { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; color: var(--fg-2); font-weight: 500; }
.switch i { width: 28px; height: 16px; border-radius: 8px; background: var(--line-2); position: relative; transition: background 0.15s var(--ease); }
.switch i::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--raise);
  transition: transform 0.15s var(--ease);
}
.switch[aria-checked="true"] i { background: var(--accent); }
.switch[aria-checked="true"] i::after { transform: translateX(12px); }

.grp { display: flex; align-items: baseline; gap: 8px; padding: 12px 9px 5px; }
.grp b { font: 600 10.5px/1 var(--sans); letter-spacing: 0.06em; text-transform: uppercase; color: var(--fg-2); }
.grp small { font-size: 11.5px; color: var(--fg-3); }

.n-row {
  display: grid;
  grid-template-columns: 7px 1fr auto;
  gap: 2px 10px;
  align-items: baseline;
  width: 100%;
  padding: 8px 9px;
  border-radius: 8px;
}
.n-row:hover { background: var(--wash); }
.n-row .u { width: 7px; height: 7px; border-radius: 50%; background: var(--accent); align-self: center; }
.n-row .u.read { background: none; }
.n-row .t { font-weight: 550; }
.n-row .s { grid-column: 2; color: var(--fg-2); font-size: 12.5px; }
.n-row .go {
  grid-row: 1 / 3;
  grid-column: 3;
  align-self: center;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--accent);
  font-weight: 600;
  font-size: 12px;
}
.n-row .go .ic, .n-row .go .ic svg { width: 13px; height: 13px; }

.calm { padding: 10px 9px; color: var(--fg-2); font-size: 12.5px; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 8px 8px 4px; }
.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 10px;
  border-radius: 13px;
  box-shadow: inset 0 0 0 1px var(--line-2);
  font-weight: 550;
  font-size: 12px;
  color: var(--fg-2);
}
.chip small { font: 500 11px/1 var(--mono); color: var(--fg-3); }
.chip[aria-pressed="true"] {
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 1.5px var(--accent);
  color: var(--accent);
}
.chip[aria-pressed="true"] small { color: var(--accent); }

.badge {
  font: 500 10.5px/1 var(--sans);
  padding: 3px 6px;
  border-radius: 6px;
  background: var(--wash-2);
  color: var(--fg-2);
  white-space: nowrap;
}
.badge.accent { background: var(--accent-soft); color: var(--accent); }
.badge.warn { background: color-mix(in srgb, var(--note) 18%, transparent); color: var(--note); }

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border-radius: 8px;
  font-weight: 550;
  font-size: 12.5px;
  white-space: nowrap;
  box-shadow: inset 0 0 0 1px var(--line-2);
}
.btn:hover { background: var(--wash-2); }
.btn:disabled { opacity: 0.5; cursor: not-allowed; }
.btn.primary { background: var(--accent); color: var(--on-accent); box-shadow: none; font-weight: 600; }
.btn.primary:hover { background: color-mix(in srgb, var(--accent) 88%, var(--fg)); }
.btn.quiet { box-shadow: none; color: var(--fg-2); }
.btn.sm { height: 24px; padding: 0 8px; font-size: 11.5px; border-radius: 6px; }

.field {
  width: 100%;
  border-radius: 9px;
  border: 1px solid var(--line-2);
  background: var(--card);
  color: var(--fg);
  padding: 8px 10px;
  outline: none;
}
.field:focus { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-soft); }
textarea.field { min-height: 74px; resize: vertical; line-height: 1.45; }

.search-head { padding: 10px 12px; border-bottom: 1px solid var(--line); display: flex; align-items: center; gap: 8px; }
.search-input { flex: 1; border: 0; background: transparent; outline: none; font-size: 13.5px; }
.search-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 9px;
  border-radius: 8px;
}
.search-row:hover { background: var(--wash); }
.search-main { flex: 1; min-width: 0; }
.search-title { font-weight: 580; display: flex; align-items: center; gap: 6px; }
.search-snip { font-size: 12px; color: var(--fg-2); margin-top: 2px; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.search-acts { display: flex; align-items: center; gap: 4px; flex: none; }

.intent-list { display: grid; gap: 6px; padding: 0 14px 10px; }
.intent-opt {
  display: grid;
  grid-template-columns: 14px 1fr;
  gap: 2px 10px;
  padding: 9px 11px;
  border-radius: 10px;
  box-shadow: inset 0 0 0 1px var(--line);
  width: 100%;
}
.intent-opt:hover { background: var(--wash); }
.intent-opt[aria-pressed="true"] { background: var(--accent-soft); box-shadow: inset 0 0 0 1.5px var(--accent); }
.intent-radio { width: 14px; height: 14px; border-radius: 50%; box-shadow: inset 0 0 0 1.5px var(--line-2); margin-top: 2px; }
.intent-opt[aria-pressed="true"] .intent-radio { box-shadow: inset 0 0 0 4.5px var(--accent); }
.intent-opt b { font-weight: 600; font-size: 12.5px; }
.intent-opt small { grid-column: 2; font-size: 11.5px; color: var(--fg-2); }

.draft-list { margin: 0 14px 10px; padding: 0; list-style: none; border-radius: 10px; box-shadow: inset 0 0 0 1px var(--line); }
.draft-list li { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 11px; border-top: 1px solid var(--line); font-size: 12.5px; }
.draft-list li:first-child { border-top: 0; }

.upload-zone {
  margin: 0 14px 10px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px dashed var(--line-2);
  background: var(--card);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.upload-zone.dragover { border-color: var(--accent); background: var(--accent-soft); }
.upload-bar { height: 4px; border-radius: 2px; background: var(--wash-2); overflow: hidden; }
.upload-bar > i { display: block; height: 100%; background: var(--accent); transition: width 0.12s var(--ease); }

.quote-box {
  margin: 0 14px 8px;
  padding: 7px 10px;
  border-left: 3px solid var(--note);
  background: var(--card);
  border-radius: 0 8px 8px 0;
  font-size: 12px;
  color: var(--fg-2);
}
.drawing-preview {
  margin: 0 14px 8px;
  padding: 6px;
  border-radius: 9px;
  border: 1px solid var(--line);
  background: var(--card);
  display: flex;
  align-items: center;
  gap: 8px;
}
.drawing-preview img { width: 56px; height: 40px; object-fit: cover; border-radius: 6px; background: var(--page); }

.thread-detail { padding: 8px 14px 12px; display: flex; flex-direction: column; gap: 8px; }
.thread-msg { padding: 8px 10px; border-radius: 9px; background: var(--card); border: 1px solid var(--line); font-size: 12.5px; }
.thread-msg.agent { border-color: color-mix(in srgb, var(--accent) 30%, transparent); }
.thread-msg-meta { font-size: 11px; color: var(--fg-3); margin-bottom: 3px; display: flex; justify-content: space-between; }

pre.handoff {
  margin: 0 14px 14px;
  padding: 11px 12px;
  border-radius: 10px;
  background: var(--wash);
  font: 400 12px/1.55 var(--mono);
  white-space: pre-wrap;
  color: var(--fg);
}

.toast {
  padding: 7px 13px;
  border-radius: 16px;
  background: var(--ink);
  color: var(--fg);
  box-shadow: var(--shadow-ink);
  font-weight: 500;
  font-size: 12.5px;
  animation: pair-pop-in 0.16s var(--ease);
}

/* Loading indicator */
.loading-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  color: var(--fg-2);
  font-size: 12px;
}
.loading-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
  animation: pair-pulse-dot 1.2s ease-in-out infinite;
}

/* Jump-to-anchor highlight ring & hover outline */
.jump-ring {
  position: fixed;
  pointer-events: none;
  border-radius: 8px;
  border: 2px solid var(--accent);
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  animation: pair-jump-pulse 1.2s var(--ease) forwards;
}
.hover-ring {
  position: fixed;
  pointer-events: none;
  border-radius: 6px;
  border: 1.5px dashed color-mix(in srgb, var(--accent) 65%, transparent);
  background: color-mix(in srgb, var(--accent) 6%, transparent);
  transition: transform 0.08s var(--ease), width 0.08s var(--ease), height 0.08s var(--ease);
}

/* Region capture & drawing stage */
.capture-backdrop {
  position: fixed;
  inset: 0;
  pointer-events: auto;
  cursor: crosshair;
  background: color-mix(in srgb, var(--fg) 16%, transparent);
}
.capture-box {
  position: fixed;
  border: 2px solid var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  border-radius: 4px;
  pointer-events: none;
}
.capture-hint {
  position: fixed;
  top: 14px;
  left: 50%;
  transform: translateX(-50%);
  padding: 6px 12px;
  border-radius: 14px;
  background: var(--ink);
  color: var(--fg);
  box-shadow: var(--shadow-ink);
  font-size: 12px;
  font-weight: 550;
  pointer-events: none;
}

.stage-backdrop {
  position: fixed;
  inset: 0;
  pointer-events: auto;
  display: grid;
  place-items: center;
  padding: 16px;
  background: color-mix(in srgb, var(--fg) 32%, transparent);
}
.stage-card {
  width: min(680px, 100%);
  background: var(--raise);
  color: var(--fg);
  border-radius: 14px;
  box-shadow: var(--shadow-pop);
  overflow: hidden;
  animation: pair-pop-in 0.16s var(--ease);
}
.stage-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border-top: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
}
.stage-canvas-wrap {
  padding: 12px;
  background: var(--page);
  display: grid;
  place-items: center;
}
.stage-canvas {
  max-width: 100%;
  height: auto;
  border-radius: 8px;
  background: var(--card);
  box-shadow: 0 0 0 1px var(--line);
  cursor: crosshair;
  touch-action: none;
}

@keyframes pair-pop-in {
  from { opacity: 0; transform: translate3d(0, 6px, 0) scale(0.98); }
  to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
}

@keyframes pair-jump-pulse {
  0% { opacity: 0; transform: scale(0.96); box-shadow: 0 0 0 0 color-mix(in srgb, var(--accent) 45%, transparent); }
  25% { opacity: 1; transform: scale(1); box-shadow: 0 0 0 6px color-mix(in srgb, var(--accent) 20%, transparent); }
  100% { opacity: 0; transform: scale(1.01); box-shadow: 0 0 0 12px transparent; }
}

@keyframes pair-pulse-dot {
  0%, 100% { opacity: 0.35; transform: scale(0.85); }
  50% { opacity: 1; transform: scale(1.1); }
}

@media (max-width: 640px) {
  .dock { --pad: 3px; --b: 34px; width: 283px; }
  .pill .txt small { display: none; }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
  }
}
`;

export function buildOverlayCss(themeConfig?: Partial<ThemeConfig>): string {
  const palettes = resolveThemePalettes(themeConfig);
  const lightVars = `:host, :host([data-mode="light"]) {\n${formatTokenBlock(palettes.light)}\n  color-scheme: light;\n}`;
  const darkVars = `:host([data-mode="dark"]) {\n${formatTokenBlock(palettes.dark)}\n  color-scheme: dark;\n}`;
  const mediaDark = `@media (prefers-color-scheme: dark) {\n  :host(:not([data-mode="light"])) {\n${formatTokenBlock(palettes.dark)}\n    color-scheme: dark;\n  }\n}`;
  return [lightVars, darkVars, mediaDark, STATIC_OVERLAY_CSS].join("\n");
}
