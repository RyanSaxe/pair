/**
 * Borderless, theme-synced, auto-sizing iframe embed for rich agent thread
 * replies (`tsx` components from @/ui or @/components/<name>, and arbitrary
 * `html` with CSS, SVG, or interactive widgets).
 */
import type { ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import { useReplyFrame } from "../hooks/useReplyFrame.ts";
import { resolveReplyBase } from "../transport.ts";

export interface ReplyFrameProps {
  apiBase: string;
  threadId: string;
  messageId: string;
  kind: "html" | "tsx";
  theme: "light" | "dark";
  onHeightChange?: (height: number) => void;
}

function buildReplyUrl(props: ReplyFrameProps, frameId: string): string {
  const replyBase = resolveReplyBase(props.apiBase);
  const path = `${replyBase}/${encodeURIComponent(props.threadId)}/${encodeURIComponent(props.messageId)}`;
  const params = new URLSearchParams({
    kind: props.kind,
    theme: props.theme,
    frameId,
  });
  return `${path}?${params.toString()}`;
}

export function ReplyFrame(props: ReplyFrameProps): ReactElement {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const onHeightChangeRef = useRef(props.onHeightChange);
  const frameId = `${props.threadId}:${props.messageId}:${props.kind}`;
  const { height, measured, revealed, onLoaded } = useReplyFrame(
    iframeRef,
    frameId,
    props.theme,
  );
  const [initialTheme] = useState(() => props.theme);
  const src = buildReplyUrl({ ...props, theme: initialTheme }, frameId);
  // Links open in new tabs, and a tab that kept this sandbox would have an
  // opaque origin whose posts the hub rejects.
  const sandbox = "allow-scripts allow-popups allow-popups-to-escape-sandbox";

  useEffect(() => {
    onHeightChangeRef.current = props.onHeightChange;
  }, [props.onHeightChange]);

  useEffect(() => {
    if (measured) onHeightChangeRef.current?.(height);
  }, [height, measured]);

  return (
    <iframe
      ref={iframeRef}
      className="reply-frame"
      data-reply-kind={props.kind}
      data-measured={measured ? "true" : "false"}
      data-revealed={revealed ? "true" : "false"}
      src={src}
      sandbox={sandbox}
      scrolling="no"
      title={
        props.kind === "tsx" ? "Interactive component reply" : "Rich HTML reply"
      }
      style={{ height: `${height}px`, touchAction: "pan-y" }}
      onLoad={() => {
        onLoaded();
        const win = iframeRef.current?.contentWindow;
        if (!win) return;
        win.postMessage({ type: "pair-reply-theme", theme: props.theme }, "*");
        win.postMessage({ type: "pair-reply-measure" }, "*");
      }}
    />
  );
}
