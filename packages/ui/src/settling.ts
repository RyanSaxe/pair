/**
 * Tracks async visual work started during initial TSX mount (diagrams, charts,
 * plots, formulas, syntax highlighting) so the off-screen page stage can wait
 * briefly for layout and colors to settle before revealing the page.
 */
const pending = new Set<Promise<unknown>>();

export function trackSettling<T>(work: Promise<T>): Promise<T> {
  pending.add(work);
  const done = (): void => {
    pending.delete(work);
  };
  work.then(done, done);
  return work;
}

function yieldTurn(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

/** Resolves once tracked work has rendered, or when the budget runs out. */
export async function whenSettled(budgetMs: number): Promise<void> {
  if (budgetMs <= 0) return;
  const deadline = performance.now() + budgetMs;
  // Let passive effects from the initial commit run and register their work.
  await yieldTurn();
  while (pending.size > 0) {
    const left = deadline - performance.now();
    if (left <= 0) return;
    await Promise.race([
      Promise.allSettled(pending),
      new Promise<void>((resolve) => {
        setTimeout(resolve, left);
      }),
    ]);
    await yieldTurn();
  }
}
