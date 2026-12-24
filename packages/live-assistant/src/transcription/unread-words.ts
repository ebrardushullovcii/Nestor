import type { SpeechEvents } from "./engine-run";
import type { soundBacklog } from "./sound-backlog";

/** Then a press goes out with the words there are. */
const PATIENCE_MS = 1500;

/** Lets a press wait for what they had already said by then. */
export function unreadWords<E extends SpeechEvents>(
  { words }: ReturnType<typeof soundBacklog>,
  events: E,
) {
  let waiting: { until: string; done: () => void }[] = [];
  function check() {
    for (const { until, done } of waiting) if (words.reach(until)) done();
  }
  return {
    /** Undefined when their words are there. */
    wait: (): Promise<void> | undefined => {
      const until = words.missing(events.clock());
      if (!until) return undefined;
      return new Promise((resolve) => {
        const done = () => {
          clearTimeout(limit);
          waiting = waiting.filter((one) => one !== entry);
          resolve();
        };
        const entry = { until, done };
        const limit = setTimeout(done, PATIENCE_MS);
        waiting = [...waiting, entry];
      });
    },
    events: {
      ...events,
      caption: (heard) => {
        events.caption(heard);
        check();
      },
      read: (chunk) => {
        events.read(chunk);
        check();
      },
    } satisfies E,
  };
}
