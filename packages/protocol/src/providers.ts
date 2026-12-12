import { z } from "zod";
import { NamespaceSchema, OriginRelativeHrefSchema } from "./urls.ts";

export const NotificationCategorySchema = z.enum([
  "reply",
  "feedback",
  "round",
  "proposal",
  "progress",
  "status",
]);
export type NotificationCategory = z.infer<typeof NotificationCategorySchema>;

export const NotificationItemSchema = z.object({
  id: z.string().min(1),
  providerId: z.string().min(1),
  namespace: NamespaceSchema,
  targetId: z.string().min(1),
  title: z.string().min(1),
  summary: z.string().min(1),
  category: NotificationCategorySchema,
  href: OriginRelativeHrefSchema,
  fallbackHref: OriginRelativeHrefSchema,
  unread: z.boolean().default(true),
  createdAt: z.string().datetime(),
});
export type NotificationItem = z.infer<typeof NotificationItemSchema>;

export const SearchTierSchema = z.enum([
  "pinned",
  "live",
  "recent",
  "archived",
  "excluded",
]);
export type SearchTier = z.infer<typeof SearchTierSchema>;

export const SearchDocumentSchema = z.object({
  id: z.string().min(1),
  providerId: z.string().min(1),
  namespace: NamespaceSchema,
  targetId: z.string().min(1),
  title: z.string().min(1),
  subtitle: z.string().optional(),
  body: z.string(),
  href: OriginRelativeHrefSchema,
  tier: SearchTierSchema.default("live"),
  tags: z.array(z.string()).default([]),
  updatedAt: z.string().datetime(),
});
export type SearchDocument = z.infer<typeof SearchDocumentSchema>;

export interface SearchQuery {
  readonly text: string;
  readonly namespace?: string;
  readonly includeExcluded?: boolean;
  readonly limit?: number;
}

export interface SearchHit {
  readonly document: SearchDocument;
  readonly snippet: string;
  readonly score: number;
}

export interface NotificationProvider {
  readonly id: string;
  listNotifications():
    | Promise<readonly NotificationItem[]>
    | readonly NotificationItem[];
  markRead?(notificationId: string): Promise<void> | void;
}

export interface SearchAdapter {
  readonly id: string;
  listDocuments():
    | Promise<readonly SearchDocument[]>
    | readonly SearchDocument[];
}

export interface PairPluginContext {
  registerNotificationProvider(provider: NotificationProvider): void;
  registerSearchAdapter(adapter: SearchAdapter): void;
}

export interface PairPlugin {
  readonly id: string;
  readonly namespace?: string;
  register(context: PairPluginContext): Promise<void> | void;
}
