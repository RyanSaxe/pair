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

export const readStringOr = (
  rec: Record<string, unknown>,
  key: string,
  fallback: string,
): string => readString(rec, key) ?? fallback;

export const readNonEmptyString = (
  rec: Record<string, unknown>,
  key: string,
): string | null => readString(rec, key) || null;

export const readOptionalString = (
  rec: Record<string, unknown>,
  key: string,
): string | undefined => readString(rec, key) || undefined;

export const readRawString = (raw: unknown): string | undefined =>
  typeof raw === "string" ? raw : undefined;

export const readNonEmptyValue = (raw: unknown): string | undefined =>
  readRawString(raw) || undefined;

export const readTrimmedString = (raw: unknown): string =>
  readRawString(raw)?.trim() ?? "";

export const readOptionalTrimmed = (raw: unknown): string | undefined =>
  readTrimmedString(raw) || undefined;

export const readFirstString = (
  rec: Record<string, unknown>,
  keys: readonly string[],
  fallback = "",
): string => keys.map((key) => readString(rec, key)).find(Boolean) ?? fallback;

export function readBool(
  rec: Record<string, unknown>,
  key: string,
): boolean | undefined {
  const val = rec[key];
  return typeof val === "boolean" ? val : undefined;
}

export const readFiniteNumber = (raw: unknown): number | null =>
  typeof raw === "number" && Number.isFinite(raw) ? raw : null;

export const readFiniteOr = (raw: unknown, fallback: number): number =>
  readFiniteNumber(raw) ?? fallback;

export const readOptionalFiniteNumber = (raw: unknown): number | undefined =>
  readFiniteNumber(raw) ?? undefined;

export const readPositiveInt = (raw: unknown): number | null =>
  typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0 ? raw : null;

export const readOptionalPositiveInt = (raw: unknown): number | undefined =>
  readPositiveInt(raw) ?? undefined;

export const readEnum = <T extends string>(
  raw: unknown,
  allowed: ReadonlySet<T>,
): T | undefined => [...allowed].find((item) => item === raw);

export const readList = <T>(
  raw: unknown,
  parse: (item: unknown) => T | null,
): T[] =>
  Array.isArray(raw) ? raw.map(parse).filter((item) => item !== null) : [];

export function readOptionalList<T>(
  raw: unknown,
  parse: (item: unknown) => T | null,
): T[] | undefined {
  const list = readList(raw, parse);
  return list.length > 0 ? list : undefined;
}

export const readStrings = (raw: unknown): string[] =>
  Array.isArray(raw) ? raw.filter((item) => typeof item === "string") : [];

export function readStringArray(raw: unknown): string[] | undefined {
  const list = readStrings(raw).filter(Boolean);
  return list.length > 0 ? list : undefined;
}
