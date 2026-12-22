/**
 * Verifies the v1 monorepo package inventory, acyclic dependency graph,
 * and strict decoupling between the 6 core packages and @ryansaxe/pair.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

const CORE_PACKAGES = ["protocol", "wake", "overlay", "ui", "server", "mcp"];

const EXPECTED_PACKAGES = [...CORE_PACKAGES, "pair"];

interface PackageManifest {
  name: string;
  dependencies?: Record<string, string>;
}

function readManifest(dir: string): PackageManifest {
  const raw = readFileSync(join("packages", dir, "package.json"), "utf8");
  return JSON.parse(raw);
}

function collectSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(full));
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      files.push(full);
    }
  }
  return files;
}

void test("v1 workspace defines all 7 decoupled packages with an acyclic dependency graph", () => {
  const manifests = new Map<string, PackageManifest>();
  for (const dir of EXPECTED_PACKAGES) {
    const manifest = readManifest(dir);
    manifests.set(manifest.name, manifest);
  }
  assert.equal(manifests.size, EXPECTED_PACKAGES.length);

  const visiting = new Set<string>();
  const visited = new Set<string>();

  const walk = (pkgName: string): void => {
    if (visited.has(pkgName)) return;
    assert.ok(!visiting.has(pkgName), `Cycle detected at ${pkgName}`);
    visiting.add(pkgName);
    const deps = manifests.get(pkgName)?.dependencies ?? {};
    for (const dep of Object.keys(deps)) {
      if (manifests.has(dep)) walk(dep);
    }
    visiting.delete(pkgName);
    visited.add(pkgName);
  };

  for (const name of manifests.keys()) {
    walk(name);
  }
  assert.equal(visited.size, EXPECTED_PACKAGES.length);
});

void test("core packages never depend on or import @ryansaxe/pair", () => {
  for (const dir of CORE_PACKAGES) {
    const manifest = readManifest(dir);
    const deps = manifest.dependencies ?? {};
    assert.equal(
      "@ryansaxe/pair" in deps,
      false,
      `packages/${dir}/package.json must not depend on @ryansaxe/pair`,
    );
    const srcFiles = collectSourceFiles(join("packages", dir, "src"));
    for (const file of srcFiles) {
      const text = readFileSync(file, "utf8");
      assert.doesNotMatch(
        text,
        /from\s+["']@ryansaxe\/pair["']|import\(["']@ryansaxe\/pair["']\)/,
        `${file} must not import @ryansaxe/pair`,
      );
    }
  }
});

void test("core packages contain zero Pair-only workflow or route concept leaks", () => {
  const result = spawnSync(
    process.execPath,
    [".byor/scripts/no-core-pair-concept-leaks.mjs"],
    { encoding: "utf8" },
  );
  assert.equal(
    result.status,
    0,
    `Expected no-core-pair-concept-leaks to pass:\n${result.stderr}`,
  );
  assert.equal(result.stderr.trim(), "");
});
