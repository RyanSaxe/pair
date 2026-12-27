#!/usr/bin/env node
/**
 * Guard: direct Web Animations API (`el.animate(...)`) calls in UI, overlay,
 * and pair sources must live inside the allowlisted motion core modules so
 * reduced-motion guards and cancellation semantics stay centralized.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const MOTION_CORE_ALLOWLIST = new Set([
  "packages/overlay/src/hooks/surfaceMotion.ts",
  "packages/overlay/src/hooks/foldMotion.ts",
  "packages/overlay/src/hooks/listMotion.ts",
  "packages/overlay/src/hooks/threadMotion.ts",
  "packages/overlay/src/hooks/useDomPrimitives.ts",
  "packages/pair/src/client/morph.ts",
  "packages/ui/src/hooks/useTabMotion.ts",
]);

const ANIMATE_CALL_RE = /\.\s*animate\s*\(/g;

function normalizePath(filePath, rootDir = process.cwd()) {
  const rel = path.relative(rootDir, path.resolve(rootDir, filePath));
  return rel.split(path.sep).join("/");
}

export function checkSourceForStrayWaapi(
  filePath,
  raw = readFileSync(filePath, "utf8"),
  rootDir = process.cwd(),
) {
  const norm = normalizePath(filePath, rootDir);
  if (MOTION_CORE_ALLOWLIST.has(norm)) return [];
  const violations = [];
  const lines = raw.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*")) continue;
    ANIMATE_CALL_RE.lastIndex = 0;
    if (ANIMATE_CALL_RE.test(line)) {
      violations.push(
        `${norm}:${i + 1}: direct .animate() call outside motion core; route through foldMotion.ts, surfaceMotion.ts, listMotion.ts, threadMotion.ts, morph.ts, or useTabMotion.ts`,
      );
    }
  }
  return violations;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  const violations = [];
  for (const file of process.argv.slice(2)) {
    violations.push(...checkSourceForStrayWaapi(file));
  }
  if (violations.length > 0) {
    for (const msg of violations) process.stderr.write(`${msg}\n`);
    process.exit(1);
  }
}
