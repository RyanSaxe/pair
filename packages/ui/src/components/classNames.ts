/**
 * Joins a base @/ui class name with an optional caller-supplied className.
 */
export function cx(base: string, extra?: string | false | null): string {
  const trimmed = typeof extra === "string" ? extra.trim() : "";
  return trimmed.length > 0 ? `${base} ${trimmed}` : base;
}
