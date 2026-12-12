/**
 * Verifies the v1 monorepo package inventory and acyclic dependency graph.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const EXPECTED_PACKAGES = [
  "protocol",
  "wake",
  "overlay",
  "ui",
  "server",
  "mcp",
  "pair",
];

interface PackageManifest {
  name: string;
  dependencies?: Record<string, string>;
}

function readManifest(dir: string): PackageManifest {
  const raw = readFileSync(join("packages", dir, "package.json"), "utf8");
  return JSON.parse(raw);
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
