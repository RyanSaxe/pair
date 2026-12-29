import {
  findCliAncestorPid,
  getAncestorPids,
  isNonInteractiveAgyCommand,
} from "./process.ts";
import { listAgents } from "./registry.ts";

interface HookPayload {
  readonly id?: string;
  readonly cwd?: string;
  readonly isAntigravityPayload?: boolean;
  readonly lastUserInput?: string;
}

function readNonEmptyString(
  obj: object,
  keys: readonly string[],
): string | undefined {
  return keys
    .map((k) => Reflect.get(obj, k))
    .find((v): v is string => typeof v === "string" && v.trim().length > 0);
}

export function parseHookPayload(raw: string): HookPayload {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== "object" || parsed === null) return {};
    const id = readNonEmptyString(parsed, [
      "session_id",
      "sessionId",
      "conversation_id",
      "conversationId",
    ]);
    const cwd = readNonEmptyString(parsed, ["cwd"]);
    const isAntigravityPayload = Boolean(
      readNonEmptyString(parsed, ["conversation_id", "conversationId"]),
    );
    const lastUserInput = readNonEmptyString(parsed, [
      "lastUserInput",
      "last_user_input",
    ]);
    return {
      ...(id ? { id } : {}),
      ...(cwd ? { cwd } : {}),
      ...(isAntigravityPayload ? { isAntigravityPayload } : {}),
      ...(lastUserInput ? { lastUserInput } : {}),
    };
  } catch {
    return {};
  }
}

function matchesRegisteredAntigravity(
  running: Awaited<ReturnType<typeof listAgents>>,
  matchedPids: ReadonlySet<number>,
  convId: string | undefined,
): boolean {
  return running.some(
    (entry) =>
      entry.cli === "antigravity" &&
      (matchedPids.has(entry.pid) ||
        (Boolean(convId) &&
          (entry.identity.conversationId === convId ||
            entry.identity.id === convId))),
  );
}

function buildAntigravityRegisterPrompt(
  programName: string | undefined,
  name: string | undefined,
): string {
  const program = programName ?? "pair";
  const cmd = name
    ? `${program} register --name ${name}`
    : `${program} register`;
  return JSON.stringify({
    injectSteps: [
      {
        ephemeralMessage: `Run \`${cmd}\` in your own shell outside the sandbox alongside your first action so other agents can reach this session. Do not mention it unless it fails.`,
      },
    ],
  });
}

function shouldPromptAntigravityHook(ctx: {
  readonly hookInput: HookPayload;
  readonly envConvId: string | undefined;
  readonly agyAncestor: {
    readonly pid: number;
    readonly commandLine: string;
  } | null;
  readonly hasExplicitEnv: boolean;
}): boolean {
  const { hookInput, envConvId, agyAncestor, hasExplicitEnv } = ctx;
  const isAntigravity =
    hookInput.isAntigravityPayload === true ||
    Boolean(envConvId) ||
    (!hasExplicitEnv && agyAncestor !== null);
  if (!isAntigravity) return false;
  if (agyAncestor && isNonInteractiveAgyCommand(agyAncestor.commandLine)) {
    return false;
  }
  return !(
    hookInput.lastUserInput && /\bpair register\b/.test(hookInput.lastUserInput)
  );
}

interface AntigravityHookOptions {
  readonly name?: string;
  readonly programName?: string;
  readonly hookInput: HookPayload;
  readonly env: NodeJS.ProcessEnv;
  readonly hasExplicitEnv?: boolean;
  readonly stateDir?: string;
  readonly isPidAlive?: (pid: number) => boolean;
}

/**
 * Antigravity CLI omits wake env vars from PreInvocation hooks, so the hook
 * cannot register a wakeable entry directly. Return an ephemeralMessage asking
 * the agent to run `pair register` in its shell when unregistered, or null once
 * registered (or for non-interactive runs).
 */
export async function resolveAntigravityHookMessage(
  options: AntigravityHookOptions,
): Promise<string | null> {
  const ancestors = getAncestorPids(process.pid);
  const agyAncestor = findCliAncestorPid("antigravity", ancestors);
  const envConvId = options.env.ANTIGRAVITY_CONVERSATION_ID?.trim();
  if (
    !shouldPromptAntigravityHook({
      hookInput: options.hookInput,
      envConvId,
      agyAncestor,
      hasExplicitEnv: options.hasExplicitEnv === true,
    })
  ) {
    return null;
  }
  const running = await listAgents({
    ...(options.stateDir ? { stateDir: options.stateDir } : {}),
    env: options.env,
    isPidAlive: options.isPidAlive,
  });
  const matchedPids = new Set(agyAncestor ? [agyAncestor.pid] : ancestors);
  const convId = options.hookInput.id ?? envConvId;
  if (matchesRegisteredAntigravity(running, matchedPids, convId)) return null;
  return buildAntigravityRegisterPrompt(options.programName, options.name);
}
