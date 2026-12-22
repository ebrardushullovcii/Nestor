import type { LiveServices } from "../live-services";
import type { Utterance } from "../transcription/utterance-grouper";
import { announcesShare } from "./question-intent";

// How long "I'll share my screen" still explains what "these" points at.
const ANNOUNCED_MS = 90_000;

/** The unfinished question shown while more words are expected. */
export function pendingPreview(services: LiveServices) {
  let current: Utterance | undefined;
  function publish(speech?: Utterance) {
    if (speech === current) return;
    current = speech;
    services.emit({ type: "pending-question", text: speech?.text ?? "" });
  }
  return {
    read: () => current?.text ?? "",
    start: publish,
    replace: (speech: Utterance, next: Utterance) => {
      if (current === speech) publish(next);
    },
    speech: () => current,
    clear: () => publish(),
    finish: (speech: Utterance, wait: boolean) => {
      if (speech === current && !wait) publish();
    },
  };
}

// The sharing label can lag behind the presenter's own words.
export function shareCue(services: LiveServices) {
  let announced = -Infinity;
  return {
    hear(text: string) {
      if (announcesShare(text)) announced = services.clock();
    },
    active: () =>
      !!services.meeting?.sharing() ||
      services.clock() - announced < ANNOUNCED_MS,
  };
}
