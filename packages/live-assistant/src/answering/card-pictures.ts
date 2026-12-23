import type { LiveSuggestionPictureInput } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { Pictures, QuestionPictures } from "./question-pictures";
import type { Question } from "./question-topics";
import type { Suggestions } from "./suggestions";

type Card = {
  readonly question: Question;
  readonly controller: AbortController;
  /** Reads the pictures from a window. */
  readonly id: string;
  taken: Promise<Pictures>;
  found?: Pictures;
};
/** A send never waits longer than this for a picture still being taken. */
const SEND_WAIT_MS = 4000;

const tooLate = () =>
  new Promise<Pictures>((resolve) =>
    setTimeout(
      () =>
        resolve({
          images: [],
          problem: { message: "The picture took too long." },
        }),
      SEND_WAIT_MS,
    ),
  );

/** The picture each waiting question would send. */
export function cardPictures(
  services: LiveServices,
  suggestions: Suggestions,
  pictures: QuestionPictures,
) {
  const cards = new Map<string, Card>();
  const removed = new Set<string>();
  function drop(card: string) {
    cards.get(card)?.controller.abort();
    cards.delete(card);
  }
  // Sent, dismissed and pushed-out questions take their pictures with them.
  function prune() {
    for (const card of cards.keys()) if (!suggestions.find(card)) drop(card);
    for (const card of removed)
      if (!suggestions.find(card)) removed.delete(card);
  }
  function add(card: string, question: Question, wholeTab = false) {
    prune();
    if (removed.has(card)) return;
    drop(card);
    const controller = new AbortController();
    const taken = wholeTab
      ? pictures.wholeTab()
      : pictures.take(question, controller.signal);
    const entry: Card = { question, controller, taken, id: services.newId() };
    cards.set(card, entry);
    suggestions.picture(card, { state: "taking" });
    void taken.then(
      (found) => {
        if (cards.get(card) !== entry) return;
        entry.found = found;
        suggestions.picture(
          card,
          found.images.length
            ? { state: "ready", id: entry.id }
            : {
                state: "missing",
                ...(found.problem ?? { message: "No picture was taken." }),
              },
        );
      },
      () => undefined,
    );
  }
  function remove(card: string) {
    removed.add(card);
    drop(card);
    suggestions.picture(card);
  }
  return {
    add,
    read: (id: string) =>
      [...cards.values()].find((entry) => entry.id === id)?.found?.images ?? [],
    change: ({ id, action }: LiveSuggestionPictureInput) => {
      const entry = cards.get(id);
      if (!entry) return;
      if (action === "remove") remove(id);
      else add(id, entry.question, action === "whole-tab");
    },
    /** What to send with a card, or null when it needs no picture. */
    async forSend(card: string): Promise<Pictures | null> {
      const entry = cards.get(card);
      if (!entry) return null;
      return entry.found ?? Promise.race([entry.taken, tooLate()]);
    },
    /** The meeting came back, changed or was disconnected. */
    refresh() {
      prune();
      const connected = !!services.meeting?.selected();
      for (const [card, entry] of [...cards]) {
        // The meeting shows something else by now.
        if (suggestions.find(card)?.passed) continue;
        if (!connected || (entry.found && !entry.found.images.length))
          add(card, entry.question);
      }
    },
    clear: () => {
      for (const card of cards.keys()) remove(card);
      removed.clear();
      pictures.clear();
    },
  };
}
