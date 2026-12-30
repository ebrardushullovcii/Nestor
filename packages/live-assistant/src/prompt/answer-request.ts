import type { Delivery, SpokenAsk } from "../transcription/question-voice";
import type { LiveAnswerModel } from "@nestor/ai-providers";
import {
  LIVE_ANSWER_WINDOW,
  type LiveAnswerAction,
  type LiveFile,
  type LiveImageInput,
  type LiveSession,
  type LiveSightProblem,
  type LiveTranscriptLine,
  type LiveTurn,
  type LiveTurnTrigger,
} from "@nestor/contracts";
import type { Pictures } from "../pictures/question-pictures";
import { sizeOf } from "../pictures/sent-pictures";
import type { LiveServices } from "../ports";
import type { SessionController } from "../session/session-controller";
import { buildAnswerPrompt, type MayDecline } from "./answer-prompt";
import type { createCallHistory, EarlierTurn } from "./call-history";
import { answerFitting, type Fit, mayBePictures } from "./retry-smaller";

export type CallHistory = ReturnType<typeof createCallHistory>;

export interface AnswerAsk extends SpokenAsk {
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
  /** When the model may say that it needs no answer. */
  readonly mayDecline?: MayDecline | undefined;
  /** They added to the question before it, which was answered already. */
  readonly update?: boolean | undefined;
  readonly utteranceId?: string | undefined;
  readonly trigger: LiveTurnTrigger;
  readonly question: string;
  readonly images: readonly LiveImageInput[];
  readonly files?: readonly LiveFile[] | undefined;
  readonly heard?: string | null;
}

/** Far above a long call; only bounds one read. */
const READ_LIMIT = { lines: 5_000, turns: 500 };

/** The pictures of earlier questions, as they were sent. */
export interface EarlierPictures {
  /** None when they are gone, or this model doesn't take them. */
  readonly read: (
    turn: LiveTurn,
    model: LiveAnswerModel,
  ) => readonly LiveImageInput[];
  /** It didn't take those of these questions, so it isn't offered them again. */
  readonly refused: (
    model: LiveAnswerModel,
    turnIds: readonly string[],
  ) => void;
}

export interface AnswerDeps {
  readonly session: SessionController;
  readonly history: CallHistory;
  /** With the words it has by now: they may ask about one still being written. */
  readonly written: (turn: LiveTurn) => LiveTurn;
  readonly earlier: EarlierPictures;
}

export interface TurnRun {
  readonly delivery: Delivery;
  readonly turn: LiveTurn;
  readonly ask: AnswerAsk;
  readonly model: LiveAnswerModel;
  readonly session: LiveSession;
  /** When the person began to wait for it, if that was before it was asked. */
  readonly since?: number | undefined;
}

/** Do not leak the caption back into an audio-only question as recent history. */
function withoutCurrentSpeech(
  lines: readonly LiveTranscriptLine[],
  run: TurnRun,
) {
  const { clip, kind } = run.delivery;
  if (!clip || kind !== "audio") return lines;
  return lines.filter(
    (line) =>
      line.speaker !== "them" ||
      !clip.spans.some(
        (span) =>
          line.startedAt < span.heardAt && line.endedAt > span.startedAt,
      ),
  );
}

function questionContent(run: TurnRun) {
  const { clip, kind, label } = run.delivery;
  const audioOnly = !!clip && kind === "audio";
  return {
    audio: clip?.bytes,
    source: clip?.source,
    audioOnly,
    voiceText:
      run.ask.voiceId && run.ask.question !== label
        ? run.ask.question
        : undefined,
    clipText: label,
    question: audioOnly ? "" : run.ask.question,
  };
}
/**
 * The request for one answer: the whole call that fits the model's window
 * (as much as `fit` says after a refusal), the job context and the new ask.
 */
function promptFor(
  services: LiveServices,
  run: TurnRun,
  deps: AnswerDeps & { fit: Fit },
) {
  const { compaction } = deps.session.context;
  const scope = compaction?.scope ?? { remoteOnly: false, fromTurn: 0 };
  const read = services.store.readTail(run.turn.sessionId, {
    ...scope,
    ...READ_LIMIT,
    answered: true,
  });
  const turns = answersBefore(
    run,
    read.turns.map(deps.written).map((turn) => ({
      turn,
      images: deps.fit.pictures ? deps.earlier.read(turn, run.model) : [],
    })),
  );
  const limits = LIVE_ANSWER_WINDOW.forModel(
    (run.model.contextWindowTokens ?? 128_000) * deps.fit.share,
  );
  const sent = deps.history.window(
    run.turn.sessionId,
    {
      lines: withoutCurrentSpeech(read.lines, run),
      turns: newestPictures(turns, run.ask.images),
    },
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
  const pictured = sent.history.filter(({ images }) => images.length);
  const instructions = services.settings().answer.instructions;
  const jobContext = deps.session.context.forRequest(sent.summary, {
    model: run.model.model,
    lines: sent.history.reduce((n, e) => n + e.lines.length, sent.rest.length),
    turns: sent.history.length,
    chars: sent.chars,
    limit: limits.chars,
    earlierLines: sent.floor.line > 0,
    earlierTurns: sent.floor.turn > scope.fromTurn,
    images: pictured.reduce(
      (sum, { images }) => sum + images.length,
      run.ask.images.length,
    ),
    instructions: !!instructions.trim(),
  });
  const prompt = buildAnswerPrompt({
    ...questionContent(run),
    session: run.session,
    jobContext,
    revision: run.ask.reference,
    singlePart: run.ask.revision?.action === "part",
    tools: services.settings().interviewTools,
    instructions,
    history: sent.history,
    lines: sent.rest,
    trigger: run.ask.trigger,
    heard: run.turn.heard,
    sentAs: run.turn.sentAs,
    alternateTerm: deps.session.context.vocabulary.alternative(run.turn),
    missingImage: !!run.ask.missingPicture,
    update: run.ask.update,
    mayLook: run.ask.mayLook,
    mayDecline: run.ask.mayDecline,
    images: run.ask.images,
    files: run.ask.files,
  });
  return { prompt, pictured: pictured.map(({ turn }) => turn.id) };
}

/**
 * One that was stopped counts too, unless its question was asked again since.
 * A file counts whatever became of its answer, unless it was attached again,
 * and so does a picture, unless its question was asked again.
 */
function answersBefore(run: TurnRun, turns: readonly EarlierTurn[]) {
  const { ask } = run;
  const past = turns.filter(({ turn }) => turn.id !== run.turn.id);
  const others = past.map(({ turn }) => turn);
  const bringsFile = ({ files = [], seq }: LiveTurn) => {
    const since = others.filter((next) => next.seq > seq);
    const again = [ask, ...since].flatMap((next) => next.files ?? []);
    return files.some(({ text }) => !again.some((file) => file.text === text));
  };
  const answered = ({ answer, status }: LiveTurn) =>
    answer && status !== "failed";
  const kept = past.filter(
    ({ turn, images }) => answered(turn) || bringsFile(turn) || images.length,
  );
  const before = kept.map(({ turn }) => turn);
  const again = ({ question, seq }: LiveTurn) =>
    // A picture without words is asked again only by another one.
    [ask, ...before.filter((next) => next.seq > seq)].some((next) =>
      question ? next.question.includes(question) : !next.question,
    );
  return kept.filter(
    ({ turn }) => turn.status === "done" || bringsFile(turn) || !again(turn),
  );
}

type AnswerRequest = Parameters<LiveAnswerModel["answer"]>[0];

/** One answer from the whole call, sent again with less of it if the provider refuses it. */
export async function requestAnswer(
  services: LiveServices,
  run: TurnRun,
  io: AnswerDeps & {
    signal: AbortSignal;
    onText: AnswerRequest["onText"];
    again: () => boolean;
  },
) {
  let pictured: readonly string[] = [];
  async function send(fit: Fit) {
    io.signal.throwIfAborted();
    if (!run.delivery.valid())
      throw new Error("Audio sharing changed. Ask again.");
    const before = pictured;
    const request = promptFor(services, run, { ...io, fit });
    pictured = request.pictured;
    const answer = await run.model.answer({
      conversationKey: `live-assistant:${run.turn.sessionId}`,
      ...request.prompt,
      signal: io.signal,
      onText: io.onText,
      again: io.again,
    });
    // In a smaller window than that, they were not the reason.
    if (before.length && fit.share === 1) io.earlier.refused(run.model, before);
    return answer;
  }
  try {
    const has = () => pictured.length > 0;
    return await answerFitting(send, { ...io, pictured: has });
  } catch (error) {
    // Its own were refused: later questions would lose the good ones over them.
    if (run.ask.images.length && mayBePictures(error))
      io.earlier.refused(run.model, [run.turn.id]);
    throw error;
  }
}

/** Of one request. Base64 makes them a third larger, and some take 32 MB in all. */
const SENT = 20 * 1024 * 1024;

/** The earlier questions with the newest pictures that go along beside its `own`. */
function newestPictures(
  earlier: readonly EarlierTurn[],
  own: readonly LiveImageInput[],
): readonly EarlierTurn[] {
  let left = SENT - sizeOf(own);
  return earlier
    .toReversed()
    .map((one) => {
      left -= sizeOf(one.images);
      return left < 0 ? { ...one, images: [] } : one;
    })
    .toReversed();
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
