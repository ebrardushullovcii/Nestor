import type { LiveImageInput, LiveSightProblem } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { Utterance } from "../transcription/their-phrases";
import { atLatest } from "./at-latest";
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

/** No question waits longer than this for its picture, counted from the first time it was asked for. */
const WAIT_MS = 1500;
const TOO_LATE: Pictures = {
  images: [],
  problem: { message: "The picture took too long." },
};

interface Shot {
  readonly since: number;
  readonly taken: Promise<Pictures>;
}
/** What there is by then. */
export const inTime = ({ since, taken }: Shot, now: number) =>
  atLatest(taken, since + WAIT_MS - now, () => TOO_LATE);

/** One picture for each question, taken once more only when it fails, and none once they are switched off. */
function questionShots({ clock }: LiveServices, enabled: () => boolean) {
  const shots = new Map<string, Shot>();
  function start(
    meeting: Meeting,
    { utteranceId }: Pick<Asked, "utteranceId">,
    { at = clock(), since = clock() }: { at?: number; since?: number } = {},
  ) {
    const taken = enabled()
      ? single(meeting, at)
      : Promise.resolve({ images: [], problem: OFF });
    const shot = { since, taken };
    shots.delete(utteranceId);
    shots.set(utteranceId, shot);
    for (const id of shots.keys()) if (shots.size > KEPT) shots.delete(id);
    return shot;
  }
  return {
    start,
    clear: () => shots.clear(),
    /** A card can wait: nothing is held back for its picture. */
    async read(
      meeting: Meeting,
      asked: Asked,
      { began, patient }: { began: number; patient: boolean },
    ) {
      const wait = (shot: Shot) =>
        patient ? shot.taken : inTime(shot, clock());
      const first =
        shots.get(asked.utteranceId) ?? start(meeting, asked, { since: began });
      const found = await wait(first);
      if (found.images.length || found === TOO_LATE) return found;
      const since = Math.max(began, first.since);
      return wait(start(meeting, asked, { since }));
    },
  };
}

// "I'll share my screen. What does this do?" ends before the screen shows.
const SHARE_STARTS_MS = 4000;
async function shareStarts(meeting: Meeting, signal: AbortSignal, ms: number) {
  for (let left = ms; left > 0 && !meeting.sharing(); left -= 200) {
    signal.throwIfAborted();
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** Who waits: nobody yet, the person who pressed, or a card. */
type For = "itself" | "press" | "card";

/**
 * Pictures of the connected meeting, and only of it. One is taken the moment
 * they stop speaking, before deciding whether it was a question, so the
 * answer sees what they were pointing at. It stays in memory until used.
 */
export function questionPictures(services: LiveServices) {
  const enabled = () => services.settings().questions.screenQuestions;
  const shots = questionShots(services, enabled);
  async function find(
    asked: Asked,
    signal: AbortSignal,
    by: For,
  ): Promise<Pictures> {
    const { meeting } = services;
    if (!meeting?.selected()) return { images: [], problem: NOT_CONNECTED };
    const began = services.clock();
    // What they are about to show takes its time, but not after a press.
    const within = by === "press" ? WAIT_MS : undefined;
    if (asked.scope === "sequence" || asked.scope === "unfolding") {
      const unfolding = asked.scope === "unfolding";
      const views = await meeting
        .collect({ signal, unfolding, within })
        .catch(() => undefined);
      signal.throwIfAborted();
      if (views?.length) return { images: views };
    }
    if (announcesShare(asked.text) && !meeting.sharing()) {
      await shareStarts(meeting, signal, within ?? SHARE_STARTS_MS);
      shots.start(meeting, asked, within ? { since: began } : {});
    }
    return shots.read(meeting, asked, { began, patient: by === "card" });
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
      if (enabled() && meeting?.selected())
        shots.start(meeting, speech, { at: Date.parse(speech.heardAt) });
    },
    take: async (
      asked: Asked,
      signal: AbortSignal,
      by: For,
    ): Promise<Pictures> => {
      const found = await find(asked, signal, by);
      // Switched off while it was being taken.
      return enabled() ? found : { images: [], problem: OFF };
    },
    wholeTab: () => {
      const { meeting } = services;
      return meeting?.selected()
        ? single(meeting, services.clock(), true)
        : Promise.resolve({ images: [], problem: NOT_CONNECTED });
    },
    clear: () => shots.clear(),
  };
}
export type QuestionPictures = ReturnType<typeof questionPictures>;
