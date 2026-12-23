import type { LiveTurn } from "@nestor/contracts";
import { isLate, OLD_MS } from "./suggestions";
import type { LiveServices } from "../live-services";

const LOOK_MS = 1_000;

export interface OnlineDeps {
  /** Asks the same once more, as Try again does. */
  readonly again: (turn: LiveTurn) => Promise<unknown>;
  /** They asked nothing newer, and the person didn't answer it aloud. */
  readonly current: (turn: LiveTurn) => boolean;
}

/**
 * A question that failed without internet goes out once more, by itself, when
 * the AI can be reached again. A newer answer, Stop, Pause or End ends that.
 */
export function onceOnline(services: LiveServices, deps: OnlineDeps) {
  let newest: string | undefined;
  let waiting: LiveTurn | undefined;
  let look: ReturnType<typeof setTimeout> | undefined;
  /** Its one time is over. */
  let tried: string | undefined;
  function forget() {
    clearTimeout(look);
    waiting = undefined;
  }
  async function reach(turn: LiveTurn, reachable: () => Promise<boolean>) {
    const back = services.online() && (await reachable());
    if (waiting !== turn) return;
    const old = isLate(services, { heardAt: turn.createdAt }, OLD_MS);
    if (old || !deps.current(turn)) return forget();
    if (!back) return watch(turn, reachable);
    forget();
    tried = turn.question;
    try {
      await deps.again(turn);
    } catch {
      // Its picture is no longer kept, for one. The failed answer stays as it is.
    }
  }
  function watch(turn: LiveTurn, reachable: () => Promise<boolean>) {
    forget();
    waiting = turn;
    look = setTimeout(() => void reach(turn, reachable), LOOK_MS);
  }
  return {
    forget,
    began({ id }: LiveTurn) {
      forget();
      newest = id;
    },
    failed(turn: LiveTurn, reachable?: () => Promise<boolean>) {
      const last = turn.id === newest && turn.question !== tried;
      if (reachable && last) watch(turn, reachable);
    },
    answered: () => (tried = undefined),
  };
}
