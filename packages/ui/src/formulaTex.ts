/**
 * Pure TeX annotation helpers for <Formula>: validates part definitions, maps
 * `\part{id}{...}` markers into Temml `\data{part=id,tone=...}` wrappers, and
 * strips `\part{id}{...}` cleanly for clipboard Copy TeX.
 */
const FORMULA_TONES = [
  "blue",
  "amber",
  "green",
  "rose",
  "violet",
  "teal",
] as const;

export type FormulaTone = (typeof FORMULA_TONES)[number];

const MAX_FORMULA_PARTS = FORMULA_TONES.length;

export interface FormulaPart {
  id?: string;
  symbol?: string;
  tex?: string;
  label?: string;
  text?: string;
  description?: string;
  tone?: FormulaTone;
}

export interface ResolvedFormulaPart {
  id: string;
  symbol: string;
  label: string;
  text: string;
  tone: FormulaTone;
}

function isFormulaTone(value: unknown): value is FormulaTone {
  return (
    typeof value === "string" && FORMULA_TONES.some((tone) => tone === value)
  );
}

function stringifyField(value: unknown): string {
  if (typeof value === "string") return value;
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return `${value}`;
  }
  return "";
}

function resolvePartId(
  rawId: unknown,
  index: number,
  usedIds: Set<string>,
): string {
  if (typeof rawId === "string" && rawId.trim().length > 0) {
    const id = rawId.trim();
    if (!/^[\w-]+$/.test(id)) {
      throw new Error(`Invalid formula part id "${rawId}".`);
    }
    if (usedIds.has(id)) {
      throw new Error(`Duplicate formula part id "${id}".`);
    }
    usedIds.add(id);
    return id;
  }
  let candidate = `part-${index}`;
  let suffix = 1;
  while (usedIds.has(candidate)) {
    candidate = `part-${index}-${suffix}`;
    suffix++;
  }
  usedIds.add(candidate);
  return candidate;
}

function resolvePartSymbol(part: FormulaPart): string {
  if (typeof part.symbol === "string") return part.symbol;
  if (typeof part.tex === "string") return part.tex;
  return "";
}

function resolvePartText(part: FormulaPart): string {
  if (part.text !== undefined && part.text !== null) {
    return stringifyField(part.text);
  }
  return stringifyField(part.description);
}

function resolvePartTone(
  rawTone: unknown,
  index: number,
  usedTones: Set<FormulaTone>,
): FormulaTone {
  const tone = isFormulaTone(rawTone)
    ? rawTone
    : (FORMULA_TONES.find((candidate) => !usedTones.has(candidate)) ??
      FORMULA_TONES[index % FORMULA_TONES.length] ??
      "blue");
  usedTones.add(tone);
  return tone;
}

export function resolveFormulaParts(
  parts: readonly FormulaPart[],
): ResolvedFormulaPart[] {
  const validParts = parts.filter(
    (part): part is FormulaPart => typeof part === "object" && part !== null,
  );
  if (validParts.length > MAX_FORMULA_PARTS) {
    throw new Error(
      `Formula supports at most ${MAX_FORMULA_PARTS} annotated parts (received ${validParts.length}). Split complex equations into separate Formula blocks.`,
    );
  }
  const usedIds = new Set<string>();
  const usedTones = new Set<FormulaTone>();

  return validParts.map((part, index) => ({
    id: resolvePartId(part.id, index, usedIds),
    symbol: resolvePartSymbol(part),
    label: stringifyField(part.label),
    text: resolvePartText(part),
    tone: resolvePartTone(part.tone, index, usedTones),
  }));
}

export function rewritePartsToTemmlData(
  tex: string,
  parts: readonly ResolvedFormulaPart[],
): string {
  const safeTex = stringifyField(tex);
  const byId = new Map(parts.map((part) => [part.id, part]));
  return safeTex.replace(/\\part\{([\w-]+)\}/g, (_match, id: string) => {
    const found = byId.get(id);
    if (!found) {
      throw new Error(`\\part{${id}} has no matching entry in parts.`);
    }
    return `\\data{part=${found.id},tone=${found.tone}}`;
  });
}

function isUnescapedBrace(tex: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && tex[i] === "\\"; i--) {
    backslashes++;
  }
  return backslashes % 2 === 0;
}

export function stripPartWrappers(tex: string): string {
  const safeTex = stringifyField(tex);
  let out = "";
  const closers: number[] = [];
  let depth = 0;

  for (let i = 0; i < safeTex.length; i++) {
    const match = /^\\part\{[\w-]+\}\{/.exec(safeTex.slice(i));
    if (match) {
      closers.push(depth);
      depth++;
      i += match[0].length - 1;
      continue;
    }
    const ch = safeTex[i] ?? "";
    if (ch === "{" && isUnescapedBrace(safeTex, i)) {
      depth++;
      out += ch;
    } else if (ch === "}" && isUnescapedBrace(safeTex, i)) {
      depth--;
      if (closers.at(-1) === depth) {
        closers.pop();
      } else {
        out += ch;
      }
    } else {
      out += ch;
    }
  }
  return out;
}
