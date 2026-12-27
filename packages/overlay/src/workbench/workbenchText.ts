import {
  SEARCH_SNIPPET_MARK_CLOSE,
  SEARCH_SNIPPET_MARK_OPEN,
} from "@ryansaxe/pair-protocol";
import type { ThreadOption } from "@ryansaxe/pair-protocol/overlay-types";

export function resolveActiveThreadOptions(thread: {
  readonly resolved?: boolean;
  readonly options?: readonly ThreadOption[];
  readonly messages: readonly {
    readonly author: "reviewer" | "agent";
    readonly selectedOptionId?: string;
  }[];
  readonly hasOlderMessages?: boolean;
  readonly hasPendingReply?: boolean;
}): readonly ThreadOption[] {
  if (
    thread.resolved ||
    !thread.options?.length ||
    thread.hasOlderMessages ||
    thread.hasPendingReply
  ) {
    return [];
  }
  const answered = thread.messages.some(
    (msg) => msg.author === "reviewer" || Boolean(msg.selectedOptionId),
  );
  return answered ? [] : thread.options;
}

export function stripInlineMarkdown(text: string): string {
  return text
    .replaceAll(/`+([^`\n]*)`+/g, "$1")
    .replaceAll(/!?\[([^\]\n]+)\]\([^)\n]+\)/g, "$1")
    .replaceAll(/\*\*\*([^\s\n](?:[^\n]*?[^\s\n])?)\*\*\*/g, "$1")
    .replaceAll(/\*\*([^\s\n](?:[^\n]*?[^\s\n])?)\*\*/g, "$1")
    .replaceAll(
      /(^|[^\w])__([^\s_\n](?:[^_\n]*[^\s_\n])?)__(?=$|[^\w])/g,
      "$1$2",
    )
    .replaceAll(/~~([^\s~\n](?:[^~\n]*[^\s~\n])?)~~/g, "$1")
    .replaceAll(/\*([^\s*\n](?:[^*\n]*[^\s*\n])?)\*/g, "$1")
    .replaceAll(
      /(^|[^\w])_([^\s_\n](?:[^_\n]*[^\s_\n])?)_(?=$|[^\w])/g,
      "$1$2",
    );
}

export function summarizeLine(text: string, fallback: string): string {
  const firstLine = text.split(/\r?\n/).find((line) => line.trim()) ?? fallback;
  const line = stripInlineMarkdown(firstLine.trim()).trim() || fallback;
  return line.length > 88 ? `${line.slice(0, 87).trimEnd()}…` : line;
}

const normalizeCompare = (text: string): string =>
  text
    .replaceAll(SEARCH_SNIPPET_MARK_OPEN, "")
    .replaceAll(SEARCH_SNIPPET_MARK_CLOSE, "")
    .replaceAll(/\s+/g, " ")
    .trim()
    .toLowerCase();

export function isDuplicateText(candidate: string, title: string): boolean {
  const normalized = normalizeCompare(candidate);
  return !normalized || normalized === normalizeCompare(title);
}

export function stripLeadingTitle(candidate: string, title: string): string {
  const text = candidate.trim();
  const prefix = title.trim();
  if (!prefix || !text.toLowerCase().startsWith(prefix.toLowerCase())) {
    return text;
  }
  return text
    .slice(prefix.length)
    .replace(/^[\s:·—–-]+/, "")
    .trim();
}
