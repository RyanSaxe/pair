import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, "packages", "overlay", "dist");
mkdirSync(OUT_DIR, { recursive: true });

const overlayResult = await build({
  entryPoints: [path.join(ROOT, "packages", "overlay", "src", "entry.ts")],
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  target: "es2022",
  minify: true,
});

const overlayFile = overlayResult.outputFiles[0];
if (!overlayFile) {
  throw new Error("esbuild produced no output for @pair/overlay");
}
const outPath = path.join(OUT_DIR, "overlay.iife.js");
writeFileSync(outPath, overlayFile.text, "utf8");
console.log(
  `Built ${path.relative(ROOT, outPath)} (${(overlayFile.text.length / 1024).toFixed(1)} KB)`,
);
