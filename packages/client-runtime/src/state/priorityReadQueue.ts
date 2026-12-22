import * as Effect from "effect/Effect";

/**
 * Runs at most `limit` reads at once, in arrival order. A prioritized read takes the next free
 * slot, so a file the user opens does not wait behind every background load and refresh.
 */
export function makePriorityReadQueue(limit: number) {
  let active = 0;
  const waiting: Array<{ readonly keys: ReadonlyArray<string>; start: () => void }> = [];
  const prioritized = new Set<string>();
  const startNext = () => {
    while (active < limit && waiting.length > 0) {
      active++;
      waiting.shift()!.start();
    }
  };
  const run = <A, E, R>(keys: ReadonlyArray<string>, read: Effect.Effect<A, E, R>) =>
    Effect.uninterruptibleMask((restore) => {
      let started = false;
      const waiter = { keys, start: () => {} };
      const wait = Effect.callback<void>((resume) => {
        waiter.start = () => {
          started = true;
          resume(Effect.void);
        };
        if (keys.some((key) => prioritized.has(key))) waiting.unshift(waiter);
        else waiting.push(waiter);
        startNext();
      });
      return restore(wait).pipe(
        Effect.andThen(restore(read)),
        Effect.ensuring(
          Effect.sync(() => {
            const index = waiting.indexOf(waiter);
            if (index >= 0) waiting.splice(index, 1);
            if (!started) return;
            active--;
            startNext();
          }),
        ),
      );
    });
  /** Moves a waiting read to the front, or marks one not queued yet to enter there. */
  const prioritize = (key: string) => {
    prioritized.add(key);
    const index = waiting.findIndex((waiter) => waiter.keys.includes(key));
    if (index >= 0) waiting.unshift(...waiting.splice(index, 1));
  };
  // A grouped read can omit a large patch. Keep its priority through the individual retry.
  const finish = (key: string) => prioritized.delete(key);
  return { run, prioritize, finish };
}
