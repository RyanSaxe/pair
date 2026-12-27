import type {
  AssetMeta,
  Attachment as ProtocolAttachment,
  DeliveryReceipt,
  NotificationItem,
  OverlayAttachment,
  OverlayThreadMessage,
  SearchHit,
  ThreadMessage as ProtocolThreadMessage,
} from "@ryansaxe/pair-protocol";
import type { ImageDimensions } from "./image-dims.ts";
import { resolveAttachmentImageDims } from "./image-dims.ts";
import { prepareOverlayReplyHtml } from "./reply-media.ts";
import type { PairStore } from "./storage.ts";

const WIDE_HTML_RE = /<(?:table|pre)\b/i;
const MAX_NOTIFICATION_SUMMARY_CHARS = 240;
const MAX_HTTP_SEARCH_BODY_CHARS = 300;

export function truncateWireText(text: string, maxChars: number): string {
  return text.length <= maxChars
    ? text
    : `${text.slice(0, maxChars - 1).trimEnd()}…`;
}

export function capNotificationSummary(
  item: NotificationItem,
): NotificationItem {
  return item.summary.length <= MAX_NOTIFICATION_SUMMARY_CHARS
    ? item
    : {
        ...item,
        summary: truncateWireText(item.summary, MAX_NOTIFICATION_SUMMARY_CHARS),
      };
}

export function compactSearchHit(hit: SearchHit): SearchHit {
  if (hit.document.body.length <= MAX_HTTP_SEARCH_BODY_CHARS) return hit;
  return {
    ...hit,
    document: {
      ...hit.document,
      body: truncateWireText(hit.document.body, MAX_HTTP_SEARCH_BODY_CHARS),
    },
  };
}

export function toWireHtmlMarker(html: string | undefined): string | undefined {
  if (!html?.trim()) return undefined;
  return WIDE_HTML_RE.test(html) ? "<table>" : "1";
}

export function toWireTsxMarker(tsx: string | undefined): string | undefined {
  return tsx?.trim() ? "1" : undefined;
}

export function stripAttachmentScenes(
  attachments: readonly OverlayAttachment[],
): OverlayAttachment[] {
  if (!attachments.some((att) => att.scene !== undefined)) {
    return [...attachments];
  }
  const out: OverlayAttachment[] = [];
  for (const att of attachments) {
    if (att.scene === undefined) {
      out.push(att);
    } else {
      const { scene: _dropped, ...rest } = att;
      out.push(rest);
    }
  }
  return out;
}

function resolveWireAttachmentDims(
  att: ProtocolAttachment,
  meta: AssetMeta | undefined,
  options?: {
    readonly stateDir?: string;
    readonly dims?: ImageDimensions | null;
  },
): { readonly width: number; readonly height: number } {
  const detected =
    options?.dims ??
    (options?.stateDir
      ? resolveAttachmentImageDims(options.stateDir, att, meta)
      : null);
  if (detected) return detected;
  return { width: meta?.width ?? 0, height: meta?.height ?? 0 };
}

export function protocolAttachmentToOverlay(
  att: ProtocolAttachment,
  meta?: AssetMeta,
  options?: {
    readonly includeScene?: boolean;
    readonly stateDir?: string;
    readonly dims?: ImageDimensions | null;
  },
): OverlayAttachment {
  const includeScene = options?.includeScene ?? true;
  const dims = resolveWireAttachmentDims(att, meta, options);
  const scene =
    includeScene && meta?.scene !== undefined ? { scene: meta.scene } : {};
  return {
    id: att.id,
    kind: meta ? meta.kind : att.kind,
    mimeType: att.mimeType,
    fileName: meta ? meta.fileName : att.name,
    filePath: att.path,
    bytes: att.bytes,
    width: dims.width,
    height: dims.height,
    ...scene,
  };
}

const THREAD_INITIAL_TAIL_LIMIT = 12;

export function windowThreadMessages<T>(
  messages: readonly T[],
  tailLimit = THREAD_INITIAL_TAIL_LIMIT,
): {
  readonly messages: T[];
  readonly totalMessageCount?: number;
  readonly hasOlderMessages?: boolean;
} {
  if (messages.length <= tailLimit + 1) {
    return { messages: [...messages] };
  }
  const opening = messages[0];
  const tail = messages.slice(-tailLimit);
  return {
    messages: opening === undefined ? tail : [opening, ...tail],
    totalMessageCount: messages.length,
    hasOlderMessages: true,
  };
}

function resolveOverlayHtmlWire(
  html: string | undefined,
  options?: { readonly store?: PairStore; readonly targetId?: string },
): string | undefined {
  if (options?.store && options.targetId) {
    return prepareOverlayReplyHtml(options.store, options.targetId, html);
  }
  return toWireHtmlMarker(html);
}

export function protocolMessageToOverlay(
  msg: ProtocolThreadMessage,
  assetMeta: Readonly<Record<string, AssetMeta>>,
  options?: {
    readonly delivery?: DeliveryReceipt;
    readonly store?: PairStore;
    readonly targetId?: string;
  },
): OverlayThreadMessage {
  const htmlWire = resolveOverlayHtmlWire(msg.html, options);
  const tsxMarker = toWireTsxMarker(msg.tsx);
  const stateDir = options?.store?.stateDir;
  const attachments = (msg.attachments ?? []).map((att) =>
    protocolAttachmentToOverlay(att, assetMeta[att.id], {
      includeScene: false,
      stateDir,
    }),
  );
  return {
    id: msg.id,
    author: msg.author,
    markdown: msg.text ?? "",
    reactions: msg.reactions,
    ...(htmlWire ? { html: htmlWire } : {}),
    ...(tsxMarker ? { tsx: tsxMarker } : {}),
    ...(msg.selectedOptionId ? { selectedOptionId: msg.selectedOptionId } : {}),
    ...(options?.delivery ? { delivery: options.delivery } : {}),
    attachments,
    createdAt: msg.createdAt,
  };
}
