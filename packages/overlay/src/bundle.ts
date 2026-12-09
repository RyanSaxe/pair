import { fileURLToPath } from "node:url";
import { build } from "esbuild";

export interface BuildOverlayBundleOptions {
  readonly force?: boolean;
  readonly minify?: boolean;
}

const bundleCache = new Map<boolean, string>();

export function clearOverlayBundleCache(): void {
  bundleCache.clear();
}

export async function buildOverlayBundle(
  options: BuildOverlayBundleOptions = {},
): Promise<string> {
  const minify = options.minify ?? false;
  if (!options.force) {
    const cached = bundleCache.get(minify);
    if (cached !== undefined) return cached;
  }

  const entryPath = fileURLToPath(new URL("./entry.ts", import.meta.url));
  const result = await build({
    entryPoints: [entryPath],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2022",
    minify,
  });

  const output = result.outputFiles[0];
  if (!output) {
    throw new Error("esbuild produced no overlay bundle output.");
  }
  bundleCache.set(minify, output.text);
  return output.text;
}
