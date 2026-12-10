import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const UI_VENDOR_DIST_DIR = path.resolve(HERE, "..", "dist", "vendor");

export function readUiVendorFile(relPath: string): Buffer | null {
  const normalized = path.posix.normalize(`/${relPath}`).slice(1);
  if (normalized.length === 0 || normalized.includes("..")) return null;
  const full = path.join(UI_VENDOR_DIST_DIR, normalized);
  if (!full.startsWith(UI_VENDOR_DIST_DIR)) return null;
  if (!existsSync(full)) return null;
  return readFileSync(full);
}
