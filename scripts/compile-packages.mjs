/**
 * Compiles every workspace package's Node-facing TypeScript sources under
 * packages/<dir>/src into publishable ESM .js and .d.ts files, written to the
 * directory distDirFor(dir) returns, using TypeScript's
 * rewriteRelativeImportExtensions.
 */
import { chmod, readdir } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";

const PACKAGES = [
  {
    dir: "protocol",
    entries: [
      "src/index.ts",
      "src/compat/types.ts",
      "src/compat/theme.ts",
      "src/compat/format.ts",
      "src/compat/user-theme.ts",
    ],
  },
  { dir: "wake", entries: ["src/index.ts"] },
  { dir: "overlay", entries: ["src/index.ts"], preserveDist: true },
  {
    dir: "ui",
    entries: ["src/index.ts", "src/radix.ts", "src/vendor.ts", "src/mount.ts"],
    preserveDist: true,
  },
  { dir: "server", entries: ["src/index.ts"] },
  {
    dir: "mcp",
    entries: ["src/index.ts", "src/cli.ts"],
    bins: ["dist/cli.js"],
  },
  {
    dir: "pair",
    entries: ["src/index.ts", "src/cli.ts", "src/mcp-cli.ts"],
    bins: ["dist/cli.js", "dist/mcp-cli.js"],
    preserveDist: true,
  },
];

export const WORKSPACE_PACKAGE_DIRS = PACKAGES.map((pkg) => pkg.dir);

const PATH_MAP = {
  "@ryansaxe/pair-protocol": ["./packages/protocol/src/index.ts"],
  "@ryansaxe/pair-protocol/overlay-types": [
    "./packages/protocol/src/compat/types.ts",
  ],
  "@ryansaxe/pair-protocol/page-theme": [
    "./packages/protocol/src/compat/theme.ts",
  ],
  "@ryansaxe/pair-protocol/format": [
    "./packages/protocol/src/compat/format.ts",
  ],
  "@ryansaxe/pair-protocol/user-theme": [
    "./packages/protocol/src/compat/user-theme.ts",
  ],
  "@ryansaxe/pair-wake": ["./packages/wake/src/index.ts"],
  "@ryansaxe/pair-overlay": ["./packages/overlay/src/index.ts"],
  "@ryansaxe/pair-ui": ["./packages/ui/src/index.ts"],
  "@ryansaxe/pair-ui/radix": ["./packages/ui/src/radix.ts"],
  "@ryansaxe/pair-ui/vendor": ["./packages/ui/src/vendor.ts"],
  "@ryansaxe/pair-ui/mount": ["./packages/ui/src/mount.ts"],
  "@ryansaxe/pair-server": ["./packages/server/src/index.ts"],
  "@ryansaxe/pair-mcp": ["./packages/mcp/src/index.ts"],
  "@ryansaxe/pair": ["./packages/pair/src/index.ts"],
};

async function collectTsFiles(dir) {
  const results = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectTsFiles(full)));
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      results.push(full);
    }
  }
  return results;
}

function formatDiagnostics(diagnostics) {
  const host = {
    getCurrentDirectory: () => process.cwd(),
    getCanonicalFileName: (f) => f,
    getNewLine: () => "\n",
  };
  return ts.formatDiagnosticsWithColorAndContext(diagnostics, host);
}

export async function compileWorkspacePackages(rootDir, distDirFor) {
  let emittedFiles = 0;
  for (const pkg of PACKAGES) {
    const pkgDir = path.resolve(rootDir, "packages", pkg.dir);
    const srcDir = path.join(pkgDir, "src");
    const distDir = distDirFor(pkg.dir);
    const rootNames = pkg.preserveDist
      ? pkg.entries.map((rel) => path.join(pkgDir, rel))
      : await collectTsFiles(srcDir);

    const options = {
      target: ts.ScriptTarget.ES2024,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      lib: ["lib.es2024.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
      types: ["node"],
      jsx: ts.JsxEmit.ReactJSX,
      strict: true,
      noUncheckedIndexedAccess: true,
      verbatimModuleSyntax: true,
      erasableSyntaxOnly: true,
      rewriteRelativeImportExtensions: true,
      skipLibCheck: true,
      declaration: true,
      declarationMap: false,
      sourceMap: false,
      rootDir: srcDir,
      outDir: distDir,
      baseUrl: rootDir,
      paths: PATH_MAP,
    };

    const program = ts.createProgram({ rootNames, options });
    const emitResult = program.emit(undefined, (fileName, text) => {
      const resolved = path.resolve(fileName);
      if (!resolved.startsWith(distDir + path.sep)) return;
      ts.sys.writeFile(resolved, text);
      emittedFiles += 1;
    });
    // TypeScript emits JavaScript even for a syntax error, and that broken
    // output would be swapped in under the running hub.
    const diagnostics = [
      ...program.getSyntacticDiagnostics(),
      ...emitResult.diagnostics,
    ].filter((d) => d.category === ts.DiagnosticCategory.Error);
    if (diagnostics.length > 0) {
      throw new Error(
        `Failed compiling packages/${pkg.dir}:\n${formatDiagnostics(diagnostics)}`,
      );
    }
    for (const bin of pkg.bins ?? []) {
      await chmod(path.join(distDir, path.relative("dist", bin)), 0o755);
    }
  }
  return emittedFiles;
}
