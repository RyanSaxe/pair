/**
 * Compiler-facing config.json reader, path resolver, CDN policy type, and
 * custom components directory resolution for TSX and Shiki highlighting.
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";

export type CdnMode = "esm.sh" | "off";

export interface UserConfig {
  codeTheme?: {
    light?: string;
    dark?: string;
    diff?: Record<string, string>;
  };
  cdn?: CdnMode;
  componentsDir?: string;
}

export const UserConfigSchema = z.object({
  codeTheme: z
    .object({
      light: z.string().optional(),
      dark: z.string().optional(),
      diff: z.record(z.string()).optional(),
    })
    .optional(),
  cdn: z.enum(["esm.sh", "off"]).optional(),
  componentsDir: z.string().optional(),
});

function isErrnoCode(err: unknown, code: string): boolean {
  return (
    typeof err === "object" && err !== null && Reflect.get(err, "code") === code
  );
}

export async function readUserConfig(configDir: string): Promise<UserConfig> {
  const filePath = join(configDir, "config.json");
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (err: unknown) {
    if (!isErrnoCode(err, "ENOENT")) {
      const reason = err instanceof Error ? err.message : String(err);
      console.error(
        `[pair-mcp] Failed to read config file ${filePath}: ${reason}`,
      );
    }
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    console.error(
      `[pair-mcp] Malformed JSON in config file ${filePath}: ${reason}`,
    );
    return {};
  }
  const result = UserConfigSchema.safeParse(parsed);
  if (!result.success) {
    console.error(
      `[pair-mcp] Invalid config in ${filePath}: ${result.error.message}`,
    );
    return {};
  }
  return result.data;
}

export function resolveConfigFilePath(configDir: string, spec: string): string {
  if (spec.startsWith("~/")) {
    return resolve(homedir(), spec.slice(2));
  }
  return resolve(configDir, spec);
}

export async function resolveCustomComponentsDir(
  configDir: string,
  config?: UserConfig,
): Promise<string> {
  const effective = config ?? (await readUserConfig(configDir));
  const custom = effective.componentsDir?.trim();
  if (custom) {
    return resolveConfigFilePath(configDir, custom);
  }
  return resolve(configDir, "components");
}
