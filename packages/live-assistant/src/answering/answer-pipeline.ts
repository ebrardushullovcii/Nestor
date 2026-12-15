import type { LiveAnswerModel } from "@nestor/ai-providers";
import {
  LIVE_NO_ANSWER_MARKER,
  LIVE_TECHNICAL_INTERVIEWS,
  type LiveModelTask,
  type LiveImageInput,
  type LiveSession,
  type LiveTurn,
  type LiveTurnTrigger,
} from "@nestor/contracts";
import { isoAt, type LiveServices } from "../live-services";
import type { SessionController } from "../session/session-controller";
import { buildAnswerPrompt } from "./answer-prompt";

/** How much of the call each answer sees. */
const PROMPT_WINDOW = { lines: 60, turns: 3 } as const;

interface AnswerAsk {
  readonly trigger: LiveTurnTrigger;
  readonly question: string;
  readonly images: readonly LiveImageInput[];
  readonly heard?: string | null;
  readonly sentAs?: LiveTurn["sentAs"];
}

export interface AnswerPipeline {
  /** Starts a turn, cancelling the one still streaming; resolves when it finishes. */
  readonly ask: (ask: AnswerAsk) => Promise<LiveTurn>;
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
  const kind = input.ask.trigger === "screenshot" ? "screenshot" : "image";
  return {
    id: services.newId(),
    sessionId: session.id,
    seq: input.seq,
    trigger: input.ask.trigger,
    question: input.ask.question,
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

function promptFor(services: LiveServices, run: TurnRun, jobContext: string) {
  const tail = services.store.readTail(run.turn.sessionId, PROMPT_WINDOW);
  return buildAnswerPrompt({
    session: run.session,
    jobContext,
    instructions: services.settings().answer.instructions,
    lines: tail.lines,
    earlierTurns: tail.turns.filter((t) => t.id !== run.turn.id),
    trigger: run.ask.trigger,
    question: run.ask.question,
    images: run.ask.images,
  });
}

/** A finished answer; the model's "no answer needed" reply becomes a short skipped turn. */
function answered(turn: LiveTurn, answer: string): LiveTurn {
  const text = answer.trim();
  if (!text.startsWith(LIVE_NO_ANSWER_MARKER))
    return { ...turn, answer, status: "done" };
  const reason = text.slice(LIVE_NO_ANSWER_MARKER.length).trim();
  return { ...turn, answer: reason, status: "skipped" };
}

/** A turn that ended without an answer: cancelled keeps its partial text. */
function settled(turn: LiveTurn, error: unknown, cancelled: boolean): LiveTurn {
  if (cancelled) return { ...turn, status: "cancelled" };
  const message = error instanceof Error ? error.message : String(error);
  return { ...turn, status: "failed", error: message };
}

export function createAnswerPipeline(
  services: LiveServices,
  deps: PipelineDeps,
): AnswerPipeline {
  let active: (() => void) | null = null;

  async function stream(run: TurnRun): Promise<LiveTurn> {
    const { turn, model } = run;
    const controller = new AbortController();
    active?.();
    const started = services.clock();
    const prompt = promptFor(services, run, deps.session.jobContext());
    let current = turn;
    const onText = (text: string, restart: boolean) => {
      if (controller.signal.aborted) return;
      if (restart) {
        current = { ...current, answer: "" };
        services.emit({ type: "turn", turn: current });
        return;
      }
      current = {
        ...current,
        answer: current.answer + text,
        firstTokenMs: current.firstTokenMs ?? services.clock() - started,
      };
      services.emit({ type: "turn-delta", turnId: turn.id, text });
    };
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
    if (!controller.signal.aborted) persist();
    return current;
  }

  return {
    ask(ask) {
      const session = deps.session.current();
      if (!session) return Promise.reject(new Error("Start a call first."));
      const task = ask.images.length
        ? "vision"
        : LIVE_TECHNICAL_INTERVIEWS.includes(session.interview ?? "general")
          ? "technical"
          : "chat";
      const model = deps.model(task);
      if (!model) return Promise.reject(new Error(deps.unavailable(task)));
      const turn = newTurn(services, session, {
        ask,
        seq: deps.session.nextTurnSeq(),
        model,
      });
      services.store.insertTurn(turn);
      services.emit({ type: "turn", turn });
      return stream({ turn, ask, model, session });
    },
    cancel: () => active?.(),
  };
}
