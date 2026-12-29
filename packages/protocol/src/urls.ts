import { z } from "zod";

const SAFE_NAMESPACE_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export function isOriginRelativeHref(value: string): boolean {
  if (!value.startsWith("/")) return false;
  if (value.startsWith("//")) return false;
  if (/[\r\n\0]/.test(value)) return false;
  return true;
}

export const OriginRelativeHrefSchema = z
  .string()
  .min(1)
  .refine(isOriginRelativeHref, {
    message:
      "URL must be origin-relative (start with a single '/') so links work across localhost and Tailscale hosts.",
  });

export const NamespaceSchema = z
  .string()
  .regex(
    SAFE_NAMESPACE_RE,
    "Namespace must be 1-64 characters using letters, digits, '.', '_' or '-'.",
  );

export function resolveNamespace(
  namespace: string | undefined,
  providerId: string,
): string {
  if (namespace !== undefined && namespace.length > 0) {
    return NamespaceSchema.parse(namespace);
  }
  return NamespaceSchema.parse(providerId);
}
