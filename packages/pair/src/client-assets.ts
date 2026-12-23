import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAIR_CLIENT_DIST_DIR = path.resolve(HERE, "..", "dist", "client");
const PAIR_CARDS_SRC_PATH = path.resolve(
  HERE,
  "..",
  "src",
  "styles",
  "cards.css",
);

let cachedManifest: Readonly<Record<string, string>> | null = null;

export function readPairClientAsset(relPath: string): Buffer | null {
  const normalized = path.posix.normalize(`/${relPath}`).slice(1);
  if (normalized.length === 0 || normalized.includes("..")) return null;
  const full = path.join(PAIR_CLIENT_DIST_DIR, normalized);
  if (!full.startsWith(`${PAIR_CLIENT_DIST_DIR}${path.sep}`)) return null;
  if (!existsSync(full)) return null;
  return readFileSync(full);
}

function parseStringMap(raw: unknown): Record<string, string> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string" && value.length > 0) out[key] = value;
  }
  return out;
}

export function getPairClientManifest(): Readonly<Record<string, string>> {
  if (cachedManifest) return cachedManifest;
  const raw = readPairClientAsset("manifest.json");
  if (!raw) return {};
  try {
    const out = parseStringMap(JSON.parse(raw.toString("utf8")));
    if (Object.keys(out).length > 0) cachedManifest = out;
    return out;
  } catch {
    return {};
  }
}

export function pairClientAssetUrl(fileName: "shell.js" | "shell.css"): string {
  const hash = getPairClientManifest()[fileName];
  return hash
    ? `/__pair/pair-shell/${fileName}?v=${encodeURIComponent(hash)}`
    : `/__pair/pair-shell/${fileName}`;
}

export function getPairShellVersion(): string {
  const manifest = getPairClientManifest();
  const jsHash = manifest["shell.js"] ?? "dev";
  const cssHash = manifest["shell.css"] ?? "dev";
  return `${jsHash}-${cssHash}`;
}

function loadPairCardsCss(): string {
  const built = readPairClientAsset("cards.css");
  if (built) return built.toString("utf8");
  if (existsSync(PAIR_CARDS_SRC_PATH)) {
    return readFileSync(PAIR_CARDS_SRC_PATH, "utf8");
  }
  return "";
}

export const PAIR_CARDS_CSS = loadPairCardsCss();
