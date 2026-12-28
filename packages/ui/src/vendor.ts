import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const UI_VENDOR_DIST_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "dist",
  "vendor",
);

interface CachedVendorEntry {
  readonly ino: bigint;
  readonly mtimeNs: bigint;
  readonly size: bigint;
  readonly buf: Buffer;
}

const vendorFileCache = new Map<string, CachedVendorEntry>();

export function readUiVendorFile(relPath: string): Buffer | null {
  const normalized = path.posix.normalize(`/${relPath}`).slice(1);
  if (normalized.length === 0 || normalized.includes("..")) return null;
  const full = path.join(UI_VENDOR_DIST_DIR, normalized);
  if (!full.startsWith(UI_VENDOR_DIST_DIR)) return null;
  try {
    const info = statSync(full, { bigint: true });
    const cached = vendorFileCache.get(full);
    if (
      cached &&
      cached.ino === info.ino &&
      cached.mtimeNs === info.mtimeNs &&
      cached.size === info.size
    ) {
      return cached.buf;
    }
    const buf = readFileSync(full);
    vendorFileCache.set(full, {
      ino: info.ino,
      mtimeNs: info.mtimeNs,
      size: info.size,
      buf,
    });
    return buf;
  } catch {
    vendorFileCache.delete(full);
    return null;
  }
}
