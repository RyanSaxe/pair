#!/usr/bin/env node
/**
 * Mechanical guard for overlay isolation invariants in `packages/overlay/src/`:
 *
 * (a) Forbids mutating `document.documentElement.style` or `document.body.style`
 *     (direct or via local aliases) except for:
 *       - `--pair-*` clearance custom properties in the explicit allowlist
 *       - temporary pointer-drag `cursor` / `userSelect` properties
 *       - the overlay-scrollbar modal scroll lock in `useModalFocus.ts`
 * (b) Forbids `stopImmediatePropagation()` inside pointer/click event handlers
 *     (`pointerdown`, `mousedown`, `click`, `touchstart`, `touchend`) outside
 *     the frozen allowlist for active capture shield, Alt+click pick, and pin
 *     tap click-through prevention.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const OVERLAY_SRC_RE = /^packages\/overlay\/src\/.*\.tsx?$/;

const ALLOWED_CLEARANCE_VAR_FILES = new Set([
  "packages/overlay/src/components/TopEdgeConsole.tsx",
  "packages/overlay/src/hooks/useDockController.ts",
]);

const ALLOWED_MODAL_OVERFLOW_LOCK_FILES = new Set([
  "packages/overlay/src/hooks/useModalFocus.ts",
]);

const ALLOWED_DRAG_STYLE_PROPS = new Set([
  "cursor",
  "userSelect",
  "webkitUserSelect",
]);

const ALLOWED_POINTER_STOP_IMMEDIATE_FILES = new Set([
  // Active region-capture / drawing shield (gated by guard.shieldActive)
  "packages/overlay/src/windowGuard.ts",
  // Explicit Alt+click element pick on host page
  "packages/overlay/src/hooks/useCommentMode.ts",
  // Swallows synthetic trailing click immediately after tapping an overlay pin
  "packages/overlay/src/components/PinsLayer.tsx",
]);

const POINTER_EVENT_TYPE_RE =
  /\b(?:pointerdown|mousedown|click|touchstart|touchend)\b/i;
const POINTER_HANDLER_NAME_RE =
  /\b(?:on|handle)(?:PointerDown|MouseDown|Click|TouchStart|TouchEnd)\b/;
const POINTER_EVENT_PARAM_RE =
  /:\s*(?:globalThis\.)?(?:PointerEvent|MouseEvent|TouchEvent)\b/;
const KEYBOARD_OR_FOCUS_CONTEXT_RE =
  /\b(?:KeyboardEvent|FocusEvent|onKeyDown|handleKeyDown|onFocusOut|keydown|focusout)\b/;

function lineAt(text, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i += 1) {
    if (text[i] === "\n") line += 1;
  }
  return line;
}

function normalizeRepoPath(filePath) {
  const rel = path.relative(process.cwd(), path.resolve(filePath));
  return rel.split(path.sep).join("/");
}

function stripCommentsPreserveLines(src) {
  return src.replaceAll(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (match) =>
      match.startsWith("//") || match.startsWith("/*")
        ? match.replaceAll(/[^\n]/g, " ")
        : match,
  );
}

function collectHostAliases(clean) {
  const aliases = new Set();
  const aliasRe =
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*document\.(?:documentElement|body)\b/g;
  for (const match of clean.matchAll(aliasRe)) {
    if (match[1]) aliases.add(match[1]);
  }
  return aliases;
}

function isAllowedHostStyleWrite(norm, prop, rawCustomProp) {
  if (rawCustomProp !== null) {
    return (
      ALLOWED_CLEARANCE_VAR_FILES.has(norm) &&
      rawCustomProp.startsWith("--pair-")
    );
  }
  if (ALLOWED_DRAG_STYLE_PROPS.has(prop)) return true;
  if (prop === "overflow" && ALLOWED_MODAL_OVERFLOW_LOCK_FILES.has(norm)) {
    return true;
  }
  return false;
}

function checkHostStyleWrites(ctx, violations) {
  const { norm, rawSource, clean } = ctx;
  const aliases = collectHostAliases(clean);
  const targets = [
    "document\\.documentElement",
    "document\\.body",
    ...[...aliases].map((name) => `(?<![A-Za-z0-9_$.])${name}`),
  ];
  const targetAlt = targets.join("|");
  const propWriteRe = new RegExp(
    `(?:${targetAlt})\\??\\.style\\.(?:(setProperty|removeProperty)\\s*\\(\\s*["']([^"']+)["']|([A-Za-z_$][\\w$]*)\\s*=[^=])`,
    "g",
  );
  for (const match of clean.matchAll(propWriteRe)) {
    const idx = match.index ?? 0;
    const method = match[1] ?? null;
    const customProp = method ? (match[2] ?? "") : null;
    const directProp = match[3] ?? "";
    if (isAllowedHostStyleWrite(norm, directProp, customProp)) continue;
    const line = lineAt(rawSource, idx);
    const detail = method
      ? `${method}("${customProp}")`
      : `.style.${directProp} =`;
    violations.push(
      `${norm}:${line}: mutating host document style (${detail}) is forbidden in packages/overlay/src/; only --pair-* clearance vars in allowlisted hooks or temporary drag cursor/userSelect are permitted`,
    );
  }
}

function findEnclosingHandlerHeader(clean, callIdx) {
  let depth = 0;
  for (let i = callIdx; i >= 0; i -= 1) {
    const ch = clean[i];
    if (ch === "}") depth += 1;
    else if (ch === "{") {
      if (depth > 0) {
        depth -= 1;
        continue;
      }
      const headerStart = Math.max(0, i - 220);
      const header = clean.slice(headerStart, i);
      if (/=>\s*$|\bfunction\b/.test(header)) {
        return { header, fnStart: headerStart };
      }
    }
  }
  return null;
}

function isPointerListenerForHandler(clean, header) {
  const nameMatch = /\b(?:const|let|var|function)\s+([A-Za-z_$][\w$]*)\b/.exec(
    header,
  );
  if (!nameMatch?.[1]) return false;
  const escaped = nameMatch[1].replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const addListenerRe = new RegExp(
    `addEventListener\\s*\\(\\s*["'](pointerdown|mousedown|click|touchstart|touchend)["']\\s*,\\s*${escaped}\\b`,
  );
  return addListenerRe.test(clean);
}

function isPointerStopImmediateContext(clean, callIdx) {
  const enclosing = findEnclosingHandlerHeader(clean, callIdx);
  if (!enclosing) return false;
  const { header } = enclosing;
  if (
    POINTER_EVENT_PARAM_RE.test(header) ||
    POINTER_HANDLER_NAME_RE.test(header)
  ) {
    return true;
  }
  if (KEYBOARD_OR_FOCUS_CONTEXT_RE.test(header)) return false;
  if (
    /addEventListener\s*\(\s*["'](?:pointerdown|mousedown|click|touchstart|touchend)["']/.test(
      header,
    ) ||
    /\bon(?:PointerDown|MouseDown|Click|TouchStart|TouchEnd)\s*=/.test(header)
  ) {
    return true;
  }
  if (isPointerListenerForHandler(clean, header)) return true;
  const lineStart = clean.lastIndexOf("\n", callIdx) + 1;
  const windowBefore = clean.slice(Math.max(0, lineStart - 240), callIdx);
  return (
    POINTER_EVENT_TYPE_RE.test(windowBefore) &&
    !KEYBOARD_OR_FOCUS_CONTEXT_RE.test(windowBefore)
  );
}

function checkPointerStopImmediate(ctx, violations) {
  const { norm, rawSource, clean } = ctx;
  if (ALLOWED_POINTER_STOP_IMMEDIATE_FILES.has(norm)) return;
  const stopRe = /\.stopImmediatePropagation\s*\(/g;
  for (const match of clean.matchAll(stopRe)) {
    const idx = match.index ?? 0;
    if (!isPointerStopImmediateContext(clean, idx)) continue;
    const line = lineAt(rawSource, idx);
    violations.push(
      `${norm}:${line}: stopImmediatePropagation() inside a pointer/click handler breaks page-goes-first ergonomics in packages/overlay/src/`,
    );
  }
}

export function checkSourceForOverlayIsolation(filePath, rawSource) {
  const norm = normalizeRepoPath(filePath);
  if (!OVERLAY_SRC_RE.test(norm)) return [];
  const clean = stripCommentsPreserveLines(rawSource);
  const ctx = { norm, rawSource, clean };
  const violations = [];
  checkHostStyleWrites(ctx, violations);
  checkPointerStopImmediate(ctx, violations);
  return violations;
}

function walkSourceFiles(dir, out) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walkSourceFiles(full, out);
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
}

function collectDefaultFiles(rootDir) {
  const files = [];
  const srcDir = path.join(rootDir, "packages", "overlay", "src");
  try {
    if (statSync(srcDir).isDirectory()) walkSourceFiles(srcDir, files);
  } catch {
    // Missing overlay dir
  }
  return files.toSorted((a, b) => a.localeCompare(b));
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  const args = process.argv.slice(2);
  const targets = args.length > 0 ? args : collectDefaultFiles(process.cwd());
  const allViolations = [];
  for (const file of targets) {
    const raw = readFileSync(file, "utf8");
    allViolations.push(...checkSourceForOverlayIsolation(file, raw));
  }
  if (allViolations.length > 0) {
    for (const msg of allViolations) {
      process.stderr.write(
        `no-overlay-click-swallow-or-host-mutation: ${msg}\n`,
      );
    }
    process.exit(1);
  }
}
