import { answered, settled, answerTask, streamText } from "./stream-text";
import type { LiveAnswerModel } from "@nestor/ai-providers";
import {
  LIVE_ANSWER_WINDOW,
  type LiveModelTask,
  type LiveAnswerAction,
  type LiveImageInput,
  type LiveSession,
  type LiveTurn,
  type LiveTurnTrigger,
} from "@nestor/contracts";
import { isoAt, type LiveServices } from "../live-services";
import type { SessionController } from "../session/session-controller";
import { failedRequests } from "./answer-actions";
import { buildAnswerPrompt } from "./answer-prompt";

export interface AnswerAsk {
  readonly revision?: LiveAnswerAction;
  readonly reference?: string;
  readonly windowImage?: boolean;
  readonly utteranceId?: string | undefined;
  readonly trigger: LiveTurnTrigger;
  readonly question: string;
  readonly images: readonly LiveImageInput[];
  readonly heard?: string | null;
  readonly sentAs?: LiveTurn["sentAs"];
}

export interface AnswerPipeline {
  readonly retry: ReturnType<typeof failedRequests>;
  readonly streaming: () => boolean;
  readonly textProblem: () => string | undefined;
  /** Starts a turn, cancelling the one still streaming; resolves when it finishes. */
  readonly ask: (ask: AnswerAsk, accepted?: () => void) => Promise<LiveTurn>;
  readonly cancel: () => void;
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

interface TurnRun {
  readonly turn: LiveTurn;
  readonly ask: AnswerAsk;
  readonly model: LiveAnswerModel;
  readonly session: LiveSession;
}

function promptFor(
  services: LiveServices,
  run: TurnRun,
  session: SessionController,
) {
  // Limit after filtering so a long microphone reply cannot displace the question.
  const { lines, turns } = services.store.readTail(run.turn.sessionId, {
    ...session.context.compaction?.scope,
    lines: LIVE_ANSWER_WINDOW.lines + 1,
    turns: LIVE_ANSWER_WINDOW.turns + 1,
    completedOnly: true,
  });
  const recent = lines.slice(-LIVE_ANSWER_WINDOW.lines);
  const earlierTurns = turns.slice(-LIVE_ANSWER_WINDOW.turns);
  const instructions = services.settings().answer.instructions;
  const jobContext = session.context.forRequest({
    model: run.model.model,
    lines: recent.length,
    turns: earlierTurns.length,
    earlierLines: lines.length > recent.length,
    earlierTurns: turns.length > earlierTurns.length,
    images: run.ask.images.length,
    instructions: !!instructions.trim(),
  });
  return buildAnswerPrompt({
    session: run.session,
    jobContext,
    revision: run.ask.reference,
    singlePart: run.ask.revision?.action === "part",
    tools: services.settings().interviewTools,
    instructions,
    lines: recent,
    earlierTurns,
    trigger: run.ask.trigger,
    question: run.ask.question,
    images: run.ask.images,
  });
}

export function createAnswerPipeline(
  services: LiveServices,
  deps: PipelineDeps,
): AnswerPipeline {
  const retry = failedRequests();
  let active: (() => void) | null = null;

  async function stream(run: TurnRun): Promise<LiveTurn> {
    const { turn, model } = run;
    const controller = new AbortController();
    active?.();
    const version = retry.generation();
    const started = services.clock();
    const prompt = promptFor(services, run, deps.session);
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
      if (current.status === "done")
        deps.session.context.compaction?.answered(current.seq);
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
      const answer = await model.answer({
        conversationKey: `live-assistant:${turn.sessionId}`,
        ...prompt,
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
