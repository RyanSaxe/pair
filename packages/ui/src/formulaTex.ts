/**
 * Pure TeX annotation helpers for <Formula>: validates part definitions, maps
 * `\part{id}{...}` into Temml `\data{part=id,tone=...}` wrappers, parses tones,
 * and strips `\part{id}{...}` cleanly for clipboard Copy TeX.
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

export interface FormulaPart {
  id?: string;
  symbol?: string;
  tex?: string;
  label?: string;
  text?: string;
  description?: string;
  tone?: FormulaTone;
}

interface ResolvedFormulaPart {
  id: string;
  symbol: string;
  label: string;
  text: string;
  tone: FormulaTone;
}

const isFormulaTone = (value: unknown): value is FormulaTone =>
  typeof value === "string" && FORMULA_TONES.some((t) => t === value);

export function parseToneAttr(target: EventTarget | null): FormulaTone | null {
  if (!(target instanceof Element)) return null;
  const raw = target.closest("[data-tone]")?.getAttribute("data-tone");
  return isFormulaTone(raw) ? raw : null;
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
    if (usedIds.has(id)) throw new Error(`Duplicate formula part id "${id}".`);
    usedIds.add(id);
    return id;
  }
  let candidate = `part-${index}`;
  for (let suffix = 1; usedIds.has(candidate); suffix += 1) {
    candidate = `part-${index}-${suffix}`;
  }
  usedIds.add(candidate);
  return candidate;
}

const readStr = (v: unknown): string | undefined =>
  typeof v === "string" ? v : undefined;

export function resolveFormulaParts(
  parts: readonly FormulaPart[],
): ResolvedFormulaPart[] {
  const valid = parts.filter(
    (p): p is FormulaPart => typeof p === "object" && p !== null,
  );
  if (valid.length > FORMULA_TONES.length) {
    throw new Error(
      `Formula supports at most ${FORMULA_TONES.length} annotated parts (received ${valid.length}). Split complex equations into separate Formula blocks.`,
    );
  }
  const usedIds = new Set<string>();
  const usedTones = new Set<FormulaTone>();

  return valid.map((part, index) => {
    const tone = isFormulaTone(part.tone)
      ? part.tone
      : (FORMULA_TONES.find((c) => !usedTones.has(c)) ??
        FORMULA_TONES[index % FORMULA_TONES.length] ??
        "blue");
    usedTones.add(tone);
    return {
      id: resolvePartId(part.id, index, usedIds),
      symbol: readStr(part.symbol) ?? readStr(part.tex) ?? "",
      label: stringifyField(part.label),
      text: stringifyField(part.text ?? part.description),
      tone,
    };
  });
}

export function rewritePartsToTemmlData(
  tex: string,
  parts: readonly ResolvedFormulaPart[],
): string {
  const byId = new Map(parts.map((part) => [part.id, part]));
  return stringifyField(tex).replace(
    /\\part\{([\w-]+)\}/g,
    (_match, id: string) => {
      const found = byId.get(id);
      if (!found) {
        throw new Error(`\\part{${id}} has no matching entry in parts.`);
      }
      return `\\data{part=${found.id},tone=${found.tone}}`;
    },
  );
}

function isUnescaped(tex: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && tex[i] === "\\"; i -= 1) backslashes += 1;
  return backslashes % 2 === 0;
}

export function stripPartWrappers(tex: string): string {
  const safe = stringifyField(tex);
  let out = "";
  const closers: number[] = [];
  let depth = 0;
  for (let i = 0; i < safe.length; i += 1) {
    const match = /^\\part\{[\w-]+\}\{/.exec(safe.slice(i));
    if (match) {
      closers.push(depth);
      depth += 1;
      i += match[0].length - 1;
      continue;
    }
    const ch = safe[i] ?? "";
    if (ch === "{" && isUnescaped(safe, i)) {
      depth += 1;
      out += ch;
    } else if (ch === "}" && isUnescaped(safe, i)) {
      depth -= 1;
      if (closers.at(-1) === depth) closers.pop();
      else out += ch;
    } else {
      out += ch;
    }
  }
  return out;
}
