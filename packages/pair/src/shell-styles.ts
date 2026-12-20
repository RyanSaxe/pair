import {
  THEME_TOKEN_KEYS,
  formatThemeCss,
  resolveThemePalettes,
} from "@ryansaxe/pair-protocol";
import type { ThemeConfig, ThemeTokens } from "@ryansaxe/pair-protocol";

function formatTokenBlock(tokens: ThemeTokens): string {
  return THEME_TOKEN_KEYS.map((key) => `  --${key}: ${tokens[key]};`).join(
    "\n",
  );
}

const DERIVED_LIGHT_VARS = `
  --line: color-mix(in srgb, var(--fg) 10%, transparent);
  --line-2: color-mix(in srgb, var(--fg) 18%, transparent);
  --wash: color-mix(in srgb, var(--fg) 5%, transparent);
  --wash-2: color-mix(in srgb, var(--fg) 9%, transparent);
  --accent-soft: color-mix(in srgb, var(--accent) 12%, transparent);
  --shadow-pop: 0 12px 32px rgba(20, 22, 34, 0.14), 0 0 0 1px var(--line);
  --shadow-ink: 0 6px 20px rgba(20, 22, 34, 0.14), 0 0 0 1px var(--line);
  --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  --mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;
  --ease: cubic-bezier(0.22, 1, 0.36, 1);
  --pk-bg: var(--page);
  --pk-surface: var(--raise);
  --pk-surface-2: var(--wash);
  --pk-fg: var(--fg);
  --pk-muted: var(--fg-2);
  --pk-border: var(--line);
  --pk-border-strong: var(--line-2);
  --pk-accent: var(--accent);
  --pk-accent-fg: var(--on-accent);
  --pk-accent-soft: var(--accent-soft);
  --pk-ok: var(--ok);
  --pk-warn: var(--note);
  --pk-danger: var(--red);
  --pk-radius: 12px;
  --pk-radius-sm: 8px;
  --background: var(--page);
  --foreground: var(--fg);
  --card-foreground: var(--fg);
  --popover: var(--raise);
  --popover-foreground: var(--fg);
  --primary: var(--accent);
  --primary-foreground: var(--on-accent);
  --secondary: var(--wash);
  --secondary-foreground: var(--fg);
  --muted: var(--wash);
  --muted-foreground: var(--fg-2);
  --border: var(--line);
  --input: var(--line-2);
  --ring: var(--accent);
  --destructive: var(--red);
  --destructive-foreground: var(--on-accent);
  --radius: 8px;
`.trim();

const DERIVED_DARK_VARS = `
  --shadow-pop: 0 16px 38px rgba(0, 0, 0, 0.45), 0 0 0 1px var(--line);
  --shadow-ink: 0 8px 24px rgba(0, 0, 0, 0.45), 0 0 0 1px var(--line);
`.trim();

import { PAIR_SHELL_RESPONSIVE_CSS } from "./shell-styles-responsive.ts";

export function buildPairThemeCss(theme?: Partial<ThemeConfig>): string {
  const palettes = resolveThemePalettes(theme);
  const coreCss = formatThemeCss(theme, {
    lightSelector: ':where(:root), :where(:root[data-theme="light"])',
    darkSelector: ':where(:root[data-theme="dark"])',
  });
  const systemDarkTokens = `@media (prefers-color-scheme: dark) {\n  :where(:root:not([data-theme="light"])) {\n${formatTokenBlock(palettes.dark)}\n  }\n}`;
  const derivedCss = [
    `:root {\n  color-scheme: light dark;\n  ${DERIVED_LIGHT_VARS}\n}`,
    `:root[data-theme="light"] {\n  color-scheme: light;\n}`,
    `:root[data-theme="dark"] {\n  color-scheme: dark;\n  ${DERIVED_DARK_VARS}\n}`,
    `@media (prefers-color-scheme: dark) {\n  :root:not([data-theme="light"]) {\n    color-scheme: dark;\n  ${DERIVED_DARK_VARS}\n  }\n}`,
  ].join("\n");
  return `@layer theme, base, components, utilities;\n${coreCss}\n${systemDarkTokens}\n${derivedCss}`;
}

export const PAIR_SHELL_CSS = `
@layer theme, base, components, utilities;
@layer components {
:root {
  --page-width: 1160px;
  --page-left: max(0px, calc((100vw - var(--page-width)) / 2));
  --sidebar-saved: 224px;
  --sidebar-width: var(--sidebar-saved);
}
@supports (margin-left: round(down, 1px, 1px)) {
  :root {
    --page-left: round(
      down,
      max(0px, calc((100vw - var(--page-width)) / 2)),
      1px
    );
  }
}
@media (max-width: 1160px), (pointer: coarse) and (max-height: 500px) {
  :root {
    --sidebar-width: 224px;
  }
}
html {
  overflow-x: clip;
  scrollbar-width: thin;
  scrollbar-color: var(--line-2) transparent;
}
html, body {
  min-height: 100%;
  margin: 0;
}
body.pair-shell-body {
  font: 400 13.5px/1.5 var(--sans);
  color: var(--fg);
  background: var(--page);
  -webkit-font-smoothing: antialiased;
  overflow-x: clip;
}
@media (max-width: 1160px), (pointer: coarse) and (max-height: 500px) {
  html,
  body.pair-shell-body {
    background: var(--card);
  }
}
.pair-shell-body [hidden] {
  display: none !important;
}
:where(.pair-shell-body button, .pair-shell-body a) {
  touch-action: manipulation;
}
:where(.pair-rail button, .pair-pop button) {
  font: inherit;
  border: 0;
  background: none;
  color: inherit;
  cursor: pointer;
}
.pair-ic {
  display: inline-grid;
  place-items: center;
  width: 16px;
  height: 16px;
  flex: none;
}
.pair-ic svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.75;
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* Bounded centered frame on desktop (native window document scroll) */
.pair-app {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 100dvh;
  width: 100%;
  max-width: var(--page-width, 1160px);
  margin: 0 auto;
  border-left: 1px solid var(--line);
  border-right: 1px solid var(--line);
  background: var(--card);
  box-sizing: border-box;
}
@supports (margin-left: round(down, 1px, 1px)) {
  .pair-app {
    margin-left: var(--page-left);
  }
}
.pair-app-body {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  overflow-x: clip;
}

/* Draggable edge grips (desktop >= 1161px, viewport-pinned) */
.pair-grip {
  display: none;
  position: fixed;
  top: 0;
  bottom: 0;
  width: 13px;
  z-index: 35;
  cursor: ew-resize;
  touch-action: none;
  --grip-color: var(--line-2);
  --grip-height: 24px;
  --band-top: calc(50% - 17px);
  --band-bottom: calc(50% + 17px);
}
@media (min-width: 1161px) and (pointer: fine) {
  .pair-grip {
    display: block;
  }
}
:root[data-sidebar="closed"] .pair-grip.side {
  display: none;
}
.pair-grip.left {
  left: calc(var(--page-left) - 7px);
  clip-path: polygon(
    0 0,
    7px 0,
    7px var(--band-top),
    100% var(--band-top),
    100% var(--band-bottom),
    7px var(--band-bottom),
    7px 100%,
    0 100%
  );
}
.pair-grip.right,
.pair-grip.side {
  clip-path: polygon(
    6px 0,
    100% 0,
    100% 100%,
    6px 100%,
    6px var(--band-bottom),
    0 var(--band-bottom),
    0 var(--band-top),
    6px var(--band-top)
  );
}
.pair-grip.right {
  left: calc(var(--page-left) + min(100vw, var(--page-width, 1160px)) - 6px);
}
.pair-grip.side {
  left: calc(var(--page-left) + var(--sidebar-width) - 7px);
}
.pair-grip::after {
  content: "";
  position: absolute;
  top: calc(50% - var(--grip-height) / 2);
  width: 3px;
  height: var(--grip-height);
  background: var(--grip-color);
  opacity: 0;
  transition: opacity 0.14s ease;
}
.pair-grip.left::after {
  left: 3px;
  border-radius: 3px 0 0 3px;
}
.pair-grip.right::after,
.pair-grip.side::after {
  left: 7px;
  border-radius: 0 3px 3px 0;
}
.pair-grip:hover,
.pair-grip:focus-visible {
  --grip-color: var(--fg-3);
}
.pair-grip:hover::after,
.pair-grip:focus-visible::after,
.pair-grip.active::after {
  opacity: 1;
}
.pair-grip.active {
  --grip-color: var(--accent);
}
.pair-grip.active::before {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 6px;
  width: 1px;
  background: var(--accent);
}
:root[data-page-full] .pair-grip.left {
  left: -1px;
  clip-path: inset(var(--band-top) 0);
}
:root[data-page-full] .pair-grip.right {
  left: auto;
  right: -1px;
  clip-path: inset(var(--band-top) 0);
}
:root[data-page-full] .pair-grip.left::after {
  left: 1px;
  border-radius: 0 3px 3px 0;
}
:root[data-page-full] .pair-grip.right::after {
  left: 9px;
  border-radius: 3px 0 0 3px;
}
:root[data-page-full] .pair-grip.left.active::before {
  left: 0;
}
:root[data-page-full] .pair-grip.right.active::before {
  left: 12px;
}
:root[data-edge-drag] .pair-grip.active {
  clip-path: none;
}
:root[data-edge-drag] {
  cursor: ew-resize;
}
:root[data-edge-drag] * {
  user-select: none;
}
:root[data-edge-drag] iframe {
  pointer-events: none;
}
:root[data-edge-drag="side"] .pair-rail {
  transition: none;
}

/* Quiet Left Rail: sticky desktop rail, zero rail bell, zero UI theme picker */
.pair-rail {
  width: var(--sidebar-width);
  flex: none;
  display: flex;
  flex-direction: column;
  background: var(--card);
  border-right: 1px solid var(--line);
  box-sizing: border-box;
  position: sticky;
  top: 0;
  align-self: flex-start;
  height: 100dvh;
  z-index: 30;
  transition: margin-left 0.24s var(--ease);
}
:where(:root[data-sidebar="closed"]) .pair-rail {
  margin-left: calc(-1 * var(--sidebar-width));
  visibility: hidden;
  transition:
    margin-left 0.24s var(--ease),
    visibility 0s 0.24s;
}
:root[data-resizing] .pair-rail,
:root[data-resizing] .pair-scrim {
  transition: none !important;
}
.pair-rail-top {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 10px 8px 6px;
  position: relative;
}
.pair-ses-btn {
  flex: 1;
  min-width: 0;
  display: grid;
  grid-template-columns: 8px 1fr 16px;
  align-items: center;
  gap: 0 9px;
  padding: 7px 8px;
  border-radius: 8px;
  color: inherit;
  text-align: left;
}
.pair-ses-btn:hover,
.pair-round-btn:hover,
.pair-nav-item:hover {
  background: var(--wash);
}
.pair-ses-name {
  font-weight: 600;
  font-size: 13.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pair-ses-btn .pair-ic {
  color: var(--fg-3);
}
.pair-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
  background: var(--fg-3);
  opacity: 0.55;
}
.pair-dot.live {
  background: var(--ok);
  opacity: 1;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 18%, transparent);
}
.pair-round-wrap {
  padding: 0 8px 8px;
  position: relative;
}
.pair-round-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 8px;
  color: var(--fg-2);
  font-weight: 500;
}
.pair-round-btn.is-snapshot {
  background: var(--accent-soft);
  color: var(--accent);
}
.pair-round-btn.is-snapshot:hover {
  background: color-mix(in srgb, var(--accent) 18%, transparent);
}
.pair-round-text {
  display: flex;
  align-items: baseline;
  min-width: 0;
  overflow: hidden;
}
.pair-round-btn .pair-ic {
  color: var(--fg-3);
}
.pair-round-btn.is-snapshot .pair-ic {
  color: var(--accent);
}
.pair-round-btn small {
  font-size: 11.5px;
  font-weight: 400;
  color: var(--fg-3);
  margin-left: 6px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pair-round-btn.is-snapshot small {
  color: color-mix(in srgb, var(--accent) 78%, var(--fg-2));
}
.pair-snapshot-badge {
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  color: var(--accent);
  margin-left: auto;
  flex: none;
}
.pair-rail-label {
  font: 600 10.5px/1 var(--sans);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--fg-3);
  padding: 10px 16px 6px;
}
.pair-nav {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.pair-nav-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border-radius: 8px;
  color: var(--fg-2);
  font-weight: 500;
  text-decoration: none;
  position: relative;
  box-sizing: border-box;
}
.pair-nav-item span:first-child {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pair-nav-item[aria-current="page"] {
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}
.pair-nav-sep {
  height: 1px;
  background: var(--line);
  margin: 8px 8px;
  flex: none;
}
.pair-new-tag {
  flex: none;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font: 600 10.5px/16px var(--sans);
  letter-spacing: 0.02em;
}
.pair-nav-item.is-pending > span:first-child {
  opacity: 0.55;
}

/* Concept A Outline multi-version page rows & inline version timeline */
.pair-nav-group {
  display: flex;
  flex-direction: column;
}
.pair-nav-row {
  display: flex;
  align-items: center;
  border-radius: 8px;
  min-width: 0;
}
@media (hover: hover) {
  .pair-nav-row:hover {
    background: var(--wash);
  }
}
.pair-nav-row.is-current {
  background: var(--accent-soft);
}
.pair-nav-row .pair-nav-item {
  flex: 1;
  min-width: 0;
  width: auto;
  background: none;
}
.pair-nav-row .pair-nav-item:hover {
  background: none;
}
.pair-nav-row .pair-nav-item[aria-current="page"] {
  background: none;
  color: var(--accent);
  font-weight: 600;
}
.pair-nav-ver {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: none;
  min-height: 32px;
  padding: 0 7px 0 8px;
  border-radius: 8px;
  color: var(--fg-2);
  font: 500 12px/1 var(--sans);
  font-variant-numeric: tabular-nums;
}
.pair-nav-ver:hover {
  color: var(--fg);
  background: var(--wash-2);
}
.pair-nav-ver:focus-visible,
.pair-nav-ver-link:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.pair-nav-ver .pair-ic {
  width: 13px;
  height: 13px;
  color: var(--fg-3);
}
.pair-nav-ver .pair-ic svg {
  width: 13px;
  height: 13px;
  transition: transform 0.16s var(--ease);
}
.pair-nav-ver[aria-expanded="true"] .pair-ic svg {
  transform: rotate(180deg);
}
.pair-nav-ver.is-past {
  color: #8a5400;
}
.pair-nav-ver.is-past .pair-ic {
  color: currentColor;
}
:root[data-theme="dark"] .pair-nav-ver.is-past {
  color: var(--note);
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) .pair-nav-ver.is-past {
    color: var(--note);
  }
}
.pair-nav-vers {
  list-style: none;
  margin: 0;
  padding: 4px 0 8px;
  position: relative;
}
.pair-nav-vers li {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  margin-left: 2px;
  border-radius: 8px;
}
.pair-nav-vers li::before {
  content: "";
  position: absolute;
  left: 9px;
  top: 13px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--card);
  box-shadow: inset 0 0 0 1.5px var(--fg-3);
  pointer-events: none;
  z-index: 1;
}
.pair-nav-vers li:not(:last-child)::after {
  content: "";
  position: absolute;
  left: 12px;
  top: 23px;
  bottom: -10px;
  width: 1px;
  background: var(--line-2);
  pointer-events: none;
}
.pair-nav-vers li.is-current::before {
  background: var(--accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent);
}
@media (hover: hover) {
  .pair-nav-vers li:hover {
    background: var(--wash);
  }
}
.pair-nav-ver-link {
  flex: 1 1 100%;
  min-width: 0;
  padding: 5px 8px 5px 25px;
  border-radius: 8px;
  text-decoration: none;
  color: var(--fg-2);
  font-size: 12.5px;
  line-height: 18px;
  box-sizing: border-box;
}
.pair-nav-ver-title {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  color: var(--fg-2);
  text-wrap: pretty;
}
.pair-nav-ver-name {
  min-width: 0;
}
.pair-nav-ver-time {
  flex: none;
  margin-left: auto;
  font-size: 11px;
  line-height: 16px;
  font-weight: 400;
  color: var(--fg-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.pair-nav-ver-title b {
  color: var(--fg);
  font-weight: 600;
  margin-right: 2px;
  font-variant-numeric: tabular-nums;
}
.pair-nav-vers li.is-current .pair-nav-ver-title {
  color: var(--fg);
}
.pair-nav-ver-sub {
  display: block;
  font-size: 11.5px;
  line-height: 16px;
  color: var(--fg-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Popovers */
.pair-pop {
  position: absolute;
  z-index: 60;
  background: var(--raise);
  border-radius: 12px;
  box-shadow: var(--shadow-pop);
  padding: 6px;
  animation: pair-pop-in 0.16s var(--ease);
}
@keyframes pair-pop-in {
  from { opacity: 0; transform: translateY(4px); }
}
.pair-pop-h {
  font: 600 10.5px/1 var(--sans);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--fg-3);
  padding: 9px 9px 6px;
}
.pair-pop-sep {
  height: 1px;
  background: var(--line);
  margin: 6px 4px;
}
.pair-pop-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 9px;
  border-radius: 8px;
  text-decoration: none;
  color: inherit;
  box-sizing: border-box;
}
a.pair-pop-row:hover,
button.pair-pop-row:hover {
  background: var(--wash);
}
.pair-pop-row .pair-grow {
  flex: 1;
  min-width: 0;
}
.pair-pop-row .pair-t {
  font-weight: 550;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pair-pop-row .pair-s {
  font-size: 12px;
  color: var(--fg-2);
}
.pair-pop-row .pair-ic.chk {
  color: var(--accent);
}
.pair-pop-latest .pair-t {
  color: var(--accent);
  font-weight: 600;
}
.pair-pop-export {
  color: var(--fg-2);
}
.pair-pop-export .pair-ic {
  color: var(--fg-3);
}
#pairSessionPop {
  top: 48px;
  left: 8px;
  width: 284px;
  max-width: calc(100vw - 16px);
  max-height: 70vh;
  overflow-y: auto;
}
#pairRoundPop {
  top: 36px;
  left: 8px;
  right: 8px;
  max-height: 60vh;
  overflow-y: auto;
}

/* Theme-matched thin scrollbars (pair 0.6.3) */
.pair-scroll,
.pair-nav,
.pair-pop {
  scrollbar-width: thin;
  scrollbar-color: var(--line-2) transparent;
}
.pair-scroll::-webkit-scrollbar,
.pair-nav::-webkit-scrollbar,
.pair-pop::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}
.pair-scroll::-webkit-scrollbar-track,
.pair-nav::-webkit-scrollbar-track,
.pair-pop::-webkit-scrollbar-track {
  background: transparent;
}
.pair-scroll::-webkit-scrollbar-thumb,
.pair-nav::-webkit-scrollbar-thumb,
.pair-pop::-webkit-scrollbar-thumb {
  background: var(--line-2);
  border-radius: 999px;
}
.pair-scroll::-webkit-scrollbar-thumb:hover,
.pair-nav::-webkit-scrollbar-thumb:hover,
.pair-pop::-webkit-scrollbar-thumb:hover {
  background: var(--fg-3);
}

/* Pure content canvas with fluid reading width bounded by .pair-app */
.pair-main {
  flex: 1;
  min-width: 0;
  position: relative;
  background: var(--card);
}
#pairApp.loading-view::before {
  content: "";
  position: fixed;
  inset: 0 0 auto;
  height: 2px;
  background: var(--accent);
  pointer-events: none;
  z-index: 1000;
  transform-origin: left;
}
@media (prefers-reduced-motion: no-preference) {
  #pairApp.loading-view::before { animation: pair-view-progress 3s ease-out forwards }
  @keyframes pair-view-progress { from { transform: scaleX(.1) } to { transform: scaleX(.95) } }
}
.pair-scroll {
  position: relative;
  min-height: 100%;
}
.pair-doc {
  --doc-pad-x: 40px;
  --doc-pad-b: 56px;
  width: 100%;
  max-width: none;
  box-sizing: border-box;
  margin: 0 auto;
  padding-top: max(14px, calc(var(--pair-top-inset, 0px) + 12px));
  padding-right: max(
    var(--doc-pad-x, 40px),
    calc(var(--pair-dock-right, 0px) + 12px - max(0px, (100vw - var(--page-width, 1160px)) / 2))
  );
  padding-bottom: max(
    var(--doc-pad-b, 56px),
    calc(var(--pair-dock-bottom, 0px) + 28px + env(safe-area-inset-bottom, 0px))
  );
  padding-left: var(--doc-pad-x, 40px);
  font-size: 14.5px;
  line-height: 1.6;
}
:root[data-sidebar="closed"] .pair-doc {
  padding-left: max(
    var(--doc-pad-x, 40px),
    calc(var(--pair-dock-left, 0px) + 12px - max(0px, (100vw - var(--page-width, 1160px)) / 2))
  );
}
.pair-doc:not(:has(> .pg-strip)) {
  padding-top: max(40px, calc(var(--pair-top-inset, 0px) + 16px));
}
.pair-doc .pk-page {
  max-width: none;
  margin: 0;
  padding: 0;
}
.pair-doc h1 {
  font-size: 24px;
  line-height: 1.2;
  letter-spacing: -0.015em;
  margin: 0 0 12px;
  font-weight: 650;
}
.pair-doc .pair-lede {
  color: var(--fg-2);
  margin: 0 0 20px;
}

/* Plain HTML tables and card headings (zero-specificity :where so Tailwind and kit win) */
:where(.pair-main table:not(.pk-table)) {
  width: 100%;
  border-collapse: collapse;
  margin: 14px 0;
  font-size: 13.5px;
  line-height: 1.5;
  border: 1px solid var(--line);
}
:where(.pair-main table:not(.pk-table) th),
:where(.pair-main table:not(.pk-table) td) {
  padding: 8px 12px;
  border-bottom: 1px solid var(--line);
  text-align: left;
  vertical-align: top;
}
:where(.pair-main table:not(.pk-table) th) {
  font-weight: 600;
  color: var(--fg-2);
  border-bottom: 1px solid var(--line-2);
  background: var(--wash);
}
:where(.pair-main table:not(.pk-table) tbody tr:last-child td) {
  border-bottom: 0;
}
:where(.pair-doc :is(h2, h3, h4)) {
  margin-top: 1.15em;
  margin-bottom: 0.45em;
  line-height: 1.3;
  font-weight: 620;
}
:where(.pair-doc :is(.pk-card, .pair-card, [class*="p-"], [class*="rounded"]) :is(h2, h3, h4)) {
  margin-top: 0.7em;
  margin-bottom: 0.35em;
}
:where(.pair-doc :is(.pk-card, .pair-card, [class*="p-"], [class*="rounded"], section, article) > :is(h2, h3, h4):first-child) {
  margin-top: 0;
}
:where(.pair-doc img, .pair-doc video) {
  max-width: 100%;
  height: auto;
}
:where(.pair-doc pre) {
  max-width: 100%;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
}

/* Matching labeled Prev/Next arrow header and footer strips */
.pg-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin: 0 0 18px;
  padding: 0 0 12px;
  border-bottom: 1px solid var(--line);
  font: 400 12.5px/1.3 var(--sans);
  color: var(--fg-3);
}
.pg-strip.end {
  margin: 28px 0 0;
  padding: 14px 0 0;
  border-bottom: 0;
  border-top: 1px solid var(--line);
}
.pg-foot-spacer {
  flex: 1 1 0;
}
.pg-foot-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 48%;
  color: var(--fg-2);
  text-decoration: none;
  font-size: 13px;
  font-weight: 500;
  padding: 6px 8px;
  border-radius: 8px;
}
.pg-foot-link span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pg-foot-link svg {
  width: 15px;
  height: 15px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 2.2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.pg-foot-link:hover {
  color: var(--fg);
  background: var(--wash);
}
.pg-foot-link:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.pair-scrim {
  display: none;
}

${PAIR_SHELL_RESPONSIVE_CSS}
}
`.trim();
