import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_VENDOR_DIST_DIR = path.resolve(HERE, "..", "dist", "vendor");

interface CachedVendorEntry {
  readonly ino: bigint;
  readonly mtimeNs: bigint;
  readonly size: bigint;
  readonly buf: Buffer;
}

const vendorFileCache = new Map<string, CachedVendorEntry>();

function statVendorOrNull(fullPath: string): {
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

export function readUiVendorFile(relPath: string): Buffer | null {
  const normalized = path.posix.normalize(`/${relPath}`).slice(1);
  if (normalized.length === 0 || normalized.includes("..")) return null;
  const full = path.join(UI_VENDOR_DIST_DIR, normalized);
  if (!full.startsWith(UI_VENDOR_DIST_DIR)) return null;
  const info = statVendorOrNull(full);
  if (!info) {
    vendorFileCache.delete(full);
    return null;
  }
  const cached = vendorFileCache.get(full);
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
    vendorFileCache.delete(full);
    return null;
  }
  vendorFileCache.set(full, {
    ino: info.ino,
    mtimeNs: info.mtimeNs,
    size: info.size,
    buf,
  });
  return buf;
}
