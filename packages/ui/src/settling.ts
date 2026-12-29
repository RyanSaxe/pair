/**
 * Tracks async visual work started during initial TSX mount so the off-screen
 * page stage can wait briefly for layout and colors to settle before reveal.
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

const yieldTurn = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

export async function whenSettled(budgetMs: number): Promise<void> {
  if (budgetMs <= 0) return;
  const deadline = performance.now() + budgetMs;
  await yieldTurn();
  while (pending.size > 0) {
    const left = deadline - performance.now();
    if (left <= 0) return;
    await Promise.race([
      Promise.allSettled(pending),
      new Promise<void>((resolve) => setTimeout(resolve, left)),
    ]);
    await yieldTurn();
  }
}
