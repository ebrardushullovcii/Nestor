import type { LiveAnswerModel } from "@nestor/ai-providers";
import type { LiveServices } from "../live-services";
import { checksUnclear } from "../settings/speech-consent";
import { soundsLikeRequest } from "../transcription/phrase-end";
import type { OwnSpeech } from "../transcription/own-speech";
import { speechGapMs, type Utterance } from "../transcription/their-phrases";
import { classify } from "./question-check";
import {
  announcesShare,
  fallbackIntent,
  isSmallTalk,
  plainRequest,
  type Intent,
} from "./question-intent";
import { belongs, combine, SAME_BREATH_MS } from "./joined-words";
import type { questionTopics } from "./question-topics";
import type { Question, Topic } from "./topic-list";
import { joinWords } from "./asked-phrases";
import type { Said } from "./speech-queue";
import type { questionSender } from "./send-question";
import type { visualQuestion } from "./visual-question";

export interface ThreadOptions {
  readonly model: () => LiveAnswerModel | null;
  readonly sessionId: () => string;
  /** Neither paused nor ending. */
  readonly awake: () => boolean;
  readonly image: ReturnType<typeof visualQuestion>;
  readonly own: OwnSpeech;
  /** What a press has to do with the words that follow it. */
  readonly press: () => Pick<
    ReturnType<typeof questionSender>,
    "pressedFor" | "canGrow" | "grow"
  >;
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
  if (!rest || isSmallTalk(text) || intent.kind === "wait") return null;
  if (rest.asked) return { ...intent, kind: "continue" };
  // They dismissed "Tell me" before it was a question.
  const begun = !/[.?!]$/.test(rest.after);
  return begun && soundsLikeRequest(joinWords(rest.after, text))
    ? { ...intent, kind: "new" }
    : null;
}

/** What a press has to do with the words behind its question. */
function behindPresses(
  topics: ReturnType<typeof questionTopics>,
  press: ThreadOptions["press"],
) {
  /** Whether the answer to the question before it has begun. Undefined when nobody pressed for that, or it was replied to. */
  const pressedBefore = (speech: Utterance, topic = topics.recent(speech)) =>
    topic?.sent && !topics.replied(topic, speech)
      ? press().pressedFor(topic.speech)
      : undefined;
  /** Said right behind a question they want answered, so it goes with it. No check has to say so. */
  function behindPress(speech: Utterance, intent: Intent, topic: Topic | null) {
    const ignored = intent.kind === "ignore" && !isSmallTalk(speech.text);
    const answer = ignored && pressedBefore(speech, topic);
    if (!answer || !topic) return null;
    const near = speechGapMs(topic.speech, speech) <= SAME_BREATH_MS;
    return answer === "waiting" || near
      ? { ...intent, kind: "continue" as const }
      : null;
  }
  return { pressedBefore, behindPress };
}

/** What their words mean next to what they said before. */
export function questionMeaning(
  services: LiveServices,
  { image, press, model, sessionId, awake }: ThreadOptions,
  topics: ReturnType<typeof questionTopics>,
) {
  const { auto } = image;
  const sharing = shareCue(services);
  const { pressedBefore, behindPress } = behindPresses(topics, press);
  /** What this belongs to, counting what is still being answered. */
  function parent(speech: Utterance, intent: Intent) {
    const topic = topics.recent(speech);
    if (!topic) return null;
    const answering = topics.answering(topic, speech);
    // The AI waits for the rest of it.
    if (topic.sent && auto.unfinished() && !answering) return topic;
    const seen = !!topic.stopped || (topic.sent && !auto.waiting());
    const replied = topics.replied(topic, speech);
    if (belongs(topic, speech, { ...intent, answering, seen, replied }))
      return topic;
    return soundsLikeRequest(speech.text) ? topics.setUp(speech) : null;
  }
  /** The Background model reads the words and the question before them. */
  function check({ speech, signal }: Pick<Said, "speech" | "signal">) {
    const topic = topics.recent(speech);
    const input = {
      timeoutMs: soundsLikeRequest(speech.text) ? ASKED_CHECK_MS : CHECK_MS,
      previous: topic?.speech ?? null,
      incomplete: topic?.incomplete ?? false,
      answering: !!topic && topics.answering(topic, speech),
      sharing: sharing.active(),
      speech,
      sessionId: sessionId(),
    };
    return classify(model(), input, signal);
  }
  /** In Manual nothing is sent without a press. */
  function mayCheck() {
    const { questions, ownSpeech } = services.settings();
    return awake() && questions.mode !== "manual" && checksUnclear(ownSpeech);
  }
  function read(speech: Utterance): Intent {
    const topic = topics.recent(speech);
    // Whether it changes what they are answering takes more than its first words.
    const answering = !!topic && topics.answering(topic, speech);
    const previous = answering ? null : (topic?.speech ?? null);
    const intent = fallbackIntent(previous, speech, {
      incomplete: !!topic?.incomplete || auto.unfinished(),
      sharing: sharing.active(),
    });
    const goesOn = restOf(speech, intent) ?? behindPress(speech, intent, topic);
    if (goesOn) return goesOn;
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
    ...pictureCheck({ sharing, check, mayCheck, image }),
    read,
    /** Too late to go with it, so it has to be seen. */
    adds: (speech: Utterance) => pressedBefore(speech) === "begun",
    /** While they still say it: already a question of its own, behind what was set up for it. */
    opens: (speech: Utterance) => {
      if (!soundsLikeRequest(speech.text)) return null;
      const before = parent(speech, read(speech));
      const own = !before || before === topics.setUp(speech);
      return own ? { setUp: before?.speech.text ?? "" } : null;
    },
    /** A request, or the rest of one still open: no check has to confirm it. */
    plain: (speech: Utterance, intent: Intent) =>
      plainRequest(intent, speech, !!parent(speech, intent)),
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
  image,
}: Pick<ThreadOptions, "image"> & {
  sharing: ReturnType<typeof shareCue>;
  check: (said: Pick<Said, "speech" | "signal">) => Promise<Intent>;
  mayCheck: () => boolean;
}) {
  let over = new AbortController();
  return {
    async look(card: string, next: Question) {
      if (next.visual || !sharing.active() || !image.canLook()) return;
      if (!mayCheck()) return;
      const signal = AbortSignal.any([
        AbortSignal.timeout(CHECK_MS),
        over.signal,
      ]);
      const { visual } = await check({ speech: next, signal });
      if (visual) image.attach(card, { ...next, visual });
    },
    stop() {
      over.abort();
      over = new AbortController();
    },
  };
}
