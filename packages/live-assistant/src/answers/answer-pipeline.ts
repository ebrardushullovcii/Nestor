import type { Delivery, QuestionVoice } from "../transcription/question-voice";
import type { LiveAnswerModel } from "@nestor/ai-providers";
import {
  LIVE_TECHNICAL_INTERVIEWS,
  type LiveImageInput,
  type LiveModelTask,
  type LiveSession,
  type LiveTurn,
} from "@nestor/contracts";
import { hasQuestion } from "../language/compare-words";
import type { LiveServices } from "../ports";
import type { AnswerAsk, CallHistory } from "../prompt/answer-request";
import { createCallHistory } from "../prompt/call-history";
import type { SessionController } from "../session/session-controller";
import { isoAt } from "../timing";
import { answerRun, type AnswerRun } from "./answer-run";
import {
  answersOnScreen,
  type failedRequests,
  type ScreenDeps,
} from "./answers-on-screen";

export interface AnswerPipeline {
  readonly sendsAudio: () => boolean;
  readonly retry: ReturnType<typeof failedRequests>;
  /** What failed without internet waits for the person again. */
  readonly stayOffline: () => void;
  readonly images: (turnId: string) => readonly LiveImageInput[];
  readonly textProblem: () => string | undefined;
  /** The answer as it will begin, or null when it can't be asked. */
  readonly preview: (ask: AnswerAsk) => LiveTurn | null;
  /** Starts a turn; resolves when it finishes. */
  readonly ask: (ask: AnswerAsk, press?: Sent) => Promise<LiveTurn>;
  /** A stored turn with the words it has by now. */
  readonly read: (turn: LiveTurn) => LiveTurn;
  /** The newest answer that is still being written. */
  readonly writing: () => LiveTurn | undefined;
  /** Asks the same once more, in place of one still being written. */
  readonly again: (turnId: string) => Promise<LiveTurn> | null;
  /** They finished a sentence that was asked before its end. */
  readonly completed: () => void;
  /** Older answers to the same give way, because the person asks for this one. */
  readonly replace: (ask: Pick<AnswerAsk, "question" | "about">) => void;
  /** Asks at once but shows nothing until `show`. Throws when no model is set up. */
  readonly draft: (ask: AnswerAsk) => AnswerRun;
  /** To ask one on screen with other words, while it has no word yet and its picture may still be sent. */
  readonly waiting: (turnId: string) => AnswerAsk | null;
  /** Words of an answer to one of these questions came since they asked it, or one is being written. */
  readonly answered: (
    turn: LiveTurn,
    asked: readonly string[],
    since: string,
  ) => boolean;
  /** The person stopped this one, if it is being written. Returns it as it is now. */
  readonly stop: (turnId: string | undefined) => LiveTurn | undefined;
  /** The call ended. */
  readonly cancel: () => void;
  /** What live answers send; also asked for a summary by hand. */
  readonly history: CallHistory;
}

/** The press it goes out for. */
interface Sent {
  /** From then on the person waits. */
  readonly at: number;
  /** Its answer has its place on screen. */
  readonly accepted: () => void;
}

interface PipelineDeps extends ScreenDeps {
  readonly voice: QuestionVoice;
  readonly session: SessionController;
  readonly model: (
    task: LiveModelTask,
    audioFor?: LiveModelTask,
  ) => LiveAnswerModel | null;
  readonly unavailable: (task: LiveModelTask) => string;
  /** The question with the rest of its sentence, once that is over. */
  readonly inFull: (question: string) => string;
}

/** Answers back in which a question can still be the one they ask now. */
const LATELY = 20;

function newTurn(
  services: LiveServices,
  session: LiveSession,
  { ask, model }: { ask: AnswerAsk; model: LiveAnswerModel },
): LiveTurn {
  const kind =
    ask.windowImage || ask.trigger === "screenshot" ? "screenshot" : "image";
  return {
    id: ask.id ?? services.newId(),
    sessionId: session.id,
    seq: 0,
    trigger: ask.trigger,
    question: ask.question,
    ...(ask.utteranceId ? { utteranceId: ask.utteranceId } : {}),
    heard: ask.heard ?? null,
    sentAs: ask.sentAs ?? null,
    answer: "",
    status: "streaming",
    error: null,
    attachments: ask.images.map((image) => ({
      kind,
      name: image.name,
      mimeType: image.mimeType,
      byteSize: image.bytes.byteLength,
    })),
    ...(ask.files?.length ? { files: ask.files } : {}),
    ...(ask.missingPicture ? { missingPicture: ask.missingPicture } : {}),
    ...(ask.update ? { update: true } : {}),
    model: model.model,
    reasoningEffort: model.reasoningEffort,
    createdAt: isoAt(services.clock()),
    firstTokenMs: null,
    totalMs: null,
  };
}

/** A bare call clip is their question. Only personal requests should hold
 * the chat at that answer while newer automatic replies arrive. */
function withVoice(ask: AnswerAsk, { clip, label }: Delivery): AnswerAsk {
  if (!label || ask.question) return ask;
  if (clip?.source === "them" && !ask.images.length && !ask.files?.length)
    return { ...ask, trigger: "answer_now", question: label, heard: label };
  return { ...ask, question: label };
}

export function createAnswerPipeline(
  services: LiveServices,
  deps: PipelineDeps,
): AnswerPipeline {
  const { session } = deps;
  const shown = answersOnScreen(services, deps);
  const { retry, written } = shown;
  const history = createCallHistory(written.oldest);

  function draft(ask: AnswerAsk, since?: number): AnswerRun {
    const open = session.current();
    if (!open) throw new Error("Start a call first.");
    const task = answerTask(ask, open);
    const model = deps.model(task, answerTask({ images: [] }, open));
    if (!model) throw new Error(deps.unavailable(task));
    const delivery = deps.voice.delivery(ask, model);
    ask = withVoice(ask, delivery);
    const turn = {
      ...newTurn(services, open, { ask, model }),
      ...(delivery.kind ? { voice: delivery.kind } : {}),
    };
    // Switching pictures off later also counts for one asked before it.
    const version = retry.generation();
    const run = answerRun(
      services,
      { turn, ask, model, session: open, since, delivery },
      {
        session,
        history,
        written: written.read,
        earlier: shown.earlier,
        inFull: deps.inFull,
        began: deps.changed,
        again: () => delivery.valid() && retry.kept(ask, version),
        ...shown.hooks(
          { askedAt: turn.createdAt, ask, version, model },
          () => run,
        ),
      },
    );
    return run;
  }
  async function ask(next: AnswerAsk, press?: Sent) {
    const run = draft(next, press?.at);
    written.replace(next);
    const turn = run.show();
    if (press && turn.sentAs === "edited") {
      const term = session.context.vocabulary.learn(turn);
      if (term) services.store.rememberSpeechTerm(turn.id, term);
    }
    press?.accepted();
    return run.done;
  }

  return {
    retry,
    sendsAudio: deps.voice.sendsAudio,
    stayOffline: shown.stayOffline,
    images: shown.images,
    textProblem: () => textProblem(deps),
    draft,
    preview: (ask) => preview(services, deps, ask),
    read: written.read,
    writing: written.newest,
    waiting(turnId) {
      const one = written.waiting(turnId);
      return one && retry.kept(one.ask, one.version) ? one.ask : null;
    },
    again(turnId) {
      const same = written.askOf(turnId);
      return same && ask(retry.allowed(same.ask, same.version));
    },
    completed: () => written.completed().forEach(shown.save),
    ask,
    replace: written.replace,
    history,
    answered: (turn, asked, since) =>
      written.asks(asked) || answeredSince(services, turn, { asked, since }),
    stop: shown.stop,
    cancel: shown.clear,
  };
}

/** The answer as it will begin. Null when it can't be asked. */
function preview(services: LiveServices, deps: PipelineDeps, ask: AnswerAsk) {
  const open = deps.session.current();
  const model = open && deps.model(answerTask(ask, open));
  return open && model ? newTurn(services, open, { ask, model }) : null;
}

const answeredSince = (
  { store }: LiveServices,
  { sessionId }: LiveTurn,
  { asked, since }: { asked: readonly string[]; since: string },
) =>
  store
    .readTail(sessionId, { lines: 0, turns: LATELY, answered: true })
    .turns.some(
      ({ answer, createdAt, question }) =>
        answer &&
        createdAt >= since &&
        asked.some((one) => hasQuestion(question, one)),
    );

function textProblem(deps: PipelineDeps) {
  const session = deps.session.current();
  if (!session) return "Start a call first.";
  const task = answerTask({ images: [] }, session);
  return deps.model(task) ? undefined : deps.unavailable(task);
}

export function answerTask(
  ask: Pick<AnswerAsk, "images">,
  session: LiveSession,
) {
  return ask.images.length
    ? "vision"
    : LIVE_TECHNICAL_INTERVIEWS.includes(session.interview ?? "general")
      ? "technical"
      : "chat";
}
