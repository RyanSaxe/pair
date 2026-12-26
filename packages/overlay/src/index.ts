import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OVERLAY_DIST_DIR = path.resolve(HERE, "..", "dist");
const MANIFEST_PATH = path.join(OVERLAY_DIST_DIR, "manifest.json");

interface CachedBufferEntry {
  readonly ino: bigint;
  readonly mtimeNs: bigint;
  readonly size: bigint;
  readonly buf: Buffer;
}

interface CachedManifestEntry {
  readonly ino: bigint;
  readonly mtimeNs: bigint;
  readonly size: bigint;
  readonly manifest: Readonly<Record<string, string>>;
}

const fileCache = new Map<string, CachedBufferEntry>();
let manifestCache: CachedManifestEntry | null = null;

function statFileOrNull(fullPath: string): {
  readonly ino: bigint;
  readonly mtimeNs: bigint;
  readonly size: bigint;
} | null {
  try {
    return statSync(fullPath, { bigint: true });
  } catch {
    return null;
  }
}

export function readOverlayDistFile(relPath: string): Buffer | null {
  const normalized = path.posix.normalize(`/${relPath}`).slice(1);
  if (normalized.length === 0 || normalized.includes("..")) return null;
  const full = path.join(OVERLAY_DIST_DIR, normalized);
  if (!full.startsWith(OVERLAY_DIST_DIR)) return null;
  const info = statFileOrNull(full);
  if (!info) {
    fileCache.delete(full);
    return null;
  }
  const cached = fileCache.get(full);
  if (
    cached &&
    cached.ino === info.ino &&
    cached.mtimeNs === info.mtimeNs &&
    cached.size === info.size
  ) {
    return cached.buf;
  }
  let buf: Buffer;
  try {
    buf = readFileSync(full);
  } catch {
    fileCache.delete(full);
    return null;
  }
  fileCache.set(full, {
    ino: info.ino,
    mtimeNs: info.mtimeNs,
    size: info.size,
    buf,
  });
  return buf;
}

function parseManifest(raw: string): Readonly<Record<string, string>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === "string" && value.length > 0) {
      out[key] = value;
    }
  }
  return out;
}

export function getOverlayAssetManifest(): Readonly<Record<string, string>> {
  const info = statFileOrNull(MANIFEST_PATH);
  if (!info) {
    manifestCache = null;
    return {};
  }
  if (
    manifestCache &&
    manifestCache.ino === info.ino &&
    manifestCache.mtimeNs === info.mtimeNs &&
    manifestCache.size === info.size
  ) {
    return manifestCache.manifest;
  }
  try {
    const manifest = parseManifest(readFileSync(MANIFEST_PATH, "utf8"));
    manifestCache = {
      ino: info.ino,
      mtimeNs: info.mtimeNs,
      size: info.size,
      manifest,
    };
    return manifest;
  } catch {
    manifestCache = null;
    return {};
  }
}

export function getOverlayAssetHash(name: string): string | undefined {
  const manifest = getOverlayAssetManifest();
  return Object.hasOwn(manifest, name) ? manifest[name] : undefined;
}
