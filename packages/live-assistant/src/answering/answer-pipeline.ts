import { answered, settled, answerTask, streamText } from "./stream-text";
import type { LiveAnswerModel } from "@nestor/ai-providers";
import type { LiveModelTask, LiveSession, LiveTurn } from "@nestor/contracts";
import { isoAt, type LiveServices } from "../live-services";
import type { SessionController } from "../session/session-controller";
import { failedRequests } from "./answer-actions";
import { createCallHistory } from "./call-history";
import {
  requestAnswer,
  type AnswerAsk,
  type CallHistory,
  type TurnRun,
} from "./turn-prompt";

export type { AnswerAsk } from "./turn-prompt";

export interface AnswerPipeline {
  readonly retry: ReturnType<typeof failedRequests>;
  readonly streaming: () => boolean;
  readonly textProblem: () => string | undefined;
  /** Starts a turn, cancelling the one still streaming; resolves when it finishes. */
  readonly ask: (ask: AnswerAsk, accepted?: () => void) => Promise<LiveTurn>;
  readonly cancel: () => void;
  /** What live answers send; also asked for a summary by hand. */
  readonly history: CallHistory;
}

interface PipelineDeps {
  readonly session: SessionController;
  readonly model: (task: LiveModelTask) => LiveAnswerModel | null;
  readonly unavailable: (task: LiveModelTask) => string;
}

function newTurn(
  services: LiveServices,
  session: LiveSession,
  input: { ask: AnswerAsk; seq: number; model: LiveAnswerModel },
): LiveTurn {
  const kind =
    input.ask.windowImage || input.ask.trigger === "screenshot"
      ? "screenshot"
      : "image";
  return {
    id: services.newId(),
    sessionId: session.id,
    seq: input.seq,
    trigger: input.ask.trigger,
    question: input.ask.question,
    ...(input.ask.utteranceId ? { utteranceId: input.ask.utteranceId } : {}),
    heard: input.ask.heard ?? null,
    sentAs: input.ask.sentAs ?? null,
    answer: "",
    status: "streaming",
    error: null,
    attachments: input.ask.images.map((image) => ({
      kind,
      name: image.name,
      mimeType: image.mimeType,
      byteSize: image.bytes.byteLength,
    })),
    model: input.model.model,
    reasoningEffort: input.model.reasoningEffort,
    createdAt: isoAt(services.clock()),
    firstTokenMs: null,
    totalMs: null,
  };
}

export function createAnswerPipeline(
  services: LiveServices,
  deps: PipelineDeps,
): AnswerPipeline {
  const retry = failedRequests();
  const history = createCallHistory();
  let active: (() => void) | null = null;

  async function stream(run: TurnRun): Promise<LiveTurn> {
    const { turn } = run;
    const controller = new AbortController();
    active?.();
    const version = retry.generation();
    const started = services.clock();
    let current = turn;
    const onText = streamText(services, controller.signal, {
      started,
      read: () => current,
      write: (next) => {
        current = next;
      },
    });
    const persist = () => {
      current = { ...current, totalMs: services.clock() - started };
      services.store.finishTurn(current);
      services.emit({ type: "turn", turn: current });
    };
    const cancel = () => {
      controller.abort();
      current = settled(current, null, true);
      persist();
      active = null;
    };
    active = cancel;
    try {
      const answer = await requestAnswer(services, run, {
        session: deps.session,
        history,
        signal: controller.signal,
        onText,
      });
      if (!controller.signal.aborted) current = answered(current, answer);
    } catch (error) {
      current = settled(current, error, controller.signal.aborted);
    } finally {
      if (active === cancel) active = null;
    }
    if (!controller.signal.aborted) {
      retry.remember(current, run.ask, version);
      persist();
    }
    return current;
  }

  return {
    retry,
    textProblem: () => textProblem(deps),
    ask(ask, accepted) {
      const session = deps.session.current();
      if (!session) return Promise.reject(new Error("Start a call first."));
      const task = answerTask(ask, session);
      const model = deps.model(task);
      if (!model) return Promise.reject(new Error(deps.unavailable(task)));
      retry.clear();
      const seq = deps.session.nextTurnSeq();
      const turn = newTurn(services, session, { ask, seq, model });
      services.store.insertTurn(turn);
      accepted?.();
      services.emit({ type: "turn", turn });
      return stream({ turn, ask, model, session });
    },
    streaming: () => !!active,
    history,
    cancel: () => {
      retry.reset();
      active?.();
    },
  };
}

function textProblem(deps: PipelineDeps) {
  const session = deps.session.current();
  if (!session) return "Start a call first.";
  const task = answerTask({ images: [] }, session);
  return deps.model(task) ? undefined : deps.unavailable(task);
}
