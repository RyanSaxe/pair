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
  bin?: string | Record<string, string>;
  dependencies?: Record<string, string>;
}

interface PackEntry {
  name: string;
  files: Array<{ path: string }>;
}

const REQUIRED_PACKED_FILES: Record<string, string[]> = {
  "@ryansaxe/pair-protocol": ["package.json", "README.md", "dist/index.js"],
  "@ryansaxe/pair-wake": [
    "package.json",
    "README.md",
    "dist/index.js",
    "listeners/opencode-plugin.js",
    "listeners/pi-extension.js",
  ],
  "@ryansaxe/pair-overlay": [
    "package.json",
    "README.md",
    "dist/index.js",
    "dist/overlay.js",
    "dist/manifest.json",
  ],
  "@ryansaxe/pair-ui": [
    "package.json",
    "README.md",
    "dist/index.js",
    "dist/vendor/kit.js",
    "dist/vendor/kit.css",
    "dist/vendor/mount.js",
    "dist/vendor/react.js",
  ],
  "@ryansaxe/pair-server": ["package.json", "README.md", "dist/index.js"],
  "@ryansaxe/pair-mcp": [
    "package.json",
    "README.md",
    "dist/index.js",
    "dist/cli.js",
    "references/components.md",
  ],
  "@ryansaxe/pair": [
    "package.json",
    "README.md",
    "dist/index.js",
    "dist/cli.js",
    "dist/client/shell.js",
    "dist/client/shell.css",
    "dist/client/cards.css",
    "dist/client/manifest.json",
    "skills/pair/SKILL.md",
  ],
};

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

void test("workspace packages declare unique global bin names and only @ryansaxe/pair-mcp owns pair-mcp", () => {
  const binOwners = new Map<string, string>();
  for (const dir of EXPECTED_PACKAGES) {
    const manifest = readManifest(dir);
    if (!manifest.bin) continue;
    const entries =
      typeof manifest.bin === "string"
        ? [[manifest.name, manifest.bin] as const]
        : Object.entries(manifest.bin);
    for (const [binName] of entries) {
      const existing = binOwners.get(binName);
      assert.equal(
        existing,
        undefined,
        `Bin "${binName}" is declared by both ${existing} and ${manifest.name}`,
      );
      binOwners.set(binName, manifest.name);
    }
  }
  assert.equal(binOwners.get("pair-mcp"), "@ryansaxe/pair-mcp");
  assert.equal(binOwners.get("pair"), "@ryansaxe/pair");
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

function manifestBinTargets(manifest: PackageManifest): string[] {
  if (!manifest.bin) return [];
  const raw =
    typeof manifest.bin === "string"
      ? [manifest.bin]
      : Object.values(manifest.bin);
  return raw.map((entry) => entry.replace(/^\.\//, ""));
}

function assertPackedPackage(
  entry: PackEntry,
  manifest: PackageManifest,
): void {
  const paths = new Set(entry.files.map((file) => file.path));
  for (const required of REQUIRED_PACKED_FILES[entry.name] ?? []) {
    assert.ok(paths.has(required), `${entry.name} tarball missing ${required}`);
  }
  for (const binPath of manifestBinTargets(manifest)) {
    assert.ok(
      paths.has(binPath),
      `${entry.name} tarball missing bin ${binPath}`,
    );
  }
  for (const filePath of paths) {
    assert.doesNotMatch(
      filePath,
      /^(src|tests)\/|\.test\.|\.map$/,
      `${entry.name} tarball must not ship ${filePath}`,
    );
  }
}

void test("npm pack --workspaces ships required runtime assets and excludes src/tests", () => {
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(
    npmCmd,
    ["pack", "--workspaces", "--dry-run", "--json"],
    { encoding: "utf8", shell: process.platform === "win32" },
  );
  assert.equal(
    result.status,
    0,
    `npm pack --workspaces --dry-run failed:\n${result.stderr}`,
  );
  const packed: PackEntry[] = JSON.parse(result.stdout);
  const byName = new Map(packed.map((entry) => [entry.name, entry]));
  for (const dir of EXPECTED_PACKAGES) {
    const manifest = readManifest(dir);
    const entry = byName.get(manifest.name);
    assert.ok(entry, `npm pack output missing ${manifest.name}`);
    assertPackedPackage(entry, manifest);
  }
});
