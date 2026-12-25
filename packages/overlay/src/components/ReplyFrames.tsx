/** Sandboxed frames for an agent reply's rich HTML or interactive component. */
import { type ReactElement, useRef, useState } from "react";
import { useReplyFrame } from "../hooks/useReplyFrame.ts";
import { resolveReplyBase } from "../transport.ts";

function ReplyFrame(props: {
  readonly apiBase: string;
  readonly threadId: string;
  readonly messageId: string;
  readonly kind: "html" | "tsx";
  readonly theme: "light" | "dark";
}): ReactElement {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const frameId = `${props.threadId}:${props.messageId}:${props.kind}`;
  const { height, measured, revealed, onLoaded } = useReplyFrame(
    iframeRef,
    frameId,
    props.theme,
  );
  const [initialTheme] = useState(() => props.theme);
  const params = new URLSearchParams({
    kind: props.kind,
    theme: initialTheme,
    frameId,
  });
  const src = `${resolveReplyBase(props.apiBase)}/${encodeURIComponent(props.threadId)}/${encodeURIComponent(props.messageId)}?${params.toString()}`;
  return (
    <iframe
      ref={iframeRef}
      className="reply-frame ov-min0"
      data-reply-kind={props.kind}
      data-measured={measured ? "true" : "false"}
      data-revealed={revealed ? "true" : "false"}
      src={src}
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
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

export function MessageRichFrames(props: {
  readonly apiBase: string;
  readonly threadId?: string;
  readonly messageId?: string;
  readonly html?: string;
  readonly tsx?: string;
  readonly theme: "light" | "dark";
}): ReactElement | null {
  const { apiBase, threadId, messageId, theme } = props;
  if (!threadId || !messageId) return null;
  const kinds = (["tsx", "html"] as const).filter((kind) =>
    props[kind]?.trim(),
  );
  return (
    <>
      {kinds.map((kind) => (
        <ReplyFrame
          key={kind}
          apiBase={apiBase}
          threadId={threadId}
          messageId={messageId}
          kind={kind}
          theme={theme}
        />
      ))}
    </>
  );
}
