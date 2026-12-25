/** CSS Custom Highlight API access that does nothing where it is unsupported. */

export const supportsHighlights = (): boolean =>
  typeof CSS !== "undefined" &&
  "highlights" in CSS &&
  typeof Highlight !== "undefined";

/** Paints `ranges` under `name`, or clears it when there are none. */
export function setHighlight(name: string, ranges: readonly Range[]): void {
  if (!supportsHighlights()) return;
  if (ranges.length > 0) CSS.highlights.set(name, new Highlight(...ranges));
  else CSS.highlights.delete(name);
}
