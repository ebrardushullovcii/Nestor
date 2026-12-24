import type {
  LiveSuggestionPicture,
  LiveSuggestionPictureInput,
} from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import {
  inTime,
  PAUSED,
  type Pictures,
  type QuestionPictures,
} from "./question-pictures";
import type { Question } from "./topic-list";
import type { Suggestions } from "./suggestions";

type Card = {
  readonly question: Question;
  readonly controller: AbortController;
  /** Reads the pictures from a window. */
  readonly id: string;
  readonly since: number;
  readonly taken: Promise<Pictures>;
  found?: Pictures;
};
/** For the card itself, or as the person chose. */
type By = "card" | "chosen" | "whole-tab";
const lacks = ({ found }: Card) => !!found && !found.images.length;
const onCard = (found: Pictures, id: string): LiveSuggestionPicture =>
  found.images.length
    ? { state: "ready", id }
    : {
        state: "missing",
        ...(found.problem ?? { message: "No picture was taken." }),
      };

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
  function add(card: string, question: Question, by: By = "card") {
    prune();
    if (removed.has(card)) return;
    drop(card);
    const controller = new AbortController();
    const taken =
      by === "whole-tab"
        ? pictures.wholeTab()
        : pictures.take(question, controller.signal, by);
    const since = services.clock();
    const id = services.newId();
    const entry: Card = { question, controller, since, taken, id };
    cards.set(card, entry);
    suggestions.picture(card, { state: "taking" });
    void taken.then(
      (found) => {
        if (cards.get(card) !== entry) return;
        entry.found = found;
        suggestions.picture(card, onCard(found, id));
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
      else add(id, entry.question, action === "whole-tab" ? action : "chosen");
    },
    /** What to send with a card, or null when it needs no picture. */
    forSend: async (card: string): Promise<Pictures | null> => {
      const entry = cards.get(card);
      if (!entry) return null;
      const found = entry.found ?? (await inTime(entry, services.clock()));
      return found.problem === PAUSED
        ? pictures.take(entry.question, entry.controller.signal, "press")
        : found;
    },
    /** The meeting came back, changed or was disconnected, or a Pause is over. */
    refresh() {
      prune();
      const connected = !!services.meeting?.selected();
      // None of a meeting that was closed is sent any more.
      if (!connected) pictures.clear();
      for (const [card, entry] of [...cards]) {
        // For an older question the meeting shows something else by now.
        const missing = lacks(entry) && !suggestions.find(card)?.passed;
        if (!connected || missing) add(card, entry.question);
      }
    },
    clear: () => {
      for (const card of cards.keys()) remove(card);
      removed.clear();
      pictures.clear();
    },
  };
}
