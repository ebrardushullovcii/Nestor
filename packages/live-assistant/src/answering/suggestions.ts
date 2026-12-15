import type { LiveSuggestion } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { Utterance } from "../transcription/utterance-grouper";

/** Pending suggestions, newest first; never stored. */
export interface Suggestions {
  readonly list: () => readonly LiveSuggestion[];
  /** Adds one, dropping the oldest past `questions.maxSuggestions`. */
  readonly add: (utterance: Utterance) => void;
  /** Removes and returns one (the newest when no id is given). */
  readonly take: (id?: string) => LiveSuggestion | null;
  readonly clear: () => void;
}

export function createSuggestions(services: LiveServices): Suggestions {
  let pending: readonly LiveSuggestion[] = [];
  const publish = (next: readonly LiveSuggestion[]) => {
    pending = next;
    services.emit({ type: "suggestions", suggestions: pending });
  };

  return {
    list: () => pending,
    add(utterance) {
      const max = services.settings().questions.maxSuggestions;
      publish(
        [{ id: services.newId(), ...utterance }, ...pending].slice(0, max),
      );
    },
    take(id) {
      const found = id ? pending.find((entry) => entry.id === id) : pending[0];
      if (found) publish(pending.filter((entry) => entry !== found));
      return found ?? null;
    },
    clear: () => (pending.length > 0 ? publish([]) : undefined),
  };
}
