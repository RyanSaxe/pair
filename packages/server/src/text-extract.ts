import { scanJsxSource, scanTemplateLiteral } from "./compiler/js-scan.ts";

const READABLE_PROP_NAMES = new Set([
  "alt",
  "badge",
  "caption",
  "delta",
  "description",
  "detail",
  "emptyText",
  "excerpt",
  "heading",
  "label",
  "message",
  "note",
  "placeholder",
  "question",
  "subtitle",
  "summary",
  "text",
  "title",
]);
const HEADING_PROP_NAMES = new Set(["heading", "subtitle", "title"]);
const ENTITY_MAP: Readonly<Record<string, string>> = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&mdash;": "-",
  "&ndash;": "-",
  "&rarr;": "->",
  "&larr;": "<-",
};
const MAX_JSON_INDEX_DEPTH = 8;
const MAX_JSON_INDEX_CHARS = 8_000;

function decodeBasicEntities(text: string): string {
  return text.replace(
    /&(?:nbsp|amp|lt|gt|quot|#39|apos|mdash|ndash|rarr|larr);/gi,
    (match) => ENTITY_MAP[match.toLowerCase()] ?? match,
  );
}

function normalizeSeparators(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/(?:\s*·\s*){2,}/g, " · ")
    .replace(/^(?:\s*·\s*)+|(?:\s*·\s*)+$/g, "");
}

function extractTsxText(source: string): string {
  const withoutImports = source.replace(
    /^\s*import\s+(?:type\s+)?(?:[^;]*?\s+from\s+)?["'][^"'\n]+["']\s*;?/gm,
    " ",
  );
  const chunks: string[] = [];
  const push = (raw: string): void => {
    const cleaned = decodeBasicEntities(raw).trim();
    if (cleaned.length > 0) chunks.push(cleaned);
  };
  const sep = (): void => {
    if (chunks.length > 0 && chunks.at(-1) !== "·") chunks.push("·");
  };

  scanJsxSource(withoutImports, {
    onOpenTag({ attrs }) {
      for (const [name, attr] of attrs) {
        if (!READABLE_PROP_NAMES.has(name)) continue;
        if (attr.stringValue !== null) {
          push(attr.stringValue);
          if (HEADING_PROP_NAMES.has(name)) sep();
        } else if (attr.exprText?.startsWith("`")) {
          const parts: string[] = [];
          scanTemplateLiteral(attr.exprText, 0, {
            onText: (t) => parts.push(t),
          });
          push(parts.join(" "));
          if (HEADING_PROP_NAMES.has(name)) sep();
        }
      }
    },
    onCloseTag(tagName) {
      if (/^h[1-6]$/i.test(tagName)) sep();
    },
    onJsxText: push,
    onJsxExprText: push,
    onObjectPropString(propName, value) {
      if (READABLE_PROP_NAMES.has(propName)) push(value);
    },
  });
  return normalizeSeparators(chunks.join(" "));
}

function extractHtmlText(raw: string): string {
  const stripped = raw
    .replace(/<script\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/h[1-6]\s*>/gi, " · ")
    .replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, " ");
  return normalizeSeparators(decodeBasicEntities(stripped));
}

function pushJsonStr(
  value: string,
  out: { parts: string[]; len: number },
): void {
  const trimmed = value.trim();
  if (!trimmed || /^data:image\//i.test(trimmed)) return;
  out.parts.push(trimmed);
  out.len += trimmed.length + 1;
}

function collectJsonStrings(
  value: unknown,
  depth: number,
  out: { parts: string[]; len: number },
): void {
  if (depth > MAX_JSON_INDEX_DEPTH || out.len >= MAX_JSON_INDEX_CHARS) return;
  if (typeof value === "string") {
    pushJsonStr(value, out);
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const item of Array.isArray(value) ? value : Object.values(value)) {
    collectJsonStrings(item, depth + 1, out);
    if (out.len >= MAX_JSON_INDEX_CHARS) break;
  }
}

export function extractJsonIndexableText(data: unknown): string {
  if (data === null || data === undefined) return "";
  const out: { parts: string[]; len: number } = { parts: [], len: 0 };
  collectJsonStrings(data, 0, out);
  return out.parts.join(" ").slice(0, MAX_JSON_INDEX_CHARS);
}

export function extractIndexableText(
  content: string,
  kind: "html" | "tsx",
): string {
  return kind === "tsx" ? extractTsxText(content) : extractHtmlText(content);
}
