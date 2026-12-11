import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { z } from "zod";
import { createPairServer } from "../src/index.ts";

const ConfigResponseSchema = z.object({
  config: z.object({
    theme: z.object({
      preset: z.string(),
      mode: z.string(),
    }),
  }),
  palettes: z.object({
    preset: z.string(),
    mode: z.string(),
  }),
  themeCss: z.string(),
  overlayThemeCss: z.string(),
});

void test("GET/PATCH/OPTIONS /api/config returns live themeCss and overlayThemeCss with allowed-origin CORS", async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "pair-config-theme-"));
  const stateDir = path.join(root, "state");
  const configDir = path.join(root, "config");
  const srv = createPairServer({ port: 0, stateDir, configDir });
  const { url } = await srv.listen();
  t.after(async () => {
    await srv.close();
    rmSync(root, { recursive: true, force: true });
  });

  const getRes = await fetch(`${url}/api/config`, {
    headers: { Origin: url },
  });
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get("access-control-allow-origin"), url);
  const initial = ConfigResponseSchema.parse(await getRes.json());
  assert.equal(initial.config.theme.preset, "catppuccin");
  assert.match(initial.themeCss, /--page:/);
  assert.match(initial.overlayThemeCss, /\.ov-root\[data-theme="light"\]/);

  const preflight = await fetch(`${url}/api/config`, {
    method: "OPTIONS",
    headers: { Origin: url },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), url);
  assert.match(
    preflight.headers.get("access-control-allow-methods") ?? "",
    /PATCH/,
  );

  const badPreflight = await fetch(`${url}/api/config`, {
    method: "OPTIONS",
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(badPreflight.status, 403);

  const patchRes = await fetch(`${url}/api/config`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({
      theme: { preset: "rose-pine", mode: "dark" },
    }),
  });
  assert.equal(patchRes.status, 200);
  assert.equal(patchRes.headers.get("access-control-allow-origin"), url);
  const updated = ConfigResponseSchema.parse(await patchRes.json());
  assert.equal(updated.config.theme.preset, "rose-pine");
  assert.equal(updated.config.theme.mode, "dark");
  assert.match(updated.themeCss, /--accent: #9ccfd8;/);
  assert.match(updated.overlayThemeCss, /\.ov-root\[data-theme="dark"\]/);
  assert.match(updated.overlayThemeCss, /--accent: #9ccfd8;/);
});
