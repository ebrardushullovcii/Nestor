/** A picture the person asked for goes first. */
export function capturePriority() {
  let manual: { id: string | undefined; controller: AbortController } | null =
    null;
  function interrupt() {
    manual?.controller.abort();
    manual = null;
  }
  return {
    interrupt,
    reserve(id?: string) {
      interrupt();
      const entry = { id, controller: new AbortController() };
      manual = entry;
      return {
        signal: entry.controller.signal,
        current: () => manual === entry,
        release: () => {
          if (manual === entry) manual = null;
        },
      };
    },
    cancelCard(id: string) {
      if (manual?.id === id) interrupt();
    },
    busy: () => !!manual,
  };
}
