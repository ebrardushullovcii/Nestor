import type { CompanionState } from "./companion-state";

export async function runExclusively<T>(
  runtime: CompanionState,
  key: string,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = runtime.locks.get(key);
  let unlock!: () => void;
  const lock = new Promise<void>((resolve) => {
    unlock = resolve;
  });
  runtime.locks.set(key, lock);
  try {
    await previous;
    return await operation();
  } finally {
    unlock();
    if (runtime.locks.get(key) === lock) runtime.locks.delete(key);
  }
}
