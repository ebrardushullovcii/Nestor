import { useMemo } from "react";
import type {
  LiveComingAnswer,
  LiveSuggestion,
  LiveTurn,
} from "@nestor/contracts";
import { soundsLikeRequest, waitingSuggestion } from "@nestor/live-assistant";
import type { LiveViewState } from "../state/apply-live-event";
import { useLiveValue } from "../state/live-store";
import { canAnswer } from "../models/answer-route";
import { showsAlone, standsAlone } from "../questions/current-question";
import { keyFails } from "./turn-failure";

const NONE: readonly LiveComingAnswer[] = [];

/** Stopped or failed, and the same was asked again since. A picture without words is replaced by the next one, a file only by itself. */
const isReplaced = (
  { status, question, files = [] }: LiveTurn,
  later: readonly LiveTurn[],
) =>
  /cancelled|failed/.test(status) &&
  later.some(
    (turn) =>
      (question ? turn.question.includes(question) : !turn.question) &&
      files.every(({ name }) => turn.files?.some((file) => file.name === name)),
  );

/** Over before its first word: the later one, or its card, has its place. */
const isElsewhere = (turn: LiveTurn, replaced: boolean) =>
  !turn.answer && (replaced || (turn.status === "cancelled" && !!turn.heard));

/** What came by itself over an earlier answer is seen only once the AI answers it. */
const onItsWay = ({ coming, turns }: LiveViewState) =>
  !!coming?.some(({ unsure }) => !unsure || !turns?.length);

/** An answer is written or on its way, so there is something to stop. */
export const isAnswering = (view: LiveViewState) =>
  onItsWay(view) ||
  !!view.currentQuestion?.pressed ||
  !!view.turns?.some(({ status }) => status === "streaming");

/** What Stop would end is an older answer, above the newest. */
export const stopsAbove = (view: LiveViewState) =>
  isAnswering(view) &&
  !onItsWay(view) &&
  !view.currentQuestion?.pressed &&
  view.turns.findLast(({ status }) => status !== "skipped")?.status !==
    "streaming";

/** Small talk Nestor chose not to answer stays in the transcript and in Review. */
const smallTalk = (turn: LiveTurn) =>
  turn.status === "skipped" && turn.trigger === "detected_question";

/** A card waits. */
const questionWaits = (view: LiveViewState) => !!waitingSuggestion(view);

/** They asked something, on a card or, in Manual, only heard. */
export const isAsked = (view: LiveViewState) =>
  questionWaits(view) ||
  (view.settings.questions.mode === "manual" &&
    standsAlone(view) &&
    soundsLikeRequest(view.currentQuestion?.text ?? ""));

/** Pressing Answer now would help: not while an answer is written, while paused, with nothing to answer, or when no answer can come. */
const helpsNow = (view: LiveViewState) =>
  !!view.currentQuestion?.text &&
  canAnswer(view) &&
  view.session?.status !== "paused" &&
  !isAnswering(view) &&
  !view.coming?.length &&
  !keyFails(view);

/** Answer now is the one filled button: no question has its own. */
export const answerNowLeads = (view: LiveViewState) =>
  helpsNow(view) && !questionWaits(view) && !showsAlone(view);

/** With only the controls there is no card, so it leads when they asked something. */
export const answerNowLeadsAlone = (view: LiveViewState) =>
  helpsNow(view) && isAsked(view);

/**
 * The questions of the chat, those still on their way included. One on its way
 * has the id of its answer, so nothing moves when that begins, and it takes the
 * place of its card.
 */
export function useShownTurns() {
  const turns = useLiveValue((view) => view.turns);
  const suggestions = useLiveValue((view) => view.suggestions);
  const coming = useLiveValue((view) => view.coming) ?? NONE;
  return useMemo(() => {
    if (!turns || !suggestions) return null;
    const begun = new Set(turns.map((turn) => turn.id));
    const onTheirWay = coming.filter(({ turn }) => !begun.has(turn.id));
    // The live question already shows a tentative automatic answer. Leave
    // the previous answer in place until the new one is confirmed.
    const visible = onTheirWay.filter(
      ({ unsure, pressed, waitingFor }) =>
        !unsure || pressed || (!waitingFor && !turns.length),
    );
    const all = [...turns, ...visible.map(({ turn }) => turn)];
    const cards = new Set(coming.map(({ card }) => card));
    const replaced = new Set(
      all.filter((turn, at) => isReplaced(turn, all.slice(at + 1))),
    );
    return {
      turns: all.filter(
        (turn) => !smallTalk(turn) && !isElsewhere(turn, replaced.has(turn)),
      ),
      replaced,
      onTheirWay,
      suggestions: suggestions.filter(
        ({ id }: LiveSuggestion) => !cards.has(id),
      ),
    };
  }, [turns, suggestions, coming]);
}
