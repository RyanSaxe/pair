/**
 * Borderless, theme-synced, auto-sizing iframe embed for rich agent thread
 * replies (`tsx` components from @/ui or @/components/<name>, and arbitrary
 * `html` with CSS, SVG, or interactive widgets).
 */
import type { ReactElement } from "react";
import { useRef, useState } from "react";
import { useReplyFrame } from "../hooks/useReplyFrame.ts";

export interface ReplyFrameProps {
  apiBase: string;
  threadId: string;
  messageId: string;
  kind: "html" | "tsx";
  theme: "light" | "dark";
}

function buildReplyUrl(props: ReplyFrameProps, frameId: string): string {
  const replyBase = props.apiBase.replace(
    /\/__pair\/api\/artifacts\/([^/]+)$/,
    "/__pair/reply/$1",
  );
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
  const frameId = `${props.threadId}:${props.messageId}:${props.kind}`;
  const { height, measured } = useReplyFrame(iframeRef, frameId, props.theme);
  const [initialTheme] = useState(() => props.theme);
  const src = buildReplyUrl({ ...props, theme: initialTheme }, frameId);
  const sandbox = "allow-scripts allow-popups allow-popups-to-escape-sandbox";

  return (
    <iframe
      ref={iframeRef}
      className="reply-frame"
      data-reply-kind={props.kind}
      data-measured={measured ? "true" : "false"}
      src={src}
      sandbox={sandbox}
      title={
        props.kind === "tsx" ? "Interactive component reply" : "Rich HTML reply"
      }
      style={{ height: `${height}px` }}
      onLoad={() => {
        const win = iframeRef.current?.contentWindow;
        if (!win) return;
        win.postMessage({ type: "pair-reply-theme", theme: props.theme }, "*");
        win.postMessage({ type: "pair-reply-measure" }, "*");
      }}
    />
  );
}
