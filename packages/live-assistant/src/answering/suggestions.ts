import type { LiveSuggestion } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { Utterance } from "../transcription/utterance-grouper";

export type Suggestions = ReturnType<typeof createSuggestions>;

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
      flags: Pick<
        LiveSuggestion,
        "update" | "visual" | "continued" | "closing"
      > = {},
      replace?: string,
    ) {
      const max = services.settings().questions.maxSuggestions;
      const id = replace ?? services.newId();
      publish(
        [
          {
            id,
            ...utterance,
            ...flags,
            ...(replace && find(replace)?.includeWindow
              ? { includeWindow: true }
              : {}),
          },
          ...pending.filter((entry) => entry.id !== id),
        ].slice(0, max),
      );
      return id;
    },
    attach(id: string, include: boolean) {
      const item = find(id);
      if (!item?.visual || (include && !services.meeting?.selected()))
        throw new Error("Choose a meeting window for this question.");
      publish(
        pending.map((entry) =>
          entry.id === id ? { ...entry, includeWindow: include } : entry,
        ),
      );
    },
    detach(hideVisuals = false) {
      if (
        pending.some(
          (item) => item.includeWindow || (hideVisuals && item.visual),
        )
      )
        publish(
          pending.map((item) => ({
            ...item,
            includeWindow: false,
            ...(hideVisuals ? { visual: false } : {}),
          })),
        );
    },
    limit(max: number) {
      if (pending.length > max) publish(pending.slice(0, max));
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
