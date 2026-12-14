/**
 * Bundles the Preact Shadow DOM overlay (packages/overlay/dist/) and
 * offline React + @ryansaxe/pair-ui vendor ESM bundles (packages/ui/dist/vendor/)
 * with content-hashed manifest.json so TSX artifacts and @ryansaxe/pair-overlay run
 * with zero external CDN requests.
 */
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build, transform } from "esbuild";
import { compileWorkspacePackages } from "./compile-packages.mjs";

const rootDir = resolve(import.meta.dirname, "..");
const overlayDistDir = resolve(rootDir, "packages/overlay/dist");
const uiDistDir = resolve(rootDir, "packages/ui/dist");
const vendorDir = resolve(uiDistDir, "vendor");
const sourcemap = process.env.PAIR_SOURCEMAP === "1";

await Promise.all([
  rm(overlayDistDir, { recursive: true, force: true }),
  rm(uiDistDir, { recursive: true, force: true }),
]);
await Promise.all([
  mkdir(overlayDistDir, { recursive: true }),
  mkdir(vendorDir, { recursive: true }),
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

const shimDir = join(tmpdir(), `pair-v1-shims-${process.pid}`);
await mkdir(shimDir, { recursive: true });
await Promise.all([
  writeFile(join(shimDir, "react.js"), REACT_SHIM, "utf8"),
  writeFile(join(shimDir, "react-jsx-runtime.js"), JSX_RUNTIME_SHIM, "utf8"),
  writeFile(
    join(shimDir, "react-dom-client.js"),
    REACT_DOM_CLIENT_SHIM,
    "utf8",
  ),
  writeFile(
    join(shimDir, "lucide-react.js"),
    'export * from "lucide-react";\n',
    "utf8",
  ),
]);

try {
  await Promise.all([
    build({
      ...BROWSER_COMMON,
      entryPoints: [resolve(rootDir, "packages/overlay/src/entry.tsx")],
      outdir: overlayDistDir,
      splitting: true,
      entryNames: "overlay",
      chunkNames: "chunks/[name]-[hash]",
      sourcemap,
      alias: OVERLAY_PREACT_ALIAS,
      plugins: [minifyCssTextPlugin],
    }),
    build({
      ...BROWSER_COMMON,
      splitting: true,
      nodePaths: [resolve(rootDir, "node_modules")],
      entryPoints: {
        react: join(shimDir, "react.js"),
        "react-jsx-runtime": join(shimDir, "react-jsx-runtime.js"),
        "react-dom-client": join(shimDir, "react-dom-client.js"),
        "lucide-react": join(shimDir, "lucide-react.js"),
        kit: resolve(rootDir, "packages/ui/src/index.ts"),
        radix: resolve(rootDir, "packages/ui/src/radix.ts"),
      },
      external: ["echarts", "@observablehq/plot", "pele", "temml"],
      outdir: vendorDir,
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
      entryPoints: [resolve(rootDir, "packages/ui/src/styles/index.css")],
      bundle: true,
      minify: true,
      outfile: resolve(vendorDir, "kit.css"),
    }),
  ]);
} finally {
  await rm(shimDir, { recursive: true, force: true });
}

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
const emittedFiles = await compileWorkspacePackages(rootDir);
console.log(
  `Built @ryansaxe/pair-overlay (${overlayEntries.length} entries), @ryansaxe/pair-ui vendor (${vendorEntries.length} files), and ${emittedFiles} compiled package files.`,
);
