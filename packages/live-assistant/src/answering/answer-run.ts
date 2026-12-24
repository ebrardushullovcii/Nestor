import type { LiveTurn } from "@nestor/contracts";
import { isoAt, type LiveServices } from "../live-services";
import type { SessionController } from "../session/session-controller";
import { readVerdict, type Verdict } from "./answer-verdict";
import { isOffline, offline as unreached } from "../plain-failure";
import { quietModel } from "./quiet-model";
import { answered, settled, streamText } from "./stream-text";
import { requestAnswer, type CallHistory, type TurnRun } from "./turn-prompt";

interface RunDeps {
  /** It may be sent once more, with the pictures it has. */
  readonly again: () => boolean;
  readonly session: SessionController;
  readonly history: CallHistory;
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
      const known = readVerdict(current.answer);
      if (known) decide(known);
    },
  });
  function finish(turn: LiveTurn) {
    if (over) return;
    over = true;
    quiet.over();
    update({ ...turn, quiet: false, totalMs: services.clock() - started });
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
      offline = isOffline(error);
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

const verdictOf = ({ answer, status }: LiveTurn): Verdict =>
  status === "failed"
    ? "failed"
    : status === "skipped"
      ? "ignore"
      : (readVerdict(answer) ?? "answer");
