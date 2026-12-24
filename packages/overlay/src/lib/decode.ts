/**
 * Shared runtime JSON record and field decoders for untrusted overlay API
 * payloads, storage entries, postMessage events, and host-supplied configs.
 */

export function toRecord(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  return { ...raw };
}

export function parseJsonRecord(raw: string): Record<string, unknown> | null {
  try {
    return toRecord(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function readString(
  rec: Record<string, unknown>,
  key: string,
): string | null {
  const val = rec[key];
  return typeof val === "string" ? val : null;
}

export function readStringOr(
  rec: Record<string, unknown>,
  key: string,
  fallback: string,
): string {
  const val = rec[key];
  return typeof val === "string" ? val : fallback;
}

export function readNonEmptyString(
  rec: Record<string, unknown>,
  key: string,
): string | null {
  const val = rec[key];
  return typeof val === "string" && val.length > 0 ? val : null;
}

export function readOptionalString(
  rec: Record<string, unknown>,
  key: string,
): string | undefined {
  return readNonEmptyString(rec, key) ?? undefined;
}

export function readRawString(raw: unknown): string | undefined {
  return typeof raw === "string" ? raw : undefined;
}

export function readNonEmptyValue(raw: unknown): string | undefined {
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

export function readTrimmedString(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}

export function readOptionalTrimmed(raw: unknown): string | undefined {
  const value = readTrimmedString(raw);
  return value || undefined;
}

export function readFirstString(
  rec: Record<string, unknown>,
  keys: readonly string[],
  fallback = "",
): string {
  for (const key of keys) {
    const val = rec[key];
    if (typeof val === "string" && val.length > 0) return val;
  }
  return fallback;
}

export function readBool(
  rec: Record<string, unknown>,
  key: string,
): boolean | undefined {
  const val = rec[key];
  return typeof val === "boolean" ? val : undefined;
}

export function readFiniteNumber(raw: unknown): number | null {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}

export function readFiniteOr(raw: unknown, fallback: number): number {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : fallback;
}

export function readOptionalFiniteNumber(raw: unknown): number | undefined {
  return readFiniteNumber(raw) ?? undefined;
}

export function readPositiveInt(raw: unknown): number | null {
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0
    ? raw
    : null;
}

export function readOptionalPositiveInt(raw: unknown): number | undefined {
  return readPositiveInt(raw) ?? undefined;
}

export function readEnum<T extends string>(
  raw: unknown,
  allowed: ReadonlySet<T>,
): T | undefined {
  if (typeof raw !== "string") return undefined;
  for (const item of allowed) {
    if (item === raw) return item;
  }
  return undefined;
}

export function readList<T>(
  raw: unknown,
  parse: (item: unknown) => T | null,
): T[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(parse).filter((item): item is T => item !== null);
}

export function readOptionalList<T>(
  raw: unknown,
  parse: (item: unknown) => T | null,
): T[] | undefined {
  const list = readList(raw, parse);
  return list.length > 0 ? list : undefined;
}

export function readStringArray(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw.filter(
    (item): item is string => typeof item === "string" && item.length > 0,
  );
  return list.length > 0 ? list : undefined;
}

export function readStrings(raw: unknown): string[] {
  return Array.isArray(raw)
    ? raw.filter((item): item is string => typeof item === "string")
    : [];
}
