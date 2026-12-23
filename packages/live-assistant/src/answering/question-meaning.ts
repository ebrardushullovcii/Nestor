import type { LiveAnswerModel } from "@nestor/ai-providers";
import type { LiveServices } from "../live-services";
import { soundsLikeRequest } from "../transcription/phrase-end";
import type { OwnSpeech } from "../transcription/own-speech";
import type { Utterance } from "../transcription/their-phrases";
import type { AutoAnswer } from "./auto-answer";
import { classify } from "./question-check";
import {
  announcesShare,
  fallbackIntent,
  isSmallTalk,
  plainRequest,
  type Intent,
} from "./question-intent";
import { belongs, combine } from "./joined-words";
import type { questionTopics } from "./question-topics";
import type { Question, Topic } from "./topic-list";
import { joinWords } from "./asked-phrases";
import type { Said } from "./speech-queue";
import type { visualQuestion } from "./visual-question";

export interface ThreadOptions {
  readonly model: () => LiveAnswerModel | null;
  readonly sessionId: () => string;
  /** Neither paused nor ending. */
  readonly awake: () => boolean;
  readonly image: ReturnType<typeof visualQuestion>;
  readonly own: OwnSpeech;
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

/** What their words mean next to what they said before. */
export function questionMeaning(
  services: LiveServices,
  auto: AutoAnswer,
  topics: ReturnType<typeof questionTopics>,
) {
  const sharing = shareCue(services);
  /** What this belongs to, counting what is still being answered. */
  function parent(speech: Utterance, intent: Intent) {
    const topic = topics.recent(speech);
    if (!topic) return null;
    const answering = topics.answering(topic, speech);
    // The AI waits for the rest of it.
    if (topic.sent && auto.unfinished() && !answering) return topic;
    const seen = topic.sent && !auto.waiting();
    const replied = topics.replied(topic, speech);
    return belongs(topic, speech, { ...intent, answering, seen, replied })
      ? topic
      : null;
  }
  /** The Background model reads the words and the question before them. */
  function check(
    { speech, signal }: Pick<Said, "speech" | "signal">,
    { model, sessionId }: ThreadOptions,
  ) {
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
  /** Speech goes to the Background model only where the person allows it. */
  function mayCheck({ awake }: ThreadOptions) {
    const { mode, checkUnclear } = services.settings().questions;
    return awake() && mode !== "manual" && checkUnclear === "on";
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
    const rest = restOf(speech, intent);
    if (rest) return rest;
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
    ...pictureCheck({ sharing, check, mayCheck }),
    read,
    /** While they still say it: already a question of its own. */
    alone: (speech: Utterance) =>
      soundsLikeRequest(speech.text) && !parent(speech, read(speech)),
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
}: {
  sharing: ReturnType<typeof shareCue>;
  check: (
    said: Pick<Said, "speech" | "signal">,
    options: ThreadOptions,
  ) => Promise<Intent>;
  mayCheck: (options: ThreadOptions) => boolean;
}) {
  let over = new AbortController();
  return {
    async look(card: string, next: Question, options: ThreadOptions) {
      const { image } = options;
      if (next.visual || !sharing.active() || !image.canLook()) return;
      if (!mayCheck(options)) return;
      const signal = AbortSignal.any([
        AbortSignal.timeout(CHECK_MS),
        over.signal,
      ]);
      const { visual } = await check({ speech: next, signal }, options);
      if (visual) image.attach(card, { ...next, visual });
    },
    stop() {
      over.abort();
      over = new AbortController();
    },
  };
}
