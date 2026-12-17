import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getErrorCode } from "./process.ts";

export const DEFAULT_PAIR_CODEX_RULE =
  'prefix_rule(pattern=["pair"], decision="allow", justification="pair: registers agents, lists running agents, sends multi-agent messages, and spawns agent CLIs")';

export interface InstallCodexRulesOptions {
  readonly codexHome?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly extraRules?: readonly string[];
}

export interface InstallCodexRulesResult {
  readonly rulesPath: string;
  readonly status: "created" | "updated" | "unchanged";
  readonly content: string;
}

export interface CodexRulesStatus {
  readonly rulesPath: string;
  readonly exists: boolean;
  readonly upToDate: boolean;
}

export function resolveCodexHome(options?: {
  readonly codexHome?: string;
  readonly env?: NodeJS.ProcessEnv;
}): string {
  const explicit = options?.codexHome?.trim();
  if (explicit) return path.resolve(explicit);
  const env = options?.env ?? process.env;
  const fromEnv = env.CODEX_HOME?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  return path.join(os.homedir(), ".codex");
}

export function resolveCodexRulesPath(options?: {
  readonly codexHome?: string;
  readonly env?: NodeJS.ProcessEnv;
}): string {
  return path.join(resolveCodexHome(options), "rules", "pair.rules");
}

function buildRulesContent(extraRules?: readonly string[]): string {
  const lines = [DEFAULT_PAIR_CODEX_RULE];
  if (extraRules) {
    for (const rule of extraRules) {
      const trimmed = rule.trim();
      if (trimmed && !lines.includes(trimmed)) {
        lines.push(trimmed);
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

async function readExistingRules(rulesPath: string): Promise<string | null> {
  try {
    return await fs.readFile(rulesPath, "utf8");
  } catch (err) {
    if (getErrorCode(err) === "ENOENT") return null;
    throw err;
  }
}

export async function checkCodexRules(
  options?: InstallCodexRulesOptions,
): Promise<CodexRulesStatus> {
  const rulesPath = resolveCodexRulesPath(options);
  const expected = buildRulesContent(options?.extraRules);
  const existing = await readExistingRules(rulesPath);
  return {
    rulesPath,
    exists: existing !== null,
    upToDate: existing === expected,
  };
}

export async function installCodexRules(
  options?: InstallCodexRulesOptions,
): Promise<InstallCodexRulesResult> {
  const rulesPath = resolveCodexRulesPath(options);
  const content = buildRulesContent(options?.extraRules);
  const existing = await readExistingRules(rulesPath);

  if (existing === content) {
    return { rulesPath, status: "unchanged", content };
  }

  const env = options?.env ?? process.env;
  try {
    await fs.mkdir(path.dirname(rulesPath), { recursive: true });
    await fs.writeFile(rulesPath, content, { encoding: "utf8", mode: 0o600 });
  } catch (err) {
    if (getErrorCode(err) === "EPERM" && env.CODEX_SANDBOX) {
      throw new Error(
        `Writing ${rulesPath} requires access outside the Codex sandbox. Run pair setup-codex once outside the sandbox.`,
        { cause: err },
      );
    }
    throw err;
  }

  return {
    rulesPath,
    status: existing === null ? "created" : "updated",
    content,
  };
}
