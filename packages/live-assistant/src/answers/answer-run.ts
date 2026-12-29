import type { LiveTurn } from "@nestor/contracts";
import {
  isOffline,
  offline as unreached,
  plainFailure,
} from "../plain-failure";
import type { LiveServices } from "../ports";
import {
  type AnswerDeps,
  requestAnswer,
  type TurnRun,
} from "../prompt/answer-request";
import { readVerdict, type Verdict } from "../prompt/answer-verdict";
import { isoAt } from "../timing";

interface RunDeps extends AnswerDeps {
  /** It may be sent once more, with the pictures it has. */
  readonly again: () => boolean;
  readonly shown: (turn: LiveTurn) => void;
  /** One on screen has its first word. */
  readonly began: () => void;
  readonly finished: (turn: LiveTurn, offline: boolean) => void;
  /** The question with the rest of its sentence, as it would be asked now. */
  readonly inFull: (question: string) => string;
}

/** One answer being written. Nobody sees or stores it before `show`. */
export interface AnswerRun {
  readonly verdict: Promise<Verdict>;
  readonly done: Promise<LiveTurn>;
  /** As far as it is written. */
  readonly read: () => LiveTurn;
  readonly show: () => LiveTurn;
  /** Stops it. A shown answer keeps the words it has. */
  readonly stop: () => void;
  /** Its sentence is over. Returns the turn when that changes what is shown. */
  readonly completed: () => LiveTurn | null;
}

/** What has to be asked again shows what would be asked. An answer shows what it is to. */
function asShown(turn: LiveTurn, { ask }: TurnRun, { inFull }: RunDeps) {
  const again = turn.quiet || /failed|cancelled/.test(turn.status);
  return { ...turn, question: again ? inFull(ask.question) : ask.question };
}

/** Without internet it says so at once, not after every try of the AI library. */
async function reach({ online }: LiveServices, { model }: TurnRun) {
  if (online() || !model.reachable) return;
  if (!(await model.reachable())) throw unreached();
}

/** Known by its first words, or when it is over. */
function deciding() {
  let decide: (verdict: Verdict) => void = () => undefined;
  const verdict = new Promise<Verdict>((resolve) => (decide = resolve));
  return { verdict, decide };
}

export function answerRun(
  services: LiveServices,
  run: TurnRun,
  deps: RunDeps,
): AnswerRun {
  const controller = new AbortController();
  const { signal } = controller;
  const started = services.clock();
  let current = run.turn;
  let visible = false;
  let over = false;
  let offline = false;
  const { verdict, decide } = deciding();
  const update = (turn: LiveTurn) => (current = asShown(turn, run, deps));
  const quiet = quietModel(started - (run.since ?? started), () => {
    update({ ...current, quiet: true });
    if (visible) services.emit({ type: "turn", turn: current });
  });

  const onText = streamText(services, signal, {
    started,
    visible: () => visible,
    read: () => current,
    write(next) {
      const begins = visible && !current.answer;
      update({ ...next, quiet: false });
      if (begins) deps.began();
      quiet.listen(current.answer);
      decideIfKnown(current.answer, decide);
    },
  });
  function finish(turn: LiveTurn) {
    if (over) return;
    over = true;
    quiet.over();
    update({ ...turn, quiet: false, totalMs: services.clock() - started });
    delete run.delivery.clip;
    decide(verdictOf(current));
    if (visible) deps.finished(current, offline);
  }
  async function write() {
    quiet.listen("");
    try {
      await reach(services, run);
      const how = { ...deps, signal, onText };
      const answer = await requestAnswer(services, run, how);
      if (!signal.aborted) finish(answered(current, answer));
    } catch (error) {
      offline = !run.ask.voiceId && isOffline(error);
      finish(settled(current, error, signal.aborted));
    }
    return current;
  }
  return {
    verdict,
    done: write(),
    read: () => current,
    show() {
      if (visible) return current;
      visible = true;
      // Its place in the call is where it appears, not where it was started.
      current = {
        ...current,
        seq: deps.session.nextTurnSeq(),
        createdAt: isoAt(services.clock()),
      };
      deps.shown(over ? { ...current, status: "streaming" } : current);
      if (over) deps.finished(current, offline);
      return current;
    },
    stop() {
      if (over) return;
      controller.abort();
      finish(settled(current, null, true));
    },
    completed() {
      const before = current.question;
      return update(current).question !== before && visible ? current : null;
    },
  };
}

function decideIfKnown(answer: string, decide: (known: Verdict) => void) {
  const known = readVerdict(answer);
  if (known) decide(known);
}

const verdictOf = ({ answer, status }: LiveTurn): Verdict =>
  status === "failed"
    ? "failed"
    : status === "skipped"
      ? "ignore"
      : (readVerdict(answer) ?? "answer");

function streamText(
  services: LiveServices,
  signal: AbortSignal,
  state: {
    started: number;
    visible: () => boolean;
    read: () => LiveTurn;
    write: (turn: LiveTurn) => void;
  },
) {
  return (text: string, restart: boolean) => {
    if (signal.aborted) return;
    const current = state.read();
    if (restart) {
      const turn = { ...current, answer: "", quiet: false };
      state.write(turn);
      if (state.visible()) services.emit({ type: "turn", turn });
      return;
    }
    state.write({
      ...current,
      answer: current.answer + text,
      firstTokenMs: current.firstTokenMs ?? services.clock() - state.started,
    });
    if (state.visible())
      services.emit({ type: "turn-delta", turnId: current.id, text });
  };
}

/** A finished answer; the model's "no answer needed" reply becomes a short skipped turn. */
function answered(turn: LiveTurn, answer: string): LiveTurn {
  const text = answer.trim();
  const verdict = readVerdict(text);
  if (verdict === "ignore" || verdict === "wait" || verdict === "look") {
    const reason = text.slice(text.indexOf(":") + 1).trim();
    return { ...turn, answer: reason, status: "skipped" };
  }
  return { ...turn, answer, status: "done" };
}

/** A turn that ended without an answer: cancelled keeps its partial text, but never half a marker. */
function settled(turn: LiveTurn, error: unknown, cancelled: boolean): LiveTurn {
  if (cancelled) {
    const answer = readVerdict(turn.answer) === "answer" ? turn.answer : "";
    return { ...turn, answer, status: "cancelled" };
  }
  return { ...turn, status: "failed", error: plainFailure(error) };
}

/** Before its first word a model can think this long. Between words none does. */
const QUIET_MS = { begins: 10_000, goesOn: 5_000 };

/**
 * Tells when the model sent nothing for a while. Late words still count, so
 * nothing is stopped. `waited`: how long the person waits already.
 */
function quietModel(waited: number, tell: () => void) {
  let silence: ReturnType<typeof setTimeout> | undefined;
  const over = () => clearTimeout(silence);
  return {
    over,
    listen(answer: string) {
      over();
      const ms = answer
        ? QUIET_MS.goesOn
        : Math.max(0, QUIET_MS.begins - waited);
      silence = setTimeout(tell, ms);
    },
  };
}
