/**
 * Sets a unified release version across all 7 workspace packages and pins
 * internal workspace dependency ranges from "*" to the exact release version
 * before `npm publish`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const WORKSPACE_DIRS = [
  "protocol",
  "wake",
  "overlay",
  "ui",
  "server",
  "mcp",
  "pair",
];

const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+/.test(version)) {
  throw new Error(`Expected semver release version, got "${version ?? ""}".`);
}

const packageNames = new Set();
for (const dir of WORKSPACE_DIRS) {
  const pkg = JSON.parse(
    readFileSync(path.join("packages", dir, "package.json"), "utf8"),
  );
  packageNames.add(pkg.name);
}

for (const dir of WORKSPACE_DIRS) {
  const manifestPath = path.join("packages", dir, "package.json");
  const pkg = JSON.parse(readFileSync(manifestPath, "utf8"));
  pkg.version = version;
  if (pkg.dependencies) {
    for (const dep of Object.keys(pkg.dependencies)) {
      if (packageNames.has(dep)) {
        pkg.dependencies[dep] = version;
      }
    }
  }
  writeFileSync(manifestPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
}
