import type {
  Attachment as ProtocolAttachment,
  FeedbackItem,
} from "@ryansaxe/pair-protocol";
import type {
  Attachment as OverlayAttachment,
  Note as OverlayNote,
} from "@ryansaxe/pair-protocol/overlay-types";
import { z } from "zod";
import { overlayAnchorToProtocol } from "./overlay-store.ts";
import type { InputDescriptorSchema } from "./overlay-store.ts";

type InputDescriptor = z.output<typeof InputDescriptorSchema>;

const StructuredInputValueSchema = z.object({
  value: z.union([z.string(), z.array(z.string())]),
  label: z.string().optional(),
  valueLabel: z.string().optional(),
  kind: z.enum(["decision", "checklist", "text"]).optional(),
  pageId: z.string().optional(),
});
type StructuredInputValue = z.output<typeof StructuredInputValueSchema>;

const KIND_MAP: Readonly<
  Record<string, "decision" | "checklist" | "question">
> = {
  decision: "decision",
  checklist: "checklist",
  text: "question",
  question: "question",
};

function resolveInputKind(
  rawValue: string | readonly string[],
  structuredKind: StructuredInputValue["kind"],
  meta?: InputDescriptor,
): "decision" | "checklist" | "question" {
  const explicit = structuredKind ?? meta?.kind;
  if (explicit && KIND_MAP[explicit]) return KIND_MAP[explicit];
  if (Array.isArray(rawValue)) return "checklist";
  if (meta && !meta.options) return "question";
  return "decision";
}

function readOwnString(
  record: Readonly<Record<string, string>> | undefined,
  key: string,
): string | undefined {
  if (!record || !Object.hasOwn(record, key)) return undefined;
  return record[key];
}

function resolveStringHumanValue(
  rawValue: string,
  valueLabel: string | undefined,
  options: Readonly<Record<string, string>> | undefined,
): { readonly value: string; readonly text: string } {
  const label = valueLabel ?? readOwnString(options, rawValue);
  const display = label?.trim() ? label : rawValue;
  const text = label && label !== rawValue ? `${label} (${rawValue})` : display;
  return { value: rawValue, text };
}

function resolveHumanValue(
  rawValue: string | readonly string[],
  structuredValueLabel: string | undefined,
  meta?: InputDescriptor,
): { readonly value: string | string[]; readonly text: string } {
  if (typeof rawValue === "string") {
    return resolveStringHumanValue(
      rawValue,
      structuredValueLabel,
      meta?.options,
    );
  }
  const options = meta?.options;
  const mapped = options
    ? rawValue.map((entry) => readOwnString(options, entry) ?? entry)
    : [...rawValue];
  return {
    value: [...rawValue],
    text: structuredValueLabel ?? mapped.join(", "),
  };
}

function parseRawInputValue(raw: unknown): {
  readonly rawValue: string | readonly string[];
  readonly structured: StructuredInputValue | null;
} | null {
  if (typeof raw === "string") {
    return { rawValue: raw, structured: null };
  }
  if (Array.isArray(raw) && raw.every((x) => typeof x === "string")) {
    return { rawValue: raw, structured: null };
  }
  const parsed = StructuredInputValueSchema.safeParse(raw);
  if (!parsed.success) return null;
  return { rawValue: parsed.data.value, structured: parsed.data };
}

function resolveInputLabel(
  key: string,
  structured: StructuredInputValue | null,
  meta?: InputDescriptor,
): string {
  const fromStructured = structured?.label?.trim();
  if (fromStructured) return fromStructured;
  const fromMeta = meta?.label.trim();
  return fromMeta || key;
}

function normalizeInputEntry(
  key: string,
  raw: unknown,
  meta?: InputDescriptor,
): FeedbackItem | null {
  const parsed = parseRawInputValue(raw);
  if (!parsed) return null;
  const { rawValue, structured } = parsed;
  const label = resolveInputLabel(key, structured, meta);
  const pageId = structured?.pageId ?? meta?.pageId;
  const kind = resolveInputKind(rawValue, structured?.kind, meta);
  const { value, text } = resolveHumanValue(
    rawValue,
    structured?.valueLabel,
    meta,
  );
  const item: FeedbackItem = {
    id: `input-${key}`,
    kind,
    label,
    value,
    text,
  };
  if (pageId) item.pageId = pageId;
  return item;
}

export function buildSubmissionFeedbackItems(options: {
  readonly notes: readonly OverlayNote[];
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly inputMeta: Readonly<Record<string, InputDescriptor>>;
  readonly resolveAttachments: (
    attachments: readonly OverlayAttachment[],
  ) => ProtocolAttachment[];
}): FeedbackItem[] {
  const { notes, inputs, inputMeta, resolveAttachments } = options;
  const items: FeedbackItem[] = [];
  for (const note of notes) {
    const attachments = resolveAttachments(note.attachments);
    const item: FeedbackItem = {
      id: note.id,
      kind: "note",
      text: note.text,
      anchor: overlayAnchorToProtocol(note.anchor),
    };
    if (note.anchor.pageId) item.pageId = note.anchor.pageId;
    if (typeof note.revision === "number") item.revision = note.revision;
    if (attachments.length > 0) item.attachments = attachments;
    items.push(item);
  }
  for (const [key, val] of Object.entries(inputs)) {
    const meta = Object.hasOwn(inputMeta, key) ? inputMeta[key] : undefined;
    const item = normalizeInputEntry(key, val, meta);
    if (item) items.push(item);
  }
  return items;
}
