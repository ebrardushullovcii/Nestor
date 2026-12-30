import type { LiveAnswerModel } from "@nestor/ai-providers";
import type {
  LiveAnswerAction,
  LiveImageInput,
  LiveTurn,
} from "@nestor/contracts";
import { hasQuestion } from "../language/compare-words";
import { turnImages, type TurnImages } from "../pictures/sent-pictures";
import type { LiveServices } from "../ports";
import type { AnswerAsk, EarlierPictures } from "../prompt/answer-request";
import { isLate, isoAt, OLD_MS } from "../timing";
import type { AnswerRun } from "./answer-run";

export interface ScreenDeps extends OnlineDeps {
  /** One on screen has its first word, or is over. */
  readonly changed: () => void;
}

interface Asked {
  /** It can appear a while later. */
  readonly askedAt: string;
  readonly ask: AnswerAsk;
  /** Of the pictures that may still be sent. */
  readonly version: number;
  readonly model: LiveAnswerModel;
}

/** What is stored, told and kept of the answers on screen, for as long as they can go out again. */
export function answersOnScreen(services: LiveServices, deps: ScreenDeps) {
  const images = turnImages();
  const retry = failedRequests(images);
  const written = answersBeingWritten();
  const online = onceOnline(services, deps);
  services.pictures?.whenAllRemoved(() => {
    retry.clear();
    images.clear();
  });

  /**
   * They stay with their question, as in a coding agent. One without a word of
   * an answer may never have gone out: its pictures count only while it could
   * be asked again.
   */
  const earlier: EarlierPictures = {
    read: ({ id, answer }, { model, textOnly }) =>
      textOnly || images.isRefused(model, id)
        ? []
        : answer
          ? images.read(id)
          : retry.repeatable(id),
    refused: ({ model }, turnIds) => images.refuse(model, turnIds),
  };

  function save(turn: LiveTurn) {
    services.store.finishTurn(turn);
    services.emit({ type: "turn", turn });
  }
  return {
    retry,
    written,
    save,
    images: images.read,
    earlier,
    stayOffline: online.forget,
    /** What happens as one answer appears, and when it is over. */
    hooks: ({ askedAt, ask, version, model }: Asked, run: () => AnswerRun) => ({
      shown(turn: LiveTurn) {
        online.began(turn, askedAt);
        services.store.insertTurn(turn);
        images.keep(turn.id, ask.images, version);
        written.add({ run: run(), turn, ask, version });
        services.emit({ type: "turn", turn });
      },
      finished(done: LiveTurn, offline: boolean) {
        written.over(done, run());
        if (done.status === "failed") retry.remember(done, ask);
        if (offline) online.failed(done, model.reachable);
        if (done.status === "done") online.answered(done);
        save(done);
        deps.changed();
        // Last, so nothing about the answer waits for the disk. Without internet
        // it never went out, and what needed no answer is shown nowhere.
        if (!offline && done.status !== "skipped")
          services.pictures?.save(done, ask.images);
      },
    }),
    /** It can be asked again with its pictures. */
    stop: (turnId: string | undefined) => {
      online.forget();
      const one = written.get(turnId);
      if (!one) return undefined;
      one.run.stop();
      const turn = one.run.read();
      retry.remember(turn, one.ask);
      return turn;
    },
    clear: () => {
      online.forget();
      retry.reset();
      images.clear();
      written.stop();
    },
  };
}

// No screenshot is taken on retry: it goes out with the pictures it had.
export function failedRequests(images: Pick<TurnImages, "read" | "version">) {
  // Keep only action IDs for revisions. Re-read the selected turn under the
  // current speech scope on retry, never a cached copy of its answer.
  const revisions = new Map<string, LiveAnswerAction>();
  const manualVoice = new Set<string>();
  let generation = 0;
  /** Also for answers still being written. */
  const clear = () => void generation++;
  /** Not with a picture from before they were cleared. */
  const kept = ({ images }: Pick<AnswerAsk, "images">, version: number) =>
    !images.length || generation === version;
  /** The pictures it may go out with once more. */
  const repeatable = (turnId: string): readonly LiveImageInput[] =>
    images.version(turnId) === generation ? images.read(turnId) : [];
  return {
    clear,
    kept,
    repeatable,
    reset() {
      clear();
      revisions.clear();
      manualVoice.clear();
    },
    revision: (id: string) => revisions.get(id),
    generation: () => generation,
    allowed(ask: AnswerAsk, version: number) {
      if (!kept(ask, version)) throw gone();
      return ask;
    },
    remember(turn: LiveTurn, { revision, voiceId }: AnswerAsk) {
      if (voiceId) manualVoice.add(turn.id);
      if (revision) revisions.set(turn.id, revision);
    },
    read(turn: LiveTurn) {
      if (manualVoice.has(turn.id))
        throw new Error("The audio was discarded. Attach it again to retry.");
      const pictures = repeatable(turn.id);
      if (turn.attachments.length && !pictures.length) throw gone();
      return pictures;
    },
  };
}

const gone = () =>
  new Error(
    "The picture for this answer is no longer kept. Take a new screenshot to ask again.",
  );

interface Writing {
  readonly run: AnswerRun;
  readonly turn: LiveTurn;
  readonly ask: AnswerAsk;
  /** Of the pictures that may still be sent when it was asked. */
  readonly version: number;
}

/** Failed answers whose question can still get the end of its sentence. */
const FAILED = 4;

/** What it was asked with, as a new question about the same. */
const same = ({ ask, turn }: Writing): AnswerAsk => ({
  ...ask,
  about: ask.about ?? turn.seq,
});

/** The answers on screen that are still being written. */
function answersBeingWritten() {
  const all = new Map<string, Writing>();
  // Reopening the popup needs the delivery label, never the audio itself.
  const labels = new Map<string, NonNullable<LiveTurn["voice"]>>();
  let failed: readonly AnswerRun[] = [];
  const stop = (which: (one: Writing) => boolean) =>
    [...all.values()].filter(which).forEach(({ run }) => run.stop());
  return {
    add(one: Writing) {
      if (one.turn.voice) labels.set(one.turn.id, one.turn.voice);
      all.set(one.turn.id, one);
    },
    over(turn: LiveTurn, run: AnswerRun) {
      if (all.get(turn.id)?.run === run) all.delete(turn.id);
      if (turn.status === "failed") failed = [run, ...failed].slice(0, FAILED);
    },
    /** What changes on screen now that a sentence is over. */
    completed: () =>
      [...[...all.values()].map(({ run }) => run), ...failed].flatMap(
        (run) => run.completed() ?? [],
      ),
    /** With the words it has by now. The store gets them at the end. */
    read: (turn: LiveTurn) => {
      const voice = labels.get(turn.id);
      return (
        all.get(turn.id)?.run.read() ?? (voice ? { ...turn, voice } : turn)
      );
    },
    newest: () => [...all.values()].at(-1)?.run.read(),
    /** The place in the call of the first of them, or Infinity. */
    oldest: () => Math.min(...[...all.values()].map(({ turn }) => turn.seq)),
    /** To ask it once more, with the words it has by now. */
    askOf(turnId: string) {
      const one = all.get(turnId);
      if (!one) return null;
      const { question } = one.run.read();
      const ask = { ...same(one), question, id: undefined };
      return { ask, version: one.version };
    },
    /** To ask it with other words, while it has no word yet. */
    waiting: (turnId: string) => {
      const one = all.get(turnId);
      return one && !one.run.read().answer
        ? { ask: same(one), version: one.version }
        : null;
    },
    /** A new answer to the same thing takes its place. Others go on. */
    replace: ({ about, question }: Pick<AnswerAsk, "question" | "about">) =>
      stop(
        ({ turn, ask }) =>
          (about !== undefined &&
            (turn.seq === about || ask.about === about)) ||
          (!!ask.question && hasQuestion(question, ask.question)),
      ),
    asks: (questions: readonly string[]) =>
      [...all.values()].some(({ run }) =>
        questions.some((one) => hasQuestion(run.read().question, one)),
      ),
    get: (turnId: string | undefined) => all.get(turnId ?? ""),
    stop() {
      stop(() => true);
      labels.clear();
      failed = [];
    },
  };
}

const LOOK_MS = 1_000;

interface OnlineDeps {
  /** Asks the same once more, as Try again does. */
  readonly again: (turn: LiveTurn) => Promise<unknown>;
  /** They asked nothing newer, and the person didn't answer it aloud. */
  readonly current: (askedAt: string) => boolean;
}

interface Waiting {
  readonly turn: LiveTurn;
  readonly askedAt: string;
  readonly reachable: () => Promise<boolean>;
}

/**
 * A question that failed without internet goes out once more, by itself, when
 * the AI can be reached again. A newer answer, Stop, Pause or End ends that.
 */
function onceOnline(services: LiveServices, deps: OnlineDeps) {
  /** Of the questions with an answer on screen. That answer may still fail, which can take seconds. */
  let newest = { id: "", askedAt: "" };
  let waiting: Waiting | undefined;
  let look: ReturnType<typeof setTimeout> | undefined;
  /** Its one time is over. */
  let tried: string | undefined;
  function rest() {
    clearTimeout(look);
    waiting = undefined;
  }
  async function reach(one: Waiting) {
    const back = services.online() && (await one.reachable());
    if (waiting !== one) return;
    const { turn, askedAt } = one;
    const old = isLate(services, { heardAt: askedAt }, OLD_MS);
    if (old || !deps.current(askedAt)) return rest();
    if (!back) return watch(one);
    rest();
    tried = turn.question;
    try {
      await deps.again(turn);
    } catch {
      // Its picture is no longer kept, for one. The failed answer stays as it is.
    }
  }
  function watch(one: Waiting) {
    rest();
    waiting = one;
    look = setTimeout(() => void reach(one), LOOK_MS);
  }
  return {
    /** Nothing asked before that, also when its answer has yet to fail or to appear. */
    forget: () => {
      rest();
      newest = { id: "", askedAt: isoAt(services.clock()) };
    },
    /** An answer can appear after that to a newer question. */
    began({ id }: LiveTurn, askedAt: string) {
      if (newest.askedAt > askedAt) return;
      rest();
      newest = { id, askedAt };
    },
    failed(turn: LiveTurn, reachable?: () => Promise<boolean>) {
      if (!reachable || turn.id !== newest.id || turn.question === tried)
        return;
      watch({ turn, askedAt: newest.askedAt, reachable });
    },
    answered({ question }: LiveTurn) {
      if (question === tried) tried = undefined;
    },
  };
}
