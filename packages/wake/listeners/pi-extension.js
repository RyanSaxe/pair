import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const MAX_UNIX_SOCKET_BYTES = 96;

function resolveSocketBaseDir() {
  const candidate = os.tmpdir();
  if (process.platform === "win32") return candidate;
  const projected = Buffer.byteLength(
    path.join(candidate, "pw-XXXXXX", "w.sock"),
  );
  return projected <= MAX_UNIX_SOCKET_BYTES ? candidate : "/tmp";
}

function startSocketListener(deliver) {
  const dir = fs.mkdtempSync(path.join(resolveSocketBaseDir(), "pw-"));
  const socket =
    process.platform === "win32"
      ? `\\\\.\\pipe\\${path.basename(dir)}`
      : path.join(dir, "w.sock");
  const server = net.createServer((connection) => {
    let buffer = "";
    let handled = false;
    connection.setEncoding("utf8");
    connection.on("data", (chunk) => {
      if (handled) return;
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      handled = true;
      const raw = buffer.slice(0, newline);
      void Promise.resolve()
        .then(() => deliver(JSON.parse(raw)))
        .then((value) => {
          connection.end(
            value === undefined ? "ok\n" : `ok ${JSON.stringify(value)}\n`,
          );
        })
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          connection.end(`${message}\n`);
        });
    });
  });
  server.listen(socket);
  return {
    socket,
    close() {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function resolveAgentsDir() {
  const envState = process.env.PAIR_STATE_DIR?.trim();
  if (envState) return path.join(path.resolve(envState), "agents");
  const xdgState = process.env.XDG_STATE_HOME?.trim();
  if (xdgState) return path.join(path.resolve(xdgState), "pair", "agents");
  return path.join(os.homedir(), ".local", "state", "pair", "agents");
}

function buildAgentName(directory, id) {
  const rawBase = path
    .basename(directory)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}-]/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  const base = rawBase || "agent";
  const digest = crypto.createHash("sha256").update(id).digest();
  const suffix = (digest[0] ?? 0).toString(16).padStart(2, "0");
  return `${base}-${suffix}`;
}

function registerPiAgent(sessionId, directory, socket) {
  const resolvedDir = path.resolve(directory || process.cwd());
  const effectiveId = sessionId || socket;
  const id = `pi:${effectiveId}`;
  const agentsDir = resolveAgentsDir();
  fs.mkdirSync(agentsDir, { recursive: true, mode: 0o700 });
  const safeName = `${id.replace(/[^a-zA-Z0-9._-]/g, "-")}.json`;
  const filePath = path.join(agentsDir, safeName);
  const tmpPath = path.join(
    agentsDir,
    `.${safeName}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
  );
  const payload = {
    id,
    name: buildAgentName(resolvedDir, id),
    cli: "pi",
    directory: resolvedDir,
    branch: null,
    pid: process.pid,
    identity: {
      cli: "pi",
      id: effectiveId,
      ...(sessionId ? { sessionId } : {}),
      socket,
      pid: process.pid,
      cwd: resolvedDir,
    },
    registeredAt: new Date().toISOString(),
  };
  fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tmpPath, filePath);
  return filePath;
}

// Pi loads this file as an extension.
export default function pair(pi) {
  let listener = null;
  let registeredFile = null;
  pi.on("session_start", (_event, ctx) => {
    listener = startSocketListener(({ text }) =>
      pi.sendUserMessage(text, { deliverAs: "steer" }),
    );
    const sessionId = ctx.sessionManager?.getSessionId?.() ?? "";
    process.env.PAIR_PI_SOCKET = listener.socket;
    if (sessionId) process.env.PAIR_PI_SESSION = sessionId;
    process.env.PAIR_PI_PID = String(process.pid);
    try {
      registeredFile = registerPiAgent(sessionId, ctx.cwd, listener.socket);
    } catch {
      // Best-effort agent registration; never disrupt Pi.
    }
  });
  pi.on("session_shutdown", () => {
    listener?.close();
    listener = null;
    if (registeredFile) {
      fs.rmSync(registeredFile, { force: true });
      registeredFile = null;
    }
    delete process.env.PAIR_PI_SOCKET;
    delete process.env.PAIR_PI_SESSION;
    delete process.env.PAIR_PI_PID;
  });
}
