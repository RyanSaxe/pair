#!/usr/bin/env node
/**
 * Lightweight TypeScript-AST unused-export checker across all workspace
 * packages. Treats package entrypoints (`exports`, `bin`, `entry.tsx`,
 * `client/entry.ts`) as public roots and reports any non-root export in
 * `packages/<pkg>/src/**` that is never imported by any workspace source,
 * test, or script.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import ts from "typescript";

const SOURCE_EXTS = new Set([".ts", ".tsx"]);
const SCAN_DIRS = ["packages", "tests", "scripts"];
const PKG_SRC_RE = /^packages\/[^/]+\/src\/.*\.tsx?$/;

function collectTsFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist") continue;
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      collectTsFiles(full, out);
    } else if (SOURCE_EXTS.has(path.extname(entry))) {
      out.push(path.resolve(full));
    }
  }
  return out;
}

function resolveDistToSrc(pkgDir, relDist) {
  if (typeof relDist !== "string") return null;
  const base = relDist.replace(/^\.\/dist\//, "src/").replace(/\.js$/, "");
  for (const ext of [".ts", ".tsx"]) {
    const candidate = path.resolve(pkgDir, `${base}${ext}`);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function walkManifestTargets(pkgDir, value, out) {
  if (typeof value === "string") {
    const src = resolveDistToSrc(pkgDir, value);
    if (src) out.add(src);
    return;
  }
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) {
      walkManifestTargets(pkgDir, child, out);
    }
  }
}

function readPackageDirs(rootDir) {
  const pkgsDir = path.join(rootDir, "packages");
  const out = [];
  for (const pkg of readdirSync(pkgsDir)) {
    const pkgDir = path.join(pkgsDir, pkg);
    const manifestPath = path.join(pkgDir, "package.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    out.push({ pkgDir, manifest });
  }
  return out;
}

function collectPackageEntrypoints(packages) {
  const roots = new Set();
  for (const { pkgDir, manifest } of packages) {
    walkManifestTargets(pkgDir, manifest.exports, roots);
    walkManifestTargets(pkgDir, manifest.bin, roots);
    for (const extra of ["src/entry.tsx", "src/client/entry.ts"]) {
      const full = path.resolve(pkgDir, extra);
      if (existsSync(full)) roots.add(full);
    }
  }
  return roots;
}

function buildPackageMap(packages) {
  const map = new Map();
  for (const { pkgDir, manifest } of packages) {
    for (const [sub, target] of Object.entries(manifest.exports ?? {})) {
      const spec =
        sub === "."
          ? manifest.name
          : `${manifest.name}/${sub.replace(/^\.\//, "")}`;
      const def = typeof target === "string" ? target : target?.default;
      const src = resolveDistToSrc(pkgDir, def);
      if (src) map.set(spec, src);
    }
  }
  return map;
}

function resolveImportPath(fromFile, spec, pkgMap) {
  if (pkgMap.has(spec)) return pkgMap.get(spec);
  if (!spec.startsWith(".")) return null;
  const raw = path.resolve(path.dirname(fromFile), spec);
  if (existsSync(raw) && statSync(raw).isFile()) return raw;
  const stripped = raw.replace(/\.(js|jsx|mjs|cjs)$/, "");
  for (const cand of [
    `${stripped}.ts`,
    `${stripped}.tsx`,
    path.join(stripped, "index.ts"),
    path.join(stripped, "index.tsx"),
  ]) {
    if (existsSync(cand) && statSync(cand).isFile()) return cand;
  }
  return null;
}

function lineOf(sf, node) {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function hasModifier(node, kind) {
  return Boolean(node.modifiers?.some((m) => m.kind === kind));
}

function collectExportedDeclNames(sf, stmt, out) {
  if (hasModifier(stmt, ts.SyntaxKind.DefaultKeyword)) {
    out.push({ name: "default", line: lineOf(sf, stmt), kind: "decl" });
    return;
  }
  if (ts.isVariableStatement(stmt)) {
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name)) {
        out.push({
          name: decl.name.text,
          line: lineOf(sf, decl),
          kind: "decl",
        });
      }
    }
    return;
  }
  if ("name" in stmt && stmt.name && ts.isIdentifier(stmt.name)) {
    out.push({
      name: stmt.name.text,
      line: lineOf(sf, stmt.name),
      kind: "decl",
    });
  }
}

function collectDeclaredExports(sf) {
  const declared = [];
  for (const stmt of sf.statements) {
    if (ts.isExportAssignment(stmt)) {
      declared.push({ name: "default", line: lineOf(sf, stmt), kind: "decl" });
    } else if (ts.isExportDeclaration(stmt) && stmt.exportClause) {
      if (ts.isNamedExports(stmt.exportClause)) {
        const kind = stmt.moduleSpecifier ? "reexport" : "named";
        for (const el of stmt.exportClause.elements) {
          declared.push({ name: el.name.text, line: lineOf(sf, el), kind });
        }
      }
    } else if (hasModifier(stmt, ts.SyntaxKind.ExportKeyword)) {
      collectExportedDeclNames(sf, stmt, declared);
    }
  }
  return declared;
}

function markUsed(usedByFile, target, name) {
  let set = usedByFile.get(target);
  if (!set) {
    set = new Set();
    usedByFile.set(target, set);
  }
  set.add(name);
}

function recordImportDecl(stmt, ctx) {
  if (!ts.isStringLiteral(stmt.moduleSpecifier)) return;
  const target = resolveImportPath(
    ctx.file,
    stmt.moduleSpecifier.text,
    ctx.pkgMap,
  );
  if (!target || !stmt.importClause) return;
  if (stmt.importClause.name) markUsed(ctx.usedByFile, target, "default");
  const bindings = stmt.importClause.namedBindings;
  if (!bindings) return;
  if (ts.isNamespaceImport(bindings)) {
    ctx.starUsedFiles.add(target);
    return;
  }
  for (const el of bindings.elements) {
    markUsed(ctx.usedByFile, target, (el.propertyName ?? el.name).text);
  }
}

function recordReexportDecl(stmt, ctx) {
  if (!stmt.moduleSpecifier || !ts.isStringLiteral(stmt.moduleSpecifier)) {
    return;
  }
  const target = resolveImportPath(
    ctx.file,
    stmt.moduleSpecifier.text,
    ctx.pkgMap,
  );
  if (!target) return;
  if (!stmt.exportClause) {
    ctx.starUsedFiles.add(target);
    return;
  }
  if (ts.isNamedExports(stmt.exportClause)) {
    for (const el of stmt.exportClause.elements) {
      markUsed(ctx.usedByFile, target, (el.propertyName ?? el.name).text);
    }
  }
}

function scanSourceFileImports(sf, ctx) {
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt)) recordImportDecl(stmt, ctx);
    else if (ts.isExportDeclaration(stmt)) recordReexportDecl(stmt, ctx);
  }
}

function parseWorkspaceFiles(rootDir, pkgMap) {
  const allFiles = [];
  for (const dir of SCAN_DIRS) {
    collectTsFiles(path.join(rootDir, dir), allFiles);
  }
  const parsed = new Map();
  const usedByFile = new Map();
  const starUsedFiles = new Set();
  for (const file of allFiles) {
    const raw = readFileSync(file, "utf8");
    const sf = ts.createSourceFile(
      file,
      raw,
      ts.ScriptTarget.ES2024,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    parsed.set(file, sf);
    scanSourceFileImports(sf, { file, pkgMap, usedByFile, starUsedFiles });
  }
  return { parsed, usedByFile, starUsedFiles };
}

export function findUnusedExports(rootDir = process.cwd()) {
  const packages = readPackageDirs(rootDir);
  const pkgMap = buildPackageMap(packages);
  const entryRoots = collectPackageEntrypoints(packages);
  const { parsed, usedByFile, starUsedFiles } = parseWorkspaceFiles(
    rootDir,
    pkgMap,
  );
  const unused = [];
  for (const [file, sf] of parsed.entries()) {
    const rel = path.relative(rootDir, file).split(path.sep).join("/");
    if (
      !PKG_SRC_RE.test(rel) ||
      entryRoots.has(file) ||
      starUsedFiles.has(file)
    ) {
      continue;
    }
    const used = usedByFile.get(file) ?? new Set();
    for (const exp of collectDeclaredExports(sf)) {
      if (!used.has(exp.name)) {
        unused.push({
          file: rel,
          line: exp.line,
          name: exp.name,
          kind: exp.kind,
        });
      }
    }
  }
  return unused.toSorted(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line,
  );
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  const unused = findUnusedExports(process.cwd());
  if (unused.length > 0) {
    for (const item of unused) {
      process.stderr.write(
        `${item.file}:${item.line}: unused export "${item.name}" (${item.kind})\n`,
      );
    }
    process.stderr.write(`\nTotal unused exports: ${unused.length}\n`);
    process.exit(1);
  }
}
