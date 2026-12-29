/**
 * Bundles the Preact Shadow DOM overlay (packages/overlay/dist/) and
 * offline React + @ryansaxe/pair-ui vendor ESM bundles (packages/ui/dist/vendor/)
 * with content-hashed manifest.json so TSX artifacts and @ryansaxe/pair-overlay run
 * with zero external CDN requests.
 *
 * A running hub serves and imports each package's dist directory, so every
 * dist is built in a staging directory and renamed into place only after the
 * whole build succeeds.
 */
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { resolve } from "node:path";
import { build, transform } from "esbuild";
import {
  WORKSPACE_PACKAGE_DIRS,
  compileWorkspacePackages,
} from "./compile-packages.mjs";

const rootDir = resolve(import.meta.dirname, "..");
// Inside the repository so the final rename stays on one filesystem.
const stagingParent = resolve(rootDir, "node_modules/.cache/pair-build");
const stagingRoot = resolve(stagingParent, String(process.pid));
const stagedDist = (pkgDir) => resolve(stagingRoot, pkgDir);
const overlayDistDir = stagedDist("overlay");
const uiDistDir = stagedDist("ui");
const vendorDir = resolve(uiDistDir, "vendor");
const pairClientDir = resolve(stagedDist("pair"), "client");
const sourcemap = process.env.PAIR_SOURCEMAP === "1";

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

// A failed build leaves its staging directory behind; another build may still
// be using its own, so only directories of exited builds are removed.
const stagedBuilds = await readdir(stagingParent).catch((error) => {
  if (error?.code !== "ENOENT") throw error;
  return [];
});
for (const name of stagedBuilds) {
  const pid = Number(name);
  if (pid === process.pid || !isProcessAlive(pid)) {
    await rm(resolve(stagingParent, name), { recursive: true, force: true });
  }
}
await Promise.all([
  mkdir(overlayDistDir, { recursive: true }),
  mkdir(vendorDir, { recursive: true }),
  mkdir(pairClientDir, { recursive: true }),
]);

const minifyCssTextPlugin = {
  name: "minify-css-text",
  setup(pluginBuild) {
    pluginBuild.onLoad({ filter: /\.css$/ }, async (args) => {
      const css = await readFile(args.path, "utf8");
      const res = await transform(css, { loader: "css", minify: true });
      return { contents: res.code, loader: "text" };
    });
  },
};

const OVERLAY_PREACT_ALIAS = {
  react: "preact/compat",
  "react-dom/test-utils": "preact/test-utils",
  "react-dom": "preact/compat",
  "react-dom/client": "preact/compat/client",
  "react/jsx-runtime": "preact/compat/jsx-runtime",
  "react/jsx-dev-runtime": "preact/compat/jsx-dev-runtime",
};

const BROWSER_COMMON = {
  absWorkingDir: rootDir,
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "es2022",
  minify: true,
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
};

const REACT_SHIM = `
import React from "react";
export default React;
export const {
  Children, Component, Fragment, PureComponent, StrictMode, Suspense,
  cache, cloneElement, createContext, createElement, createRef,
  forwardRef, isValidElement, lazy, memo, startTransition, use,
  useActionState, useCallback, useContext, useDebugValue,
  useDeferredValue, useEffect, useId, useImperativeHandle,
  useInsertionEffect, useLayoutEffect, useMemo, useOptimistic,
  useReducer, useRef, useState, useSyncExternalStore, useTransition,
  version
} = React;
`;

const JSX_RUNTIME_SHIM = `
import rt from "react/jsx-runtime";
export default rt;
export const { Fragment, jsx, jsxs } = rt;
`;

const REACT_DOM_CLIENT_SHIM = `
import rdc from "react-dom/client";
export default rdc;
export const { createRoot, hydrateRoot } = rdc;
`;

const VENDOR_SHIM_SOURCES = {
  "pair-shim:react": REACT_SHIM,
  "pair-shim:react-jsx-runtime": JSX_RUNTIME_SHIM,
  "pair-shim:react-dom-client": REACT_DOM_CLIENT_SHIM,
  "pair-shim:lucide-react": 'export * from "lucide-react";\n',
};

const vendorShimsPlugin = {
  name: "vendor-shims",
  setup(b) {
    b.onResolve({ filter: /^pair-shim:/ }, (args) => ({
      path: args.path,
      namespace: "pair-vendor-shim",
    }));
    b.onLoad({ filter: /.*/, namespace: "pair-vendor-shim" }, (args) => ({
      contents: VENDOR_SHIM_SOURCES[args.path],
      resolveDir: rootDir,
      loader: "js",
    }));
  },
};

const pairClientExternalsPlugin = {
  name: "pair-client-externals",
  setup(b) {
    b.onResolve({ filter: /^@ryansaxe\/pair-ui\/mount$/ }, () => ({
      path: "/__pair/vendor/mount.js",
      external: true,
    }));
  },
};

await Promise.all([
  build({
    ...BROWSER_COMMON,
    entryPoints: [resolve(rootDir, "packages/overlay/src/entry.tsx")],
    outfile: resolve(overlayDistDir, "overlay.js"),
    sourcemap,
    alias: OVERLAY_PREACT_ALIAS,
    plugins: [minifyCssTextPlugin],
  }),
  build({
    ...BROWSER_COMMON,
    splitting: true,
    nodePaths: [resolve(rootDir, "node_modules")],
    entryPoints: {
      react: "pair-shim:react",
      "react-jsx-runtime": "pair-shim:react-jsx-runtime",
      "react-dom-client": "pair-shim:react-dom-client",
      "lucide-react": "pair-shim:lucide-react",
      kit: resolve(rootDir, "packages/ui/src/index.ts"),
      radix: resolve(rootDir, "packages/ui/src/radix.ts"),
      mount: resolve(rootDir, "packages/ui/src/mount.ts"),
    },
    external: ["echarts", "@observablehq/plot", "pele", "temml"],
    outdir: vendorDir,
    plugins: [vendorShimsPlugin],
  }),
  build({
    ...BROWSER_COMMON,
    stdin: {
      contents: 'export * from "echarts";',
      resolveDir: rootDir,
      loader: "js",
    },
    outfile: resolve(vendorDir, "echarts.js"),
  }),
  build({
    ...BROWSER_COMMON,
    stdin: {
      contents: 'export * from "@observablehq/plot";',
      resolveDir: rootDir,
      loader: "js",
    },
    outfile: resolve(vendorDir, "plot.js"),
  }),
  copyFile(
    resolve(rootDir, "node_modules/pele/dist/pele.js"),
    resolve(vendorDir, "pele.js"),
  ),
  build({
    ...BROWSER_COMMON,
    stdin: {
      contents:
        'import temml from "temml/dist/temml.mjs"; export default temml; export const { render, renderToString, renderMathInElement, postProcess, ParseError, definePreamble } = temml;',
      resolveDir: rootDir,
      loader: "js",
    },
    outfile: resolve(vendorDir, "temml.js"),
  }),
  build({
    absWorkingDir: rootDir,
    entryPoints: [resolve(rootDir, "packages/ui/src/styles/index.css")],
    bundle: true,
    minify: true,
    outfile: resolve(vendorDir, "kit.css"),
  }),
  build({
    ...BROWSER_COMMON,
    entryPoints: [resolve(rootDir, "packages/pair/src/client/entry.ts")],
    outfile: resolve(pairClientDir, "shell.js"),
    sourcemap,
    external: ["react", "react-dom/client", "/__pair/vendor/mount.js"],
    plugins: [pairClientExternalsPlugin],
  }),
  build({
    absWorkingDir: rootDir,
    entryPoints: [resolve(rootDir, "packages/pair/src/styles/index.css")],
    bundle: true,
    minify: true,
    outfile: resolve(pairClientDir, "shell.css"),
  }),
  build({
    absWorkingDir: rootDir,
    entryPoints: [resolve(rootDir, "packages/pair/src/styles/cards.css")],
    bundle: true,
    minify: true,
    outfile: resolve(pairClientDir, "cards.css"),
  }),
]);

async function hashAsset(filePath) {
  const bytes = await readFile(filePath);
  return createHash("sha256").update(bytes).digest("hex").slice(0, 8);
}

const [overlayEntries, vendorEntries] = await Promise.all([
  readdir(overlayDistDir),
  readdir(vendorDir),
]);
const targets = [];
for (const name of ["overlay.js", "overlay.css"]) {
  if (overlayEntries.includes(name)) {
    targets.push([name, resolve(overlayDistDir, name)]);
  }
}
for (const name of vendorEntries
  .filter((n) => n.endsWith(".js") || n.endsWith(".css"))
  .toSorted()) {
  targets.push([`vendor/${name}`, resolve(vendorDir, name)]);
}
const manifest = Object.fromEntries(
  await Promise.all(targets.map(async ([k, p]) => [k, await hashAsset(p)])),
);
await writeFile(
  resolve(overlayDistDir, "manifest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
  "utf8",
);
const pairClientAssetNames = ["shell.js", "shell.css", "cards.css"];
const pairClientManifest = Object.fromEntries(
  await Promise.all(
    pairClientAssetNames.map(async (name) => [
      name,
      await hashAsset(resolve(pairClientDir, name)),
    ]),
  ),
);
await writeFile(
  resolve(pairClientDir, "manifest.json"),
  `${JSON.stringify(pairClientManifest, null, 2)}\n`,
  "utf8",
);
const emittedFiles = await compileWorkspacePackages(rootDir, stagedDist);

// Swap all packages back to back so the window in which a dist is missing or
// out of step with the others is a few renames long.
const retiredRoot = resolve(stagingRoot, "retired");
await mkdir(retiredRoot, { recursive: true });
for (const pkgDir of WORKSPACE_PACKAGE_DIRS) {
  const liveDist = resolve(rootDir, "packages", pkgDir, "dist");
  await rename(liveDist, resolve(retiredRoot, pkgDir)).catch((error) => {
    if (error?.code !== "ENOENT") throw error;
  });
  await rename(stagedDist(pkgDir), liveDist);
}
await rm(stagingRoot, { recursive: true, force: true });
console.log(
  `Built @ryansaxe/pair-overlay (${overlayEntries.length} entries), @ryansaxe/pair-ui vendor (${vendorEntries.length} files), and ${emittedFiles} compiled package files.`,
);
