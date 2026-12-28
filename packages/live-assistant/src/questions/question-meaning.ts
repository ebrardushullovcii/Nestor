import type { LiveAnswerModel } from "@nestor/ai-providers";
import { soundsLikeRequest } from "../language/phrase-end";
import {
  announcesShare,
  demands,
  fallbackIntent,
  isSmallTalk,
  plainRequest,
  reacts,
} from "../language/question-intent";
import {
  type Intent,
  joinWords,
  type Question,
  type Topic,
  type Utterance,
} from "../language/speech";
import type { LiveServices } from "../ports";
import { checksUnclear } from "../settings/speech-consent";
import { isLate } from "../timing";
import type { OwnSpeech } from "../transcription/own-speech";
import { belongs, combine } from "./joined-words";
import type { questionCards } from "./question-cards";
import { classify } from "./question-check";
import type { Said } from "./speech-queue";
import type { questionTopics } from "./topics";

/** What a press has to do with the words that follow it. */
interface PressedWords {
  /** Whether the answer to it has begun. Undefined when nobody pressed for it. */
  readonly pressedFor: (topic: Topic) => "waiting" | "begun" | undefined;
  readonly canGrow: (question: Question, topic: Topic | null) => boolean;
  /** False when no press can take it any more. */
  readonly grow: (
    question: Question,
    topic: Topic | null,
    within?: readonly Utterance[],
  ) => boolean;
}

export interface ThreadOptions {
  readonly model: () => LiveAnswerModel | null;
  readonly sessionId: () => string;
  /** Neither paused nor ending. */
  readonly awake: () => boolean;
  readonly stillCurrent: (speech: Utterance) => boolean;
  readonly cards: ReturnType<typeof questionCards>;
  readonly own: OwnSpeech;
  readonly press: () => PressedWords;
  /** What they are asking may have changed. */
  readonly changed: () => void;
}

// A slow check leaves the local cues to decide. It never shares its time with
// anything a person can set.
const CHECK_MS = 4000;
/** Words that ask something go on without it sooner. */
const ASKED_CHECK_MS = 2000;

// How long "I'll share my screen" still explains what "these" points at.
const ANNOUNCED_MS = 90_000;

// The sharing label can lag behind the presenter's own words.
function shareCue(services: LiveServices) {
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

/** The rest of a sentence belongs to its beginning, however it sounds. */
function restOf({ text, rest }: Utterance, intent: Intent): Intent | null {
  if (!rest || reacts(text) || intent.kind === "wait") return null;
  if (rest.asked) return { ...intent, kind: "continue" };
  // They dismissed "Tell me" before it was a question.
  const begun = !/[.?!]$/.test(rest.after);
  return begun && soundsLikeRequest(joinWords(rest.after, text))
    ? { ...intent, kind: "new" }
    : null;
}

/** What the answer to a question has to do with the words behind it. */
function behindAnswers(
  topics: ReturnType<typeof questionTopics>,
  { press, cards }: Pick<ThreadOptions, "press" | "cards">,
) {
  /** Whether the answer to the question before it has begun. Undefined when nobody pressed for that, or it was replied to. */
  const pressedBefore = (speech: Utterance, topic = topics.recent(speech)) =>
    topic?.sent && !topics.replied(topic, speech)
      ? press().pressedFor(topic)
      : undefined;
  /** Its answer began, or failed. What they say from then on is mostly about that. */
  const answered = (topic: Topic | null) =>
    !!topic?.sent &&
    !cards.auto.unseen() &&
    press().pressedFor(topic) !== "waiting";
  /** Said while a pressed answer has no word yet, so it goes with it: no check has to say so. Later only what changes the task does. */
  function goesOn(speech: Utterance, intent: Intent, topic: Topic | null) {
    if (!topic || intent.kind !== "ignore" || reacts(speech.text)) return null;
    const goes = answered(topic)
      ? demands(speech.text) && !topics.answering(topic, speech)
      : pressedBefore(speech, topic) === "waiting";
    return goes ? { ...intent, kind: "continue" as const } : null;
  }
  return { pressedBefore, answered, goesOn };
}

/** The Background model reads the words and the question before them. */
function checking(
  { model, sessionId }: Pick<ThreadOptions, "model" | "sessionId">,
  around: (
    speech: Utterance,
  ) => Omit<
    Parameters<typeof classify>[1],
    "speech" | "timeoutMs" | "sessionId"
  >,
) {
  /** The newest words that ask for nothing: the model said so, or it couldn't and this is a guess. */
  let nothing: readonly { text: string; guessed: boolean }[] = [];
  return {
    check: async ({ speech, signal }: Pick<Said, "speech" | "signal">) => {
      const { text } = speech;
      const timeoutMs = soundsLikeRequest(text) ? ASKED_CHECK_MS : CHECK_MS;
      const of = { ...around(speech), speech, timeoutMs };
      let guessed = false;
      // It failed or took too long, so the person still sees them.
      const fallback = () => {
        guessed = true;
        return of.fallback();
      };
      const input = { ...of, fallback, sessionId: sessionId() };
      const intent = await classify(model(), input, signal);
      if (intent.kind === "ignore")
        nothing = [{ text, guessed }, ...nothing].slice(0, 3);
      return intent;
    },
    tells: ({ text }: Utterance) => {
      const known = nothing.find((one) => one.text === text);
      return isSmallTalk(text) || (known ? !known.guessed : reacts(text));
    },
  };
}

/** Keep an older, complete card separate when catching up on two new
 * requests within the usual three-second window for joining questions. */
function separate(services: LiveServices, topic: Topic, intent: Intent) {
  return (
    intent.kind === "new" &&
    !!topic.card &&
    !topic.incomplete &&
    isLate(services, topic.speech)
  );
}

/** What their words mean next to what they said before. */
export function questionMeaning(
  services: LiveServices,
  options: ThreadOptions,
  topics: ReturnType<typeof questionTopics>,
) {
  const { cards, awake } = options;
  const { auto } = cards;
  const sharing = shareCue(services);
  const { pressedBefore, answered, goesOn } = behindAnswers(topics, options);
  /** The person has an answer, or is giving one. Whether these words change that takes more than their beginning. */
  const dealtWith = (topic: Topic | null, speech: Utterance) =>
    !!topic && (answered(topic) || topics.answering(topic, speech));
  /** What this belongs to, counting what is still being answered. */
  function parent(speech: Utterance, intent: Intent) {
    const topic = topics.recent(speech);
    if (!topic || separate(services, topic, intent)) return null;
    const answering = topics.answering(topic, speech);
    // The AI waits for the rest of it.
    if (topic.sent && auto.unfinished() && !answering) return topic;
    const seen = !!topic.stopped || (topic.sent && !auto.waiting());
    const replied = topics.replied(topic, speech);
    if (belongs(topic, speech, { ...intent, answering, seen, replied }))
      return topic;
    return soundsLikeRequest(speech.text) ? topics.setUp(speech) : null;
  }
  const { check, tells } = checking(options, (speech) => {
    const topic = topics.recent(speech);
    return {
      previous: topic?.speech ?? null,
      incomplete: topic?.incomplete ?? false,
      answering: dealtWith(topic, speech),
      sharing: sharing.active(),
      fallback: () => read(speech),
    };
  });
  /** In Manual nothing is sent without a press. */
  function mayCheck() {
    const { questions, ownSpeech } = services.settings();
    return awake() && questions.mode !== "manual" && checksUnclear(ownSpeech);
  }
  function read(speech: Utterance): Intent {
    const topic = topics.recent(speech);
    const previous = dealtWith(topic, speech) ? null : (topic?.speech ?? null);
    const intent = fallbackIntent(previous, speech, {
      incomplete: !!topic?.incomplete || auto.unfinished(),
      sharing: sharing.active(),
    });
    const more = restOf(speech, intent) ?? goesOn(speech, intent, topic);
    if (more) return more;
    // "We have a bug. What would you check?" is whole without the one before.
    const alone =
      intent.kind === "continue" &&
      soundsLikeRequest(speech.text) &&
      !parent(speech, intent);
    return alone ? { ...intent, kind: "new" } : intent;
  }
  return {
    sharing,
    parent,
    check,
    mayCheck,
    ...pictureCheck({ sharing, check, mayCheck, cards }),
    read,
    /** Too late to go with it, so it has to be seen. */
    adds: (speech: Utterance) =>
      !tells(speech) && pressedBefore(speech) === "begun",
    /** While they still say it: already a question of its own, behind what was set up for it. */
    opens: (speech: Utterance) => {
      if (!soundsLikeRequest(speech.text)) return null;
      const before = parent(speech, read(speech));
      const own = !before || before === topics.setUp(speech);
      return own ? { setUp: before?.speech.text ?? "" } : null;
    },
    /** A request, or the rest of one still open: no check has to confirm it. */
    plain: (speech: Utterance, intent: Intent) => {
      const topic = parent(speech, intent);
      return plainRequest(intent, speech, !!topic && !answered(topic));
    },
    joined(speech: Utterance, intent: Intent, topic: Topic | null): Question {
      const changed = !!topic && topics.answering(topic, speech);
      const question = combine(speech, intent, topic);
      return changed ? { ...question, changed } : question;
    },
    question: (speech: Utterance, intent: Intent) =>
      combine(speech, intent, parent(speech, intent)),
  };
}

/** Only the check can tell that "what does it print?" means their screen. */
function pictureCheck({
  sharing,
  check,
  mayCheck,
  cards,
}: Pick<ThreadOptions, "cards"> & {
  sharing: ReturnType<typeof shareCue>;
  check: (said: Pick<Said, "speech" | "signal">) => Promise<Intent>;
  mayCheck: () => boolean;
}) {
  let over = new AbortController();
  return {
    async look(card: string, next: Question) {
      if (next.visual || !sharing.active() || !cards.canLook()) return;
      if (!mayCheck()) return;
      const signal = AbortSignal.any([
        AbortSignal.timeout(CHECK_MS),
        over.signal,
      ]);
      const { visual } = await check({ speech: next, signal });
      if (visual) cards.attach(card, { ...next, visual });
    },
    stop() {
      over.abort();
      over = new AbortController();
    },
  };
}
