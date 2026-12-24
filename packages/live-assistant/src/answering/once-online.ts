import type { LiveTurn } from "@nestor/contracts";
import { isLate, OLD_MS } from "./suggestions";
import { isoAt, type LiveServices } from "../live-services";

const LOOK_MS = 1_000;

export interface OnlineDeps {
  /** Asks the same once more, as Try again does. */
  readonly again: (turn: LiveTurn) => Promise<unknown>;
  /** They asked nothing newer, and the person didn't answer it aloud. */
  readonly current: (askedAt: string) => boolean;
}

interface Waiting {
  readonly turn: LiveTurn;
  readonly askedAt: string;
  readonly reachable: () => Promise<boolean>;
}

/**
 * A question that failed without internet goes out once more, by itself, when
 * the AI can be reached again. A newer answer, Stop, Pause or End ends that.
 */
export function onceOnline(services: LiveServices, deps: OnlineDeps) {
  /** Of the questions with an answer on screen. That answer may still fail, which can take seconds. */
  let newest = { id: "", askedAt: "" };
  let waiting: Waiting | undefined;
  let look: ReturnType<typeof setTimeout> | undefined;
  /** Its one time is over. */
  let tried: string | undefined;
  function rest() {
    clearTimeout(look);
    waiting = undefined;
  }
  async function reach(one: Waiting) {
    const back = services.online() && (await one.reachable());
    if (waiting !== one) return;
    const { turn, askedAt } = one;
    const old = isLate(services, { heardAt: askedAt }, OLD_MS);
    if (old || !deps.current(askedAt)) return rest();
    if (!back) return watch(one);
    rest();
    tried = turn.question;
    try {
      await deps.again(turn);
    } catch {
      // Its picture is no longer kept, for one. The failed answer stays as it is.
    }
  }
  function watch(one: Waiting) {
    rest();
    waiting = one;
    look = setTimeout(() => void reach(one), LOOK_MS);
  }
  return {
    /** Nothing asked before that, also when its answer has yet to fail or to appear. */
    forget: () => {
      rest();
      newest = { id: "", askedAt: isoAt(services.clock()) };
    },
    /** An answer can appear after that to a newer question. */
    began({ id }: LiveTurn, askedAt: string) {
      if (newest.askedAt > askedAt) return;
      rest();
      newest = { id, askedAt };
    },
    failed(turn: LiveTurn, reachable?: () => Promise<boolean>) {
      if (!reachable || turn.id !== newest.id || turn.question === tried)
        return;
      watch({ turn, askedAt: newest.askedAt, reachable });
    },
    answered({ question }: LiveTurn) {
      if (question === tried) tried = undefined;
    },
  };
}
