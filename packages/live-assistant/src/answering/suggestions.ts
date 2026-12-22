import type { LiveSuggestion, LiveSuggestionPicture } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { Utterance } from "../transcription/utterance-grouper";

export type Suggestions = ReturnType<typeof createSuggestions>;

/** Older questions drop off; the newest stays on top. */
export const MAX_WAITING_QUESTIONS = 3;

/** Preserve the card identity and any open editor when a question grows. */
export function createSuggestions(services: LiveServices) {
  let pending: readonly LiveSuggestion[] = [];
  const publish = (next: readonly LiveSuggestion[]) => {
    pending = next;
    services.emit({ type: "suggestions", suggestions: pending });
  };
  const find = (id?: string) =>
    id ? pending.find((entry) => entry.id === id) : pending[0];
  return {
    list: () => pending,
    find,
    add(
      utterance: Utterance,
      flags: Pick<LiveSuggestion, "update" | "continued" | "closing"> = {},
      replace?: string,
    ) {
      const id = replace ?? services.newId();
      publish(
        [
          { ...utterance, ...flags, id },
          ...pending.filter((entry) => entry.id !== id),
        ].slice(0, MAX_WAITING_QUESTIONS),
      );
      return id;
    },
    picture(id: string, picture?: LiveSuggestionPicture) {
      if (!find(id)) return;
      publish(
        pending.map((entry) => {
          if (entry.id !== id) return entry;
          const next = { ...entry };
          delete next.picture;
          return picture ? { ...next, picture } : next;
        }),
      );
    },
    take(id?: string) {
      const found = find(id);
      if (found) publish(pending.filter((entry) => entry !== found));
      return found ?? null;
    },
    clear: () => {
      if (pending.length) publish([]);
    },
  };
}
