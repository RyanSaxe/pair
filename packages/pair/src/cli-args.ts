const BOOLEAN_FLAGS = new Set(["json", "check", "ack", "help", "hook"]);

export interface PairCliIo {
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly stdinText?: string;
  readonly isPidAlive?: (pid: number) => boolean;
}

export interface ResolvedCliIo {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly stdinText?: string;
  readonly isPidAlive?: (pid: number) => boolean;
}

export interface ParsedCliArgs {
  readonly positionals: readonly string[];
  readonly flags: ReadonlyMap<string, string>;
  readonly booleans: ReadonlySet<string>;
  readonly passthrough: readonly string[];
}

function defaultStdout(line: string): void {
  process.stdout.write(`${line}\n`);
}

function defaultStderr(line: string): void {
  process.stderr.write(`${line}\n`);
}

export function resolveCliIo(io: PairCliIo = {}): ResolvedCliIo {
  return {
    out: io.stdout ?? defaultStdout,
    err: io.stderr ?? defaultStderr,
    env: io.env ?? process.env,
    cwd: io.cwd ?? process.cwd(),
    stdinText: io.stdinText,
    isPidAlive: io.isPidAlive,
  };
}

function parseBooleanAssignment(
  key: string,
  val: string,
  booleans: Set<string>,
): void {
  const normalized = val.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") {
    booleans.add(key);
    return;
  }
  if (normalized === "false" || normalized === "0") {
    booleans.delete(key);
    return;
  }
  throw new Error(
    `Invalid boolean value "${val}" for "--${key}". Expected true or false.`,
  );
}

function parseLongFlag(options: {
  readonly token: string;
  readonly next: string | undefined;
  readonly flags: Map<string, string>;
  readonly booleans: Set<string>;
  readonly allowedFlags?: ReadonlySet<string>;
}): boolean {
  const { token, next, flags, booleans, allowedFlags } = options;
  const eq = token.indexOf("=");
  if (eq > 2) {
    const key = token.slice(2, eq);
    const val = token.slice(eq + 1);
    if (BOOLEAN_FLAGS.has(key)) {
      parseBooleanAssignment(key, val, booleans);
    } else {
      flags.set(key, val);
    }
    return false;
  }
  const key = token.slice(2);
  if (BOOLEAN_FLAGS.has(key)) {
    booleans.add(key);
    return false;
  }
  if (allowedFlags && !allowedFlags.has(key)) {
    booleans.add(key);
    return false;
  }
  if (next === undefined || next === "--") {
    throw new Error(`Flag "--${key}" requires a value.`);
  }
  flags.set(key, next);
  return true;
}

export function parseCliArgs(
  argv: readonly string[],
  allowedFlags?: ReadonlySet<string>,
): ParsedCliArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string>();
  const booleans = new Set<string>();
  const passthrough: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) continue;
    if (token === "--") {
      passthrough.push(...argv.slice(i + 1));
      break;
    }
    if (token === "-h") {
      booleans.add("help");
      continue;
    }
    if (token.startsWith("--")) {
      const consumedNext = parseLongFlag({
        token,
        next: argv[i + 1],
        flags,
        booleans,
        allowedFlags,
      });
      if (consumedNext) i += 1;
      continue;
    }
    positionals.push(token);
  }

  return { positionals, flags, booleans, passthrough };
}
