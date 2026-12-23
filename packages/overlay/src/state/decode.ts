/**
 * Shared runtime JSON record and field decoders for untrusted overlay API
 * payloads and host-supplied configs.
 */

export function toRecord(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  return { ...raw };
}

export function readString(
  rec: Record<string, unknown>,
  key: string,
): string | null {
  const val = rec[key];
  return typeof val === "string" ? val : null;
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

export function readTrimmedString(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}

export function readOptionalTrimmed(raw: unknown): string | undefined {
  const value = readTrimmedString(raw);
  return value || undefined;
}

export function readFiniteNumber(raw: unknown): number | null {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}

export function readOptionalFiniteNumber(raw: unknown): number | undefined {
  return readFiniteNumber(raw) ?? undefined;
}

export function readOptionalPositiveInt(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0
    ? raw
    : undefined;
}

export function readList<T>(
  raw: unknown,
  parse: (item: unknown) => T | null,
): T[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(parse).filter((item): item is T => item !== null);
}
