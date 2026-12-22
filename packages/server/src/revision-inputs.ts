import path from "node:path";
import type { Collection } from "@ryansaxe/pair-protocol";
import { assertSafeId, readJsonIfExists, writeJsonAtomic } from "./fs-utils.ts";

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function revisionInputsPath(
  stateDir: string,
  artifactId: string,
  revNum: number,
): string {
  return path.join(
    stateDir,
    "artifacts",
    assertSafeId(artifactId, "artifactId"),
    "revisions",
    `${revNum}.inputs.json`,
  );
}

function readTargetOverlayInputs(
  stateDir: string,
  targetId: string,
): Record<string, unknown> {
  const safeId = assertSafeId(targetId, "targetId");
  const raw = readJsonIfExists(
    path.join(stateDir, "targets", safeId, "overlay.json"),
  );
  if (!isPlainRecord(raw)) return {};
  const inputs = Reflect.get(raw, "inputs");
  return isPlainRecord(inputs) ? { ...inputs } : {};
}

export function readStoredRevisionInputs(
  stateDir: string,
  artifactId: string,
  revNum: number,
): Record<string, unknown> | null {
  const raw = readJsonIfExists(
    revisionInputsPath(stateDir, artifactId, revNum),
  );
  return isPlainRecord(raw) ? { ...raw } : null;
}

export function writeStoredRevisionInputs(options: {
  readonly stateDir: string;
  readonly artifactId: string;
  readonly revNum: number;
  readonly inputs: Readonly<Record<string, unknown>>;
}): void {
  writeJsonAtomic(
    revisionInputsPath(options.stateDir, options.artifactId, options.revNum),
    { ...options.inputs },
  );
}

export function snapshotCurrentInputsForRevision(options: {
  readonly stateDir: string;
  readonly artifactId: string;
  readonly revNum: number;
  readonly collections: readonly Collection[];
}): void {
  const { stateDir, artifactId, revNum, collections } = options;
  if (readStoredRevisionInputs(stateDir, artifactId, revNum) !== null) return;
  const direct = readTargetOverlayInputs(stateDir, artifactId);
  const owner = collections.find((col) =>
    col.pages.some((p) => p.artifactId === artifactId),
  );
  const collectionInputs = owner
    ? readTargetOverlayInputs(stateDir, owner.id)
    : {};
  writeStoredRevisionInputs({
    stateDir,
    artifactId,
    revNum,
    inputs: {
      ...collectionInputs,
      ...direct,
    },
  });
}
