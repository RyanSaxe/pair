export type EsbuildModule = typeof import("esbuild");

let esbuildPromise: Promise<EsbuildModule> | null = null;

export async function loadEsbuild(): Promise<EsbuildModule> {
  if (!esbuildPromise) {
    esbuildPromise = import("esbuild").catch((err: unknown) => {
      esbuildPromise = null;
      throw err;
    });
  }
  return esbuildPromise;
}
