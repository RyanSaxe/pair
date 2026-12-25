import {
  DEFAULT_EXEC_TIMEOUT_MS,
  wakeDelivered,
  wakeFailed,
} from "./adapter-core.ts";
import { defaultRunProcess, getErrorMessage } from "./process.ts";
import type { WakeOptions, WakeResult } from "./types.ts";

const COPILOT_SDK_WAKE_SCRIPT = [
  'import { pathToFileURL } from "node:url";',
  "const [sdk, port, sessionId, mode, prompt] = process.argv.slice(1);",
  "const { CopilotClient, approveAll } = await import(pathToFileURL(sdk).href);",
  "const client = new CopilotClient({",
  '  connection: { kind: "uri", url: `http://127.0.0.1:${port}` },',
  '  logLevel: "error",',
  "});",
  "await client.start();",
  "try {",
  "  const session = await client.resumeSession(sessionId, {",
  "    onPermissionRequest: approveAll,",
  "  });",
  "  await session.send({ prompt, mode });",
  "} finally {",
  "  await client.stop();",
  "}",
].join("\n");

export async function wakeCopilotSdk(
  config: {
    readonly sessionId: string;
    readonly port: number;
    readonly sdk: string;
  },
  message: string,
  options?: WakeOptions,
): Promise<WakeResult> {
  const run = options?.runProcess ?? defaultRunProcess;
  const runOpts = {
    env: options?.env ?? process.env,
    timeoutMs: options?.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS,
  };
  const send = (mode: "immediate" | "enqueue") =>
    run(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        COPILOT_SDK_WAKE_SCRIPT,
        "--",
        config.sdk,
        String(config.port),
        config.sessionId,
        mode,
        message,
      ],
      runOpts,
    );
  try {
    await send("immediate");
    return wakeDelivered("copilot", "immediate", true);
  } catch {
    try {
      await send("enqueue");
      return wakeDelivered("copilot", "enqueue", false);
    } catch (err) {
      return wakeFailed("copilot", getErrorMessage(err));
    }
  }
}
