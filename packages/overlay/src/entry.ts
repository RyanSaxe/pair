import {
  LivenessStateSchema,
  SessionPhaseSchema,
  ThemeConfigSchema,
} from "@pair/protocol";
import { z } from "zod";
import { mountPairOverlay } from "./mount.ts";
import type { MountOverlayOptions, MountedOverlay } from "./mount.ts";

const WindowOverlayConfigSchema = z.object({
  targetId: z.string().min(1).optional(),
  title: z.string().min(1).optional(),
  revision: z.number().int().positive().optional(),
  namespace: z.string().min(1).optional(),
  agentName: z.string().min(1).optional(),
  phase: SessionPhaseSchema.optional(),
  liveness: LivenessStateSchema.optional(),
  theme: ThemeConfigSchema.partial().optional(),
  apiBase: z.string().optional(),
});

function readGlobalConfig(): MountOverlayOptions {
  if (!("__PAIR_OVERLAY_CONFIG__" in globalThis)) {
    return {};
  }
  const descriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "__PAIR_OVERLAY_CONFIG__",
  );
  const parsed = WindowOverlayConfigSchema.safeParse(descriptor?.value);
  return parsed.success ? parsed.data : {};
}

function readAttr(
  el: Element | null,
  primary: string,
  fallback: string,
): string | undefined {
  if (!el) return undefined;
  const val = el.getAttribute(primary) ?? el.getAttribute(fallback);
  return val && val.trim().length > 0 ? val.trim() : undefined;
}

function readScriptElementConfig(doc: Document): MountOverlayOptions {
  const scriptEl =
    doc.currentScript instanceof Element
      ? doc.currentScript
      : doc.querySelector('script[data-pair-overlay="1"]');
  if (!scriptEl) return {};

  const rawRevision = readAttr(scriptEl, "data-pair-revision", "data-revision");
  const parsedRev = rawRevision ? Number(rawRevision) : Number.NaN;
  const phaseRes = SessionPhaseSchema.safeParse(
    readAttr(scriptEl, "data-pair-phase", "data-phase"),
  );
  const liveRes = LivenessStateSchema.safeParse(
    readAttr(scriptEl, "data-pair-liveness", "data-liveness"),
  );

  return {
    targetId: readAttr(scriptEl, "data-pair-target-id", "data-target-id"),
    title: readAttr(scriptEl, "data-pair-title", "data-title"),
    revision:
      Number.isInteger(parsedRev) && parsedRev > 0 ? parsedRev : undefined,
    namespace: readAttr(scriptEl, "data-pair-namespace", "data-namespace"),
    agentName: readAttr(scriptEl, "data-pair-agent-name", "data-agent-name"),
    phase: phaseRes.success ? phaseRes.data : undefined,
    liveness: liveRes.success ? liveRes.data : undefined,
    apiBase: readAttr(scriptEl, "data-pair-api-base", "data-api-base"),
  };
}

function bootOverlay(): MountedOverlay | null {
  if (typeof document === "undefined") return null;
  const existingDesc = Object.getOwnPropertyDescriptor(
    globalThis,
    "__PAIR_OVERLAY_INSTANCE__",
  );
  if (existingDesc?.value) return null;

  const fromScript = readScriptElementConfig(document);
  const fromGlobal = readGlobalConfig();
  const merged: MountOverlayOptions = {
    ...fromScript,
    ...fromGlobal,
    doc: document,
  };
  const instance = mountPairOverlay(merged);
  Object.defineProperty(globalThis, "__PAIR_OVERLAY_INSTANCE__", {
    value: instance,
    configurable: true,
    writable: true,
  });
  return instance;
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        bootOverlay();
      },
      { once: true },
    );
  } else {
    bootOverlay();
  }
}
