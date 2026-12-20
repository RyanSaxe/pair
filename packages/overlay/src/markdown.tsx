/**
 * Lightweight markdown formatter for overlay thread messages, reply outcome
 * cards, and review previews. Supports inline `code`, **bold**, *italic*,
 * [label](url) links to http(s) URLs or hub paths, plus block-level fenced code
 * blocks and unordered bullet lists.
 */
import type { ReactElement, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyTextSafely } from "./clipboard.ts";
import {
  hasBlockMarkdownSyntax,
  parseMarkdownBlocks,
} from "./markdownBlocks.ts";

const INLINE_MD_RE =
  /(`[^`\n]+`|\[[^\]\n]+\]\([^\s)\n]+\)|\*\*[^*\n]+\*\*|\*(?!\s)[^*\n]+(?<!\s)\*)/g;
const INLINE_CODE_RE = /(`[^`\n]+`)/g;
const LINK_RE = /^\[([^\]\n]+)\]\(([^\s)\n]+)\)$/;

const SAME_ORIGIN_PROBE = "http://pair.invalid";

export function isSafeLinkHref(raw: string): boolean {
  try {
    // The overlay runs on the hub's origin, so a root path such as
    // /s/<collection> names a hub page. Reject paths like //host that leave it.
    if (raw.startsWith("/")) {
      return new URL(raw, SAME_ORIGIN_PROBE).origin === SAME_ORIGIN_PROBE;
    }
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function renderCodeSpans(text: string, keyPrefix: string): ReactNode {
  if (!text.includes("`")) return text;
  const parts = text.split(INLINE_CODE_RE);
  let offset = 0;
  return parts.map((part) => {
    const start = offset;
    offset += part.length;
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return <code key={`${keyPrefix}:${start}`}>{part.slice(1, -1)}</code>;
    }
    return part;
  });
}

function renderLinkToken(part: string, key: string): ReactNode {
  const match = LINK_RE.exec(part);
  if (!match) return part;
  const label = match[1];
  const href = match[2];
  if (!label || !href || !isSafeLinkHref(href)) return part;
  return (
    <a key={key} href={href} target="_blank" rel="noopener noreferrer">
      {renderCodeSpans(label, key)}
    </a>
  );
}

function unwrapDelimited(part: string, delim: string): string | null {
  if (
    part.length > delim.length * 2 &&
    part.startsWith(delim) &&
    part.endsWith(delim)
  ) {
    return part.slice(delim.length, -delim.length);
  }
  return null;
}

function renderInlineToken(part: string, key: string): ReactNode {
  const code = unwrapDelimited(part, "`");
  if (code !== null) return <code key={key}>{code}</code>;
  if (part.startsWith("[") && part.endsWith(")")) {
    return renderLinkToken(part, key);
  }
  const bold = unwrapDelimited(part, "**");
  if (bold !== null) {
    return <strong key={key}>{renderCodeSpans(bold, key)}</strong>;
  }
  const italic = unwrapDelimited(part, "*");
  if (italic !== null) {
    return <em key={key}>{renderCodeSpans(italic, key)}</em>;
  }
  return part;
}

export function renderInlineMarkdown(text: string): ReactNode {
  if (!text.includes("`") && !text.includes("*") && !text.includes("[")) {
    return text;
  }
  const parts = text.split(INLINE_MD_RE);
  let offset = 0;
  return parts.map((part) => {
    const start = offset;
    offset += part.length;
    return renderInlineToken(part, `${start}:${part}`);
  });
}

function MarkdownCodeBlock(props: {
  readonly lang: string;
  readonly content: string;
}): ReactElement {
  const [copied, setCopied] = useState(false);
  const [manualSelect, setManualSelect] = useState(false);
  const selectRef = useRef<HTMLTextAreaElement | null>(null);
  const timerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );
  useEffect(() => {
    if (!manualSelect) return;
    const el = selectRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.select();
    el.setSelectionRange(0, el.value.length);
  }, [manualSelect]);
  const handleCopy = (): void => {
    if (manualSelect) {
      setManualSelect(false);
      return;
    }
    void copyTextSafely(props.content).then((ok) => {
      if (!ok) {
        setManualSelect(true);
        return;
      }
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setCopied(false);
      }, 1500);
    });
  };
  let label = "Copy";
  if (manualSelect) label = "Done";
  else if (copied) label = "Copied";
  return (
    <div className="md-code-block" data-lang={props.lang || undefined}>
      {manualSelect ? (
        <textarea
          ref={selectRef}
          readOnly
          className="md-code-select"
          aria-label="Selectable code"
          rows={Math.min(6, Math.max(2, props.content.split("\n").length + 1))}
          value={props.content}
          onFocus={(ev) => {
            ev.currentTarget.select();
            ev.currentTarget.setSelectionRange(
              0,
              ev.currentTarget.value.length,
            );
          }}
        />
      ) : (
        <pre className="md-pre" data-lang={props.lang || undefined}>
          <code>{props.content}</code>
        </pre>
      )}
      <button
        type="button"
        className="md-code-copy"
        data-copied={copied ? "true" : undefined}
        aria-label={label === "Copy" ? "Copy code" : label}
        onClick={handleCopy}
      >
        {copied ? (
          <Check size={12} aria-hidden="true" />
        ) : (
          <Copy size={12} aria-hidden="true" />
        )}
        <span>{label}</span>
      </button>
    </div>
  );
}

export function renderBlockMarkdown(text: string): ReactNode {
  const normalized = text.replaceAll("\r\n", "\n");
  if (!hasBlockMarkdownSyntax(normalized)) {
    return renderInlineMarkdown(normalized);
  }
  return parseMarkdownBlocks(normalized).map((block) => {
    if (block.kind === "code") {
      return (
        <MarkdownCodeBlock
          key={`code:${block.startLine}:${block.lang}`}
          lang={block.lang}
          content={block.content}
        />
      );
    }
    if (block.kind === "list") {
      return (
        <ul key={`list:${block.startLine}`} className="md-list">
          {block.items.map((item) => (
            <li key={`li:${item.line}`}>{renderInlineMarkdown(item.text)}</li>
          ))}
        </ul>
      );
    }
    return (
      <p key={`p:${block.startLine}`} className="md-p">
        {renderInlineMarkdown(block.text)}
      </p>
    );
  });
}
