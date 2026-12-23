import type { LiveImageInput, LiveSightProblem } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { Utterance } from "../transcription/their-phrases";
import { sightProblem } from "./capture-problem";
import { announcesShare } from "./question-intent";
import type { Question } from "./question-topics";
import type { AnswerAsk } from "./turn-prompt";

export interface Pictures {
  readonly images: readonly LiveImageInput[];
  /** Why there is none, for the person. The question still goes out. */
  readonly problem?: LiveSightProblem;
}
/** The question with its picture, or as text and a note on what is missing. */
export function withPictures(
  ask: AnswerAsk,
  found: Pictures | null,
): AnswerAsk {
  if (!found) return ask;
  return found.images.length
    ? { ...ask, images: found.images, windowImage: true }
    : {
        ...ask,
        missingPicture: found.problem ?? { message: "No picture was taken." },
      };
}

type Asked = Pick<Question, "utteranceId" | "heardAt" | "text" | "scope">;
type Meeting = NonNullable<LiveServices["meeting"]>;

// A few questions can be waiting at once; older pictures are never used.
const KEPT = 4;
const OFF: LiveSightProblem = { message: "Screen questions are off." };
const NOT_CONNECTED: LiveSightProblem = {
  message: "No meeting is connected.",
  fix: "choose-source",
};

async function single(
  meeting: Meeting,
  at: number,
  wholeTab = false,
): Promise<Pictures> {
  const kept = wholeTab ? undefined : meeting.view?.(at);
  if (kept) return { images: [kept] };
  const problem = meeting.blocked();
  if (problem && !wholeTab) return { images: [], problem };
  try {
    return { images: [await meeting.capture(wholeTab)] };
  } catch (error) {
    return { images: [], problem: sightProblem(error) };
  }
}

// "I'll share my screen. What does this do?" ends before the screen shows.
async function shareStarts(meeting: Meeting, signal: AbortSignal) {
  for (let i = 0; i < 20 && !meeting.sharing(); i++) {
    signal.throwIfAborted();
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/**
 * Pictures of the connected meeting, and only of it. One is taken the moment
 * they stop speaking, before deciding whether it was a question, so the
 * answer sees what they were pointing at. It stays in memory until used.
 */
export function questionPictures(services: LiveServices) {
  const early = new Map<string, Promise<Pictures>>();
  const enabled = () => services.settings().questions.screenQuestions;
  async function find(asked: Asked, signal: AbortSignal): Promise<Pictures> {
    const { meeting } = services;
    if (!meeting?.selected()) return { images: [], problem: NOT_CONNECTED };
    if (asked.scope === "sequence" || asked.scope === "unfolding") {
      const unfolding = asked.scope === "unfolding";
      const views = await meeting
        .collect({ signal, unfolding })
        .catch(() => undefined);
      signal.throwIfAborted();
      if (views?.length) return { images: views };
    }
    if (announcesShare(asked.text) && !meeting.sharing())
      await shareStarts(meeting, signal);
    else {
      const first = await early.get(asked.utteranceId);
      if (first?.images.length) return first;
    }
    return single(meeting, services.clock());
  }
  return {
    enabled,
    /** They are sharing something and a picture of it would go through. */
    available: () => {
      const { meeting } = services;
      return enabled() && !!meeting?.sharing() && !meeting.blocked();
    },
    heard(speech: Utterance) {
      const { meeting } = services;
      if (!enabled() || !meeting?.selected()) return;
      early.delete(speech.utteranceId);
      early.set(
        speech.utteranceId,
        single(meeting, Date.parse(speech.heardAt)),
      );
      for (const id of early.keys()) if (early.size > KEPT) early.delete(id);
    },
    take: async (asked: Asked, signal: AbortSignal): Promise<Pictures> => {
      const found = await find(asked, signal);
      // Switched off while it was being taken.
      return enabled() ? found : { images: [], problem: OFF };
    },
    wholeTab: () => {
      const { meeting } = services;
      return meeting?.selected()
        ? single(meeting, services.clock(), true)
        : Promise.resolve({ images: [], problem: NOT_CONNECTED });
    },
    clear: () => early.clear(),
  };
}
export type QuestionPictures = ReturnType<typeof questionPictures>;
