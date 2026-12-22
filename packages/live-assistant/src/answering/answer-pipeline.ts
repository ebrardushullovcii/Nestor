import type { LiveAnswerModel } from "@nestor/ai-providers";
import type {
  LiveImageInput,
  LiveModelTask,
  LiveSession,
  LiveTurn,
} from "@nestor/contracts";
import { isoAt, type LiveServices } from "../live-services";
import type { SessionController } from "../session/session-controller";
import { failedRequests } from "./answer-actions";
import { answerRun, type AnswerRun } from "./answer-run";
import { createCallHistory } from "./call-history";
import { answerTask } from "./stream-text";
import { turnImages } from "./turn-images";
import type { AnswerAsk, CallHistory } from "./turn-prompt";

export type { AnswerAsk } from "./turn-prompt";

export interface AnswerPipeline {
  readonly retry: ReturnType<typeof failedRequests>;
  readonly images: (turnId: string) => readonly LiveImageInput[];
  readonly streaming: () => boolean;
  readonly textProblem: () => string | undefined;
  /** Starts a turn, cancelling the one still streaming; resolves when it finishes. */
  readonly ask: (ask: AnswerAsk, accepted?: () => void) => Promise<LiveTurn>;
  /** Asks at once but shows nothing until `show`. Throws when no model is set up. */
  readonly draft: (ask: AnswerAsk) => AnswerRun;
  /** The call ended. */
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
  { ask, model }: { ask: AnswerAsk; model: LiveAnswerModel },
): LiveTurn {
  const kind =
    ask.windowImage || ask.trigger === "screenshot" ? "screenshot" : "image";
  return {
    id: ask.replaces?.id ?? services.newId(),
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
    model: model.model,
    reasoningEffort: model.reasoningEffort,
    createdAt: isoAt(services.clock()),
    firstTokenMs: null,
    totalMs: null,
  };
}

export function createAnswerPipeline(
  services: LiveServices,
  deps: PipelineDeps,
): AnswerPipeline {
  const { session } = deps;
  const retry = failedRequests();
  const history = createCallHistory();
  const images = turnImages();
  /** Answers on screen that are still being written. */
  const streaming = new Map<string, AnswerRun>();

  function draft(ask: AnswerAsk): AnswerRun {
    const open = session.current();
    if (!open) throw new Error("Start a call first.");
    const task = answerTask(ask, open);
    const model = deps.model(task);
    if (!model) throw new Error(deps.unavailable(task));
    const turn = newTurn(services, open, { ask, model });
    let version = retry.generation();
    const run = answerRun(
      services,
      { turn, ask, model, session: open, replaces: ask.replaces },
      {
        session,
        history,
        shown(shown) {
          version = retry.generation();
          // The one whose place it takes, if that is still being written.
          streaming.get(shown.id)?.stop();
          services.store.insertTurn(shown);
          images.keep(shown.id, ask.images);
          streaming.set(shown.id, run);
          services.emit({ type: "turn", turn: shown });
        },
        finished(done) {
          if (streaming.get(done.id) === run) streaming.delete(done.id);
          retry.remember(done, ask, version);
          services.store.finishTurn(done);
          services.emit({ type: "turn", turn: done });
        },
      },
    );
    return run;
  }
  function stopAll() {
    for (const run of [...streaming.values()]) run.stop();
  }

  return {
    retry,
    images: images.read,
    textProblem: () => textProblem(deps),
    draft,
    async ask(ask, accepted) {
      const run = draft(ask);
      stopAll();
      retry.clear();
      run.show();
      accepted?.();
      return run.done;
    },
    streaming: () => streaming.size > 0,
    history,
    cancel() {
      retry.reset();
      images.clear();
      stopAll();
    },
  };
}

function textProblem(deps: PipelineDeps) {
  const session = deps.session.current();
  if (!session) return "Start a call first.";
  const task = answerTask({ images: [] }, session);
  return deps.model(task) ? undefined : deps.unavailable(task);
}
