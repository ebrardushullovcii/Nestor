import type { LiveImageInput, LiveSightProblem } from "@nestor/contracts";
import { announcesShare } from "../language/question-intent";
import type { Question, Utterance } from "../language/speech";
import type { LiveServices } from "../ports";
import { atLatest } from "../timing";
import { sightProblem } from "./capture-problem";

export interface Pictures {
  readonly images: readonly LiveImageInput[];
  /** Why there is none, for the person. The question still goes out. */
  readonly problem?: LiveSightProblem;
}

type Asked = Pick<Question, "utteranceId" | "heardAt" | "text" | "scope">;
type Meeting = NonNullable<LiveServices["meeting"]>;

// A few questions can be waiting at once; older pictures are never used.
const KEPT = 4;
const OFF: LiveSightProblem = { message: "Automatic screenshots are off." };
/** Nothing is looked at in Pause, unless the person asks for it. */
export const PAUSED: LiveSightProblem = {
  message: "Paused, so no picture was taken.",
};
const NOT_CONNECTED: LiveSightProblem = {
  message: "No meeting is connected.",
  fix: "choose-source",
};

async function single(
  meeting: Meeting,
  at: number,
  wholeTab = false,
): Promise<Pictures> {
  // Revocation or a hidden window takes precedence over a cached slide.
  const problem = meeting.blocked();
  if (problem && !wholeTab) return { images: [], problem };
  const kept = wholeTab ? undefined : meeting.view?.(at);
  if (kept) return { images: [kept] };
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

type Refused = (by: For) => LiveSightProblem | undefined;

/** One picture for each question, taken once more only when it fails, and none while that is refused. */
function questionShots({ clock }: LiveServices, refused: Refused) {
  const shots = new Map<string, Shot>();
  function start(
    meeting: Meeting,
    { utteranceId }: Pick<Asked, "utteranceId">,
    {
      by,
      at = clock(),
      since = clock(),
    }: { by: For; at?: number; since?: number },
  ) {
    const problem = refused(by);
    const taken = problem
      ? Promise.resolve({ images: [], problem })
      : single(meeting, at);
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
      { began, by }: { began: number; by: For },
    ) {
      const wait = (shot: Shot) =>
        by === "card" || by === "chosen" ? shot.taken : inTime(shot, clock());
      const first =
        shots.get(asked.utteranceId) ??
        start(meeting, asked, { by, since: began });
      const found = await wait(first);
      // A dismissed card, replacement window or permission failure cannot
      // benefit from immediately asking the same source for another frame.
      if (
        found.images.length ||
        found === TOO_LATE ||
        found.problem?.fix ||
        shots.get(asked.utteranceId) !== first ||
        refused(by)
      )
        return found;
      const since = Math.max(began, first.since);
      return wait(start(meeting, asked, { by, since }));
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

/** Who waits: nobody yet, the person who pressed, a card, or a card the person wants another one for. */
type For = "itself" | "press" | "card" | "chosen";

/**
 * Pictures of the connected meeting, and only of it. One is taken the moment
 * they stop speaking, before deciding whether it was a question, so the
 * answer sees what they were pointing at. It stays in memory until used.
 */
export function questionPictures(services: LiveServices, awake: () => boolean) {
  const enabled = () => services.settings().questions.screenQuestions;
  const refused: Refused = (by) => {
    if (!enabled()) return OFF;
    const asked = by === "press" || by === "chosen";
    return asked || awake() ? undefined : PAUSED;
  };
  const shots = questionShots(services, refused);
  // Goes up when the meeting closed or pictures were switched off.
  let cleared = 0;
  async function find(
    meeting: Meeting,
    asked: Asked,
    { signal, by }: { signal: AbortSignal; by: For },
  ): Promise<Pictures> {
    const began = services.clock();
    // What they are about to show takes its time, but not after a press.
    const within = by === "press" ? WAIT_MS : undefined;
    const read = () => shots.read(meeting, asked, { began, by });
    const problem = refused(by);
    if (problem) return { images: [], problem };
    const unfolding = asked.scope === "unfolding";
    if (unfolding || asked.scope === "sequence") {
      const views = await meeting
        .collect({ signal, unfolding, within })
        .catch(() => undefined);
      signal.throwIfAborted();
      if (views?.length) return { images: views };
    }
    if (announcesShare(asked.text) && !meeting.sharing()) {
      await shareStarts(meeting, signal, within ?? SHARE_STARTS_MS);
      signal.throwIfAborted();
      const since = within ? began : services.clock();
      shots.start(meeting, asked, { by, since });
    }
    return read();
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
      const by = "itself";
      if (!refused(by) && meeting?.selected())
        shots.start(meeting, speech, { by, at: Date.parse(speech.heardAt) });
    },
    take: async (
      asked: Asked,
      signal: AbortSignal,
      by: For,
    ): Promise<Pictures> => {
      const { meeting } = services;
      const none = { images: [], problem: NOT_CONNECTED };
      if (!meeting?.selected()) return none;
      const before = cleared;
      const found = await find(meeting, asked, { signal, by });
      // One from before that isn't used, even when both are back by now.
      if (cleared === before) return found;
      return enabled() ? none : { images: [], problem: OFF };
    },
    wholeTab: () => {
      const { meeting } = services;
      return meeting?.selected()
        ? single(meeting, services.clock(), true)
        : Promise.resolve({ images: [], problem: NOT_CONNECTED });
    },
    clear() {
      cleared++;
      shots.clear();
    },
  };
}
export type QuestionPictures = ReturnType<typeof questionPictures>;
