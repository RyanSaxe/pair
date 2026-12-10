import {
  THEME_TOKEN_KEYS,
  formatThemeCss,
  resolveThemePalettes,
} from "@pair/protocol";
import type { ThemeConfig, ThemeTokens } from "@pair/protocol";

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
  --sans: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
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
`.trim();

const DERIVED_DARK_VARS = `
  --shadow-pop: 0 16px 38px rgba(0, 0, 0, 0.45), 0 0 0 1px var(--line);
  --shadow-ink: 0 8px 24px rgba(0, 0, 0, 0.45), 0 0 0 1px var(--line);
`.trim();

export function buildPairThemeCss(theme?: Partial<ThemeConfig>): string {
  const palettes = resolveThemePalettes(theme);
  const coreCss = formatThemeCss(theme, {
    lightSelector: ':root, :root[data-theme="light"]',
    darkSelector: ':root[data-theme="dark"]',
  });
  const derivedCss = `:root {\n  color-scheme: light dark;\n  ${DERIVED_LIGHT_VARS}\n}\n:root[data-theme="dark"] {\n  ${DERIVED_DARK_VARS}\n}`;
  if (palettes.mode !== "system") {
    return `${coreCss}\n${derivedCss}`;
  }
  const systemDark = `@media (prefers-color-scheme: dark) {\n  :root:not([data-theme="light"]) {\n${formatTokenBlock(palettes.dark)}\n  color-scheme: dark;\n  ${DERIVED_DARK_VARS}\n  }\n}`;
  return `${coreCss}\n${derivedCss}\n${systemDark}`;
}

export const PAIR_SHELL_CSS = `
html, body {
  height: 100%;
  margin: 0;
}
body.pair-shell-body {
  font: 400 13.5px/1.5 var(--sans);
  color: var(--fg);
  background: var(--card);
  -webkit-font-smoothing: antialiased;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.pair-shell-body button {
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
.pair-app {
  flex: 1;
  min-height: 0;
  display: flex;
  position: relative;
  width: 100%;
  overflow: hidden;
}

/* Quiet Left Rail: navigation only, zero rail bell, zero UI theme picker */
.pair-rail {
  width: 236px;
  flex: none;
  display: flex;
  flex-direction: column;
  background: var(--page);
  border-right: 1px solid var(--line);
  position: relative;
  z-index: 30;
  transition: margin-left 0.24s var(--ease);
}
.pair-app.collapsed .pair-rail {
  margin-left: -236px;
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
.pair-nav-item:hover,
.pair-rail-ic:hover {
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
.pair-rail-ic {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  display: grid;
  place-items: center;
  color: var(--fg-3);
  flex: none;
}
.pair-rail-ic:hover {
  color: var(--fg);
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
  padding: 6px 8px;
  border-radius: 8px;
  color: var(--fg-2);
  font-weight: 500;
}
.pair-round-btn .pair-ic {
  color: var(--fg-3);
}
.pair-round-btn small {
  font-size: 11.5px;
  font-weight: 400;
  color: var(--fg-3);
  margin-left: 6px;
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
.pair-new-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  flex: none;
}

/* Rail bottom: shown ONLY when a page or task is actively running */
.pair-rail-bottom {
  flex: none;
  padding: 8px;
  border-top: 1px solid var(--line);
}
.pair-progress {
  width: 100%;
  display: grid;
  grid-template-columns: 8px 1fr;
  gap: 2px 10px;
  align-items: center;
  padding: 9px 10px;
  border-radius: 10px;
  background: var(--card);
  box-shadow: 0 0 0 1px var(--line);
  color: inherit;
  text-decoration: none;
}
.pair-progress:hover {
  background: var(--raise);
}
.pair-progress b {
  font-weight: 600;
  font-size: 12.5px;
}
.pair-progress small {
  grid-column: 2;
  font-size: 11.5px;
  color: var(--fg-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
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
}
a.pair-pop-row:hover {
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
.pair-pop-hub .pair-t {
  color: var(--fg-2);
  font-weight: 500;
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

/* Centered page canvas with crisp desktop & 375px phone padding */
.pair-main {
  flex: 1;
  min-width: 0;
  position: relative;
  background: var(--card);
}
.pair-scroll {
  position: absolute;
  inset: 0;
  overflow-y: auto;
  overflow-x: hidden;
}
.pair-doc {
  max-width: 820px;
  margin: 0 auto;
  padding: 36px 32px 112px;
  font-size: 14.5px;
  line-height: 1.6;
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
.pair-scrim {
  display: none;
}

/* Plan snapshot handoff strip */
.pair-plan-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  margin-bottom: 20px;
  border-radius: 12px;
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 26%, transparent);
}
.pair-plan-strip-meta b {
  display: block;
  font-size: 13.5px;
  font-weight: 620;
}
.pair-plan-strip-meta small {
  color: var(--fg-2);
  font-size: 12.5px;
}
.pair-plan-strip-acts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

/* Snapshot banner for older rounds */
.pair-snapshot-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  padding: 10px 14px;
  margin-bottom: 18px;
  border-radius: 10px;
  background: var(--wash);
  font-size: 12.5px;
  color: var(--fg-2);
}
.pair-snapshot-bar a {
  color: var(--accent);
  font-weight: 600;
  text-decoration: none;
}

/* Calm loading / in-progress skeleton view */
.pair-loading-card {
  background: var(--raise);
  border-radius: 12px;
  box-shadow: 0 0 0 1px var(--line);
  padding: 24px;
  display: grid;
  gap: 14px;
}
.pair-loading-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.pair-loading-head h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 620;
}
.pair-loading-note {
  margin: 0;
  color: var(--fg-2);
  font-size: 13.5px;
}
.pair-skeleton {
  display: grid;
  gap: 10px;
  margin-top: 4px;
}
.pair-skel-line {
  height: 11px;
  border-radius: 6px;
  background: var(--wash-2);
}
.pair-skel-line.w90 { width: 90%; }
.pair-skel-line.w75 { width: 75%; }
.pair-skel-line.w55 { width: 55%; }

/* Manual clipboard fallback modal */
.pair-copy-backdrop {
  position: fixed;
  inset: 0;
  z-index: 95;
  display: grid;
  place-items: center;
  padding: 16px;
  background: rgba(15, 16, 24, 0.45);
}
.pair-copy-modal {
  width: min(560px, 100%);
  background: var(--raise);
  color: var(--fg);
  border-radius: 14px;
  box-shadow: var(--shadow-pop);
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.pair-copy-modal h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 620;
}
.pair-copy-modal p {
  margin: 0;
  font-size: 12.5px;
  color: var(--fg-2);
}
.pair-copy-modal textarea {
  width: 100%;
  min-height: 160px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--line-2);
  background: var(--page);
  color: var(--fg);
  font: 400 12.5px/1.5 var(--mono);
  resize: vertical;
}
.pair-copy-modal-acts {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.pair-toast {
  position: fixed;
  left: 50%;
  bottom: 72px;
  transform: translateX(-50%);
  z-index: 90;
  padding: 7px 14px;
  border-radius: 16px;
  background: var(--ink);
  color: var(--fg);
  box-shadow: var(--shadow-ink);
  font-weight: 500;
  font-size: 12.5px;
}

/* Phones and narrow windows (<= 820px, zero overflow at 375px) */
@media (max-width: 820px) {
  .pair-rail {
    position: fixed;
    inset: 0 auto 0 0;
    width: 268px;
    max-width: 86vw;
    z-index: 50;
    box-shadow: var(--shadow-pop);
    transition: translate 0.24s var(--ease);
  }
  .pair-app.collapsed .pair-rail {
    margin-left: 0;
    translate: -105% 0;
  }
  .pair-app:not(.collapsed) .pair-scrim {
    display: block;
    position: fixed;
    inset: 0;
    z-index: 45;
    background: color-mix(in srgb, var(--fg) 28%, transparent);
  }
  :root[data-theme="dark"] .pair-app:not(.collapsed) .pair-scrim {
    background: rgba(10, 10, 16, 0.55);
  }
  .pair-rail-bottom,
  .pair-rail-foot {
    padding: 10px 10px max(16px, env(safe-area-inset-bottom));
  }
  .pair-nav {
    padding-bottom: max(16px, env(safe-area-inset-bottom));
  }
  .pair-doc {
    padding: 24px 16px 112px;
  }
}

/* Prevent iOS Safari auto-zoom on touch inputs */
@media (max-width: 768px), (pointer: coarse) {
  .pair-main input,
  .pair-main textarea,
  .pair-main select,
  .pair-copy-modal textarea {
    font-size: 16px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .pair-rail,
  .pair-pop {
    transition: none !important;
    animation: none !important;
  }
}
`.trim();
