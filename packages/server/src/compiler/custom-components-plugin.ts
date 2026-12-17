/**
 * Esbuild plugin resolving `@/components/<name>` imports from the user's
 * configured custom components directory and transforming sibling or imported
 * `.css` files into idempotent inline `<style>` injectors for single-bundle
 * TSX artifact modules.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type {
  OnLoadArgs,
  OnLoadResult,
  OnResolveArgs,
  OnResolveResult,
  Plugin,
  PluginBuild,
} from "esbuild";
import {
  resolveCustomComponentSpecifier,
  type CustomComponentEntry,
} from "./custom-components.ts";

const CUSTOM_COMPONENT_NS = "pair-custom-component";

function buildStyleInjectorJs(css: string): string {
  const hash = createHash("sha256").update(css).digest("hex").slice(0, 12);
  const id = `pair-custom-css-${hash}`;
  return [
    `const css = ${JSON.stringify(css)};`,
    `if (typeof document !== "undefined" && !document.getElementById(${JSON.stringify(id)})) {`,
    `  const style = document.createElement("style");`,
    `  style.id = ${JSON.stringify(id)};`,
    `  style.textContent = css;`,
    `  document.head.appendChild(style);`,
    `}`,
    `export default css;`,
  ].join("\n");
}

function buildWrapperModule(component: CustomComponentEntry): string {
  const lines = component.cssPaths.map(
    (cssPath) => `import ${JSON.stringify(cssPath)};`,
  );
  lines.push(`export * from ${JSON.stringify(component.entryPath)};`);
  if (component.hasDefaultExport) {
    lines.push(
      `export { default } from ${JSON.stringify(component.entryPath)};`,
    );
  }
  return lines.join("\n");
}

function isCustomComponentEntry(value: unknown): value is CustomComponentEntry {
  if (typeof value !== "object" || value === null) return false;
  return (
    typeof Reflect.get(value, "entryPath") === "string" &&
    Array.isArray(Reflect.get(value, "cssPaths"))
  );
}

export function createCustomComponentsPlugin(
  componentsDir: string | undefined,
): Plugin {
  return {
    name: "pair-mcp-custom-components",
    setup(pluginBuild: PluginBuild): void {
      pluginBuild.onResolve(
        { filter: /^@\/components\// },
        async (args: OnResolveArgs): Promise<OnResolveResult> => {
          if (!componentsDir) {
            return {
              errors: [
                {
                  text: `Custom component "${args.path}" cannot be resolved because no config directory is set.`,
                },
              ],
            };
          }
          const { component, available } =
            await resolveCustomComponentSpecifier(componentsDir, args.path);
          if (!component) {
            const list =
              available.length > 0
                ? `Available: ${available.map((item) => item.importPath).join(", ")}.`
                : `No custom components found in ${componentsDir}.`;
            return {
              errors: [
                {
                  text: `Custom component "${args.path}" not found. ${list}`,
                },
              ],
            };
          }
          if (component.cssPaths.length === 0) {
            return { path: component.entryPath };
          }
          return {
            path: component.entryPath,
            namespace: CUSTOM_COMPONENT_NS,
            pluginData: component,
          };
        },
      );

      pluginBuild.onLoad(
        { filter: /.*/, namespace: CUSTOM_COMPONENT_NS },
        (args: OnLoadArgs): OnLoadResult => {
          if (!isCustomComponentEntry(args.pluginData)) {
            return {
              errors: [
                {
                  text: `Missing metadata for custom component at ${args.path}.`,
                },
              ],
            };
          }
          return {
            contents: buildWrapperModule(args.pluginData),
            resolveDir: dirname(args.pluginData.entryPath),
            loader: "ts",
          };
        },
      );

      pluginBuild.onLoad(
        { filter: /\.css$/ },
        async (args: OnLoadArgs): Promise<OnLoadResult> => {
          const css = await readFile(args.path, "utf8");
          return {
            contents: buildStyleInjectorJs(css),
            loader: "js",
          };
        },
      );
    },
  };
}
