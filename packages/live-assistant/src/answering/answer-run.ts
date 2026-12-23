import type { LiveTurn } from "@nestor/contracts";
import { isoAt, type LiveServices } from "../live-services";
import type { SessionController } from "../session/session-controller";
import { readVerdict, type Verdict } from "./answer-verdict";
import { quietModel } from "./quiet-model";
import { answered, settled, streamText } from "./stream-text";
import { requestAnswer, type CallHistory, type TurnRun } from "./turn-prompt";

interface RunDeps {
  readonly session: SessionController;
  readonly history: CallHistory;
  readonly shown: (turn: LiveTurn) => void;
  readonly finished: (turn: LiveTurn) => void;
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
  let decide: (verdict: Verdict) => void;
  const verdict = new Promise<Verdict>((resolve) => (decide = resolve));
  const quiet = quietModel(() => {
    current = { ...current, quiet: true };
    if (visible) services.emit({ type: "turn", turn: current });
  });

  const onText = streamText(services, signal, {
    started,
    visible: () => visible,
    read: () => current,
    write(next) {
      current = { ...next, quiet: false };
      quiet.listen(current.answer);
      const known = readVerdict(current.answer);
      if (known) decide(known);
    },
  });
  function finish(turn: LiveTurn) {
    if (over) return;
    over = true;
    quiet.over();
    current = { ...turn, quiet: false, totalMs: services.clock() - started };
    decide(current.status === "failed" ? "failed" : verdictOf(current));
    if (visible) deps.finished(current);
  }
  async function write() {
    quiet.listen("");
    try {
      const { session, history } = deps;
      const answer = await requestAnswer(services, run, {
        session,
        history,
        signal,
        onText,
      });
      if (!signal.aborted) finish(answered(current, answer));
    } catch (error) {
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
      if (over) deps.finished(current);
      return current;
    },
    stop() {
      if (over) return;
      controller.abort();
      finish(settled(current, null, true));
    },
  };
}

const verdictOf = ({ answer, status }: LiveTurn): Verdict =>
  status === "skipped" ? "ignore" : (readVerdict(answer) ?? "answer");
