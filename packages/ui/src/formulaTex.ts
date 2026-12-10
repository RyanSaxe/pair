/**
 * Pure TeX annotation helpers for <Formula>: validates part definitions, maps
 * `\part{id}{...}` markers into Temml `\data{part=id,tone=...}` wrappers, and
 * strips `\part{id}{...}` cleanly for clipboard Copy TeX.
 */
export const FORMULA_TONES = [
  "blue",
  "amber",
  "green",
  "rose",
  "violet",
  "teal",
] as const;

export type FormulaTone = (typeof FORMULA_TONES)[number];

export const MAX_FORMULA_PARTS = FORMULA_TONES.length;

export interface FormulaPart {
  id: string;
  symbol: string;
  label: string;
  text: string;
  tone?: FormulaTone;
}

export interface ResolvedFormulaPart extends FormulaPart {
  tone: FormulaTone;
}

export function resolveFormulaParts(
  parts: readonly FormulaPart[],
): ResolvedFormulaPart[] {
  if (parts.length > MAX_FORMULA_PARTS) {
    throw new Error(
      `Formula supports at most ${MAX_FORMULA_PARTS} annotated parts (received ${parts.length}). Split complex equations into separate Formula blocks.`,
    );
  }
  const usedIds = new Set<string>();
  const usedTones = new Set<FormulaTone>();

  return parts.map((part, index) => {
    const id = part.id.trim();
    if (!/^[\w-]+$/.test(id)) {
      throw new Error(`Invalid formula part id "${part.id}".`);
    }
    if (usedIds.has(id)) {
      throw new Error(`Duplicate formula part id "${id}".`);
    }
    usedIds.add(id);

    const tone =
      part.tone ??
      FORMULA_TONES.find((candidate) => !usedTones.has(candidate)) ??
      FORMULA_TONES[index % FORMULA_TONES.length] ??
      "blue";
    usedTones.add(tone);
    return { ...part, id, tone };
  });
}

export function rewritePartsToTemmlData(
  tex: string,
  parts: readonly ResolvedFormulaPart[],
): string {
  const byId = new Map(parts.map((part) => [part.id, part]));
  return tex.replace(/\\part\{([\w-]+)\}/g, (_match, id: string) => {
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
  let out = "";
  const closers: number[] = [];
  let depth = 0;

  for (let i = 0; i < tex.length; i++) {
    const match = /^\\part\{[\w-]+\}\{/.exec(tex.slice(i));
    if (match) {
      closers.push(depth);
      depth++;
      i += match[0].length - 1;
      continue;
    }
    const ch = tex[i] ?? "";
    if (ch === "{" && isUnescapedBrace(tex, i)) {
      depth++;
      out += ch;
    } else if (ch === "}" && isUnescapedBrace(tex, i)) {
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
