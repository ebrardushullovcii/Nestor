/** One pending automatic capture. Explicit sends get priority and keep their edits. */
export function capturePriority() {
  let manual: { id: string | undefined; controller: AbortController } | null =
    null;
  let background: { card: () => void; controller: AbortController } | null =
    null;
  let composing = false;
  let capturing = false;
  function interrupt() {
    manual?.controller.abort();
    manual = null;
    background?.controller.abort();
    background = null;
  }
  function reserve(id?: string) {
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
  }
  return {
    interrupt,
    reserve,
    cancelCard(id: string) {
      if (manual?.id === id) {
        manual.controller.abort();
        manual = null;
      }
    },
    busy: () => !!manual || composing,
    capturing: () => capturing,
    composing(value: boolean) {
      composing = value;
    },
    defer() {
      const pending = background;
      background = null;
      pending?.controller.abort();
      pending?.card();
    },
    start(card: () => void) {
      const entry = { card, controller: new AbortController() };
      background = entry;
      capturing = true;
      return {
        signal: entry.controller.signal,
        current: () => background === entry,
        release: () => {
          capturing = false;
          if (background === entry) background = null;
        },
      };
    },
  };
}
