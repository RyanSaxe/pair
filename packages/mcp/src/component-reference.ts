/**
 * Builds the get_component_reference tool text from references/components.md,
 * so the MCP tool and the MCP resource share one source.
 */
const COMPONENTS_HEADING = "## `@/ui` components for TSX artifacts";
const GUIDELINES_HEADING = "## Authoring guidelines";

interface ComponentEntry {
  readonly names: readonly string[];
  readonly group: string;
  readonly text: string;
}

function sliceSection(markdown: string, heading: string): string {
  const start = markdown.indexOf(`${heading}\n`);
  if (start === -1) {
    throw new Error(`Component reference has no "${heading}" section.`);
  }
  const body = markdown.slice(start + heading.length + 1);
  const end = body.search(/^## /m);
  return end === -1 ? body : body.slice(0, end);
}

function extractBullets(section: string): string[] {
  return section.match(/^- .*(?:\n {2}.*)*/gm) ?? [];
}

function parseEntryNames(bullet: string): string[] {
  const lead = /^- (`[^`]+`(?: and `[^`]+`)*):/.exec(bullet)?.[1] ?? "";
  return [...lead.matchAll(/`(\w+)[^`]*`/g)].flatMap((match) => match[1] ?? []);
}

function parseComponentEntries(markdown: string): ComponentEntry[] {
  return sliceSection(markdown, COMPONENTS_HEADING)
    .split(/^### /m)
    .slice(1)
    .flatMap((part) => {
      const group = part.slice(0, part.indexOf("\n"));
      return extractBullets(part)
        .map((text) => ({ names: parseEntryNames(text), group, text }))
        .filter((entry) => entry.names.length > 0);
    });
}

function formatIndex(entries: readonly ComponentEntry[]): string {
  const groups = [...new Set(entries.map((entry) => entry.group))];
  return groups
    .map((group) => {
      const names = entries
        .filter((entry) => entry.group === group)
        .flatMap((entry) => entry.names);
      return `- ${group}: ${names.map((name) => `\`${name}\``).join(", ")}`;
    })
    .join("\n");
}

function formatFullReference(
  markdown: string,
  entries: readonly ComponentEntry[],
): string {
  return [
    '# Available `"@/ui"` components',
    "Pass `component` with one of these names to read only its props, examples, and craft rules.",
    formatIndex(entries),
    markdown.trim(),
  ].join("\n\n");
}

function formatComponentEntry(markdown: string, entry: ComponentEntry): string {
  const usesComponent = new RegExp(`\\b(?:${entry.names.join("|")})\\b`);
  const examples = (
    sliceSection(markdown, COMPONENTS_HEADING).match(
      /^```tsx\n[\s\S]*?^```$/gm,
    ) ?? []
  ).filter((example) => usesComponent.test(example));
  const rules = extractBullets(
    sliceSection(markdown, GUIDELINES_HEADING),
  ).filter((rule) => entry.names.some((name) => rule.includes(`\`${name}\``)));

  return [
    `# ${entry.names.join(" and ")}`,
    `\`import { ${entry.names.join(", ")} } from "@/ui";\``,
    entry.text,
    ...(examples.length > 0 ? ["## Examples", ...examples] : []),
    ...(rules.length > 0 ? ["## Craft rules", rules.join("\n")] : []),
    "Call `get_component_reference` without `component` for every component, theme token, and authoring guideline.",
  ].join("\n\n");
}

export function buildComponentReference(
  markdown: string,
  component?: string,
): string {
  const entries = parseComponentEntries(markdown);
  if (component === undefined) return formatFullReference(markdown, entries);

  const wanted = component.toLowerCase();
  const entry = entries.find((candidate) =>
    candidate.names.some((name) => name.toLowerCase() === wanted),
  );
  if (!entry) {
    const validNames = entries.flatMap((candidate) => candidate.names);
    throw new Error(
      `Unknown "@/ui" component "${component}". Valid names: ${validNames.join(", ")}.`,
    );
  }
  return formatComponentEntry(markdown, entry);
}
