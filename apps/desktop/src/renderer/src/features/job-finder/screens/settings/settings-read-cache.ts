/**
 * The last value Settings read, kept for as long as the window. The popup is
 * mounted each time it opens, and opening on what it showed last, while the
 * new read runs, keeps its rows from appearing one after another.
 *
 * Scoped to the preload bridge the value came from, so tests never share it.
 */
export function createReadCache<T>() {
  const values = new WeakMap<object, T>();
  return {
    read: (bridge: object | undefined): T | null =>
      (bridge && values.get(bridge)) ?? null,
    write: (bridge: object, value: T): void => {
      values.set(bridge, value);
    },
  };
}
