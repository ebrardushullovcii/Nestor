import type { LiveAnswerModel } from "@nestor/ai-providers";
import {
  LIVE_ANSWER_WINDOW,
  type LiveAnswerAction,
  type LiveFile,
  type LiveImageInput,
  type LiveSession,
  type LiveSightProblem,
  type LiveTurn,
  type LiveTurnTrigger,
} from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { SessionController } from "../session/session-controller";
import { buildAnswerPrompt } from "./answer-prompt";
import { answerFitting } from "./fit-retry";
import type { createCallHistory } from "./call-history";

export type CallHistory = ReturnType<typeof createCallHistory>;

export interface AnswerAsk {
  /** They see it already, and its answer keeps that id. */
  readonly id?: string | undefined;
  /** About the answer with this place in the call. Newer ones are left alone. */
  readonly about?: number | undefined;
  readonly revision?: LiveAnswerAction;
  readonly reference?: string;
  readonly windowImage?: boolean | undefined;
  /** They asked about the screen and no picture could be taken: why not. */
  readonly missingPicture?: LiveSightProblem;
  /** The model may ask for a picture of their screen instead of guessing. */
  readonly mayLook?: boolean;
  /** Not plainly a question, so the model may still say it needs no answer. */
  readonly mayDecline?: boolean;
  /** They added to the question before it, which was answered already. */
  readonly update?: boolean | undefined;
  readonly utteranceId?: string | undefined;
  readonly trigger: LiveTurnTrigger;
  readonly question: string;
  readonly images: readonly LiveImageInput[];
  readonly files?: readonly LiveFile[] | undefined;
  readonly heard?: string | null;
  readonly sentAs?: LiveTurn["sentAs"];
}

/** Far above a long call; only bounds one read. */
const READ_LIMIT = { lines: 5_000, turns: 500 };

export interface AnswerDeps {
  readonly session: SessionController;
  readonly history: CallHistory;
  /** With the words it has by now: they may ask about one still being written. */
  readonly written: (turn: LiveTurn) => LiveTurn;
}

export interface TurnRun {
  readonly turn: LiveTurn;
  readonly ask: AnswerAsk;
  readonly model: LiveAnswerModel;
  readonly session: LiveSession;
  /** When the person began to wait for it, if that was before it was asked. */
  readonly since?: number | undefined;
}

/**
 * The request for one answer: the whole call that fits the model's window
 * (`share` of it when the provider has said the prompt is too long), the
 * job context and the new ask.
 */
function promptFor(
  services: LiveServices,
  run: TurnRun,
  deps: Pick<AnswerDeps, "session" | "history" | "written"> & {
    share: number;
  },
) {
  const { compaction } = deps.session.context;
  const scope = compaction?.scope ?? { remoteOnly: false, fromTurn: 0 };
  const read = services.store.readTail(run.turn.sessionId, {
    ...scope,
    ...READ_LIMIT,
    answered: true,
  });
  const turns = answersBefore(run, read.turns.map(deps.written));
  const limits = LIVE_ANSWER_WINDOW.forModel(
    (run.model.contextWindowTokens ?? 128_000) * deps.share,
  );
  const sent = deps.history.window(
    run.turn.sessionId,
    { lines: read.lines, turns },
    {
      fromTurn: scope.fromTurn,
      covered: compaction?.covered,
      summary: compaction?.summary ?? "",
      summarizing: !!compaction?.busy,
      limits,
    },
  );
  deps.history.mark(run.turn.id, read.lines);
  if (sent.summarizeTo) compaction?.ahead(sent.summarizeTo);
  const instructions = services.settings().answer.instructions;
  const jobContext = deps.session.context.forRequest(sent.summary, {
    model: run.model.model,
    lines: sent.history.reduce((n, e) => n + e.lines.length, sent.rest.length),
    turns: sent.history.length,
    chars: sent.chars,
    limit: limits.chars,
    earlierLines: sent.floor.line > 0,
    earlierTurns: sent.floor.turn > scope.fromTurn,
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
    history: sent.history,
    lines: sent.rest,
    trigger: run.ask.trigger,
    question: run.ask.question,
    missingImage: !!run.ask.missingPicture,
    update: run.ask.update,
    mayLook: run.ask.mayLook,
    mayDecline: run.ask.mayDecline,
    images: run.ask.images,
    files: run.ask.files,
  });
}

/**
 * One that was stopped counts too, unless its question was asked again since.
 * A file counts whatever became of its answer, unless it was attached again.
 */
function answersBefore({ turn, ask }: TurnRun, turns: readonly LiveTurn[]) {
  const others = turns.filter(({ id }) => id !== turn.id);
  const bringsFile = ({ files = [], seq }: LiveTurn) => {
    const since = others.filter((next) => next.seq > seq);
    const again = [ask, ...since].flatMap((next) => next.files ?? []);
    return files.some(({ text }) => !again.some((file) => file.text === text));
  };
  const before = others.filter((one) => one.answer || bringsFile(one));
  const again = ({ question, seq }: LiveTurn) =>
    // A picture without words is asked again only by another one.
    [ask, ...before.filter((next) => next.seq > seq)].some((next) =>
      question ? next.question.includes(question) : !next.question,
    );
  return before.filter(
    (one) => one.status === "done" || bringsFile(one) || !again(one),
  );
}

type AnswerRequest = Parameters<LiveAnswerModel["answer"]>[0];

/** One answer from the whole call, sent again in a smaller window if the provider says it is too long. */
export function requestAnswer(
  services: LiveServices,
  run: TurnRun,
  io: AnswerDeps & {
    signal: AbortSignal;
    onText: AnswerRequest["onText"];
    again: () => boolean;
  },
) {
  return answerFitting(
    (share) =>
      run.model.answer({
        conversationKey: `live-assistant:${run.turn.sessionId}`,
        ...promptFor(services, run, { ...io, share }),
        signal: io.signal,
        onText: io.onText,
        again: io.again,
      }),
    io,
  );
}
