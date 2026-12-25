import type { LiveAnswerModel } from "@nestor/ai-providers";
import type { LiveTurn } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import { failedRequests } from "./answer-actions";
import type { AnswerRun } from "./answer-run";
import { answersBeingWritten } from "./answers-being-written";
import { onceOnline, type OnlineDeps } from "./once-online";
import { turnImages } from "./turn-images";
import type { AnswerAsk, EarlierPictures } from "./turn-prompt";

export interface ScreenDeps extends OnlineDeps {
  /** One on screen has its first word, or is over. */
  readonly changed: () => void;
}

interface Asked {
  /** It can appear a while later. */
  readonly askedAt: string;
  readonly ask: AnswerAsk;
  /** Of the pictures that may still be sent. */
  readonly version: number;
  readonly model: LiveAnswerModel;
}

/** What is stored, told and kept of the answers on screen, for as long as they can go out again. */
export function answersOnScreen(services: LiveServices, deps: ScreenDeps) {
  const images = turnImages();
  const retry = failedRequests(images);
  const written = answersBeingWritten();
  const online = onceOnline(services, deps);
  services.pictures?.whenAllRemoved(() => {
    retry.clear();
    images.clear();
  });

  /**
   * They stay with their question, as in a coding agent. One without a word of
   * an answer may never have gone out: its pictures count only while it could
   * be asked again.
   */
  const earlier: EarlierPictures = {
    read: ({ id, answer }, { model, textOnly }) =>
      textOnly || images.isRefused(model, id)
        ? []
        : answer
          ? images.read(id)
          : retry.repeatable(id),
    refused: ({ model }, turnIds) => images.refuse(model, turnIds),
  };

  function save(turn: LiveTurn) {
    services.store.finishTurn(turn);
    services.emit({ type: "turn", turn });
  }
  return {
    retry,
    written,
    save,
    images: images.read,
    earlier,
    stayOffline: online.forget,
    /** What happens as one answer appears, and when it is over. */
    hooks: ({ askedAt, ask, version, model }: Asked, run: () => AnswerRun) => ({
      shown(turn: LiveTurn) {
        online.began(turn, askedAt);
        services.store.insertTurn(turn);
        images.keep(turn.id, ask.images, version);
        written.add({ run: run(), turn, ask, version });
        services.emit({ type: "turn", turn });
      },
      finished(done: LiveTurn, offline: boolean) {
        written.over(done, run());
        if (done.status === "failed") retry.remember(done, ask);
        if (offline) online.failed(done, model.reachable);
        if (done.status === "done") online.answered(done);
        save(done);
        deps.changed();
        // Last, so nothing about the answer waits for the disk. Without internet
        // it never went out, and what needed no answer is shown nowhere.
        if (!offline && done.status !== "skipped")
          services.pictures?.save(done, ask.images);
      },
    }),
    /** It can be asked again with its pictures. */
    stop: (turnId: string | undefined) => {
      online.forget();
      const one = written.get(turnId);
      if (!one) return undefined;
      one.run.stop();
      const turn = one.run.read();
      retry.remember(turn, one.ask);
      return turn;
    },
    clear: () => {
      online.forget();
      retry.reset();
      images.clear();
      written.stop();
    },
  };
}
