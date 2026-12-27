import { memo, type ReactElement, useRef } from "react";
import { useInlineHtmlReply } from "../hooks/useInlineHtmlReply.ts";

export function isWireIframeMarker(html: string | undefined): boolean {
  const trimmed = html?.trim();
  return trimmed === "1" || trimmed === "<table>";
}

/** Renders sanitized static HTML replies directly in Shadow DOM (zero iframe). */
export const InlineHtmlReply = memo(function InlineHtmlReply(props: {
  readonly html: string;
}): ReactElement {
  const hostRef = useRef<HTMLDivElement | null>(null);
  useInlineHtmlReply(hostRef, props.html);
  return <div ref={hostRef} className="reply-inline ov-min0" />;
});
