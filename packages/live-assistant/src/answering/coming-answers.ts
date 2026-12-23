import type { LiveComingAnswer, LiveTurn } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { AnswerAsk } from "./turn-prompt";

type Ask = AnswerAsk & { readonly id: string };
export interface Place {
  /** The card it was on, whose place it takes. */
  readonly card?: string | undefined;
  /** It may turn out to need no answer. */
  readonly unsure?: boolean;
  /** Not before this many milliseconds, unless they see it already. */
  readonly after?: number;
}
/** One press of Answer. */
export interface Press {
  /** What it asks gets this id, and so does its answer. */
  readonly id: string;
  /** Its answer is on screen. */
  readonly shown: () => void;
}

/**
 * Every question that is going out, by itself or by a press, until its answer
 * is on screen: the only place that says what they see meanwhile.
 */
export function comingAnswers(
  services: LiveServices,
  on: {
    /** The answer as it will begin, or null when it can't be asked. */
    readonly preview: (ask: Ask) => LiveTurn | null;
    /** An answer was asked for, or came. */
    readonly pressed: () => void;
  },
) {
  let list: readonly LiveComingAnswer[] = [];
  const presses = new Set<Press>();
  let waits = false;
  /** Told once everything that changes together has changed. */
  function publish(next: typeof list) {
    list = next;
    if (!waits) queueMicrotask(tell);
    waits = true;
  }
  function tell() {
    waits = false;
    services.emit({ type: "coming", coming: list });
  }
  return {
    list: () => list,
    pressed: () => presses.size > 0,
    /** Shows it with "Answering…" until the function this returns is called. */
    add(ask: Ask, { card, unsure, after = 0 }: Place = {}) {
      let mine: LiveComingAnswer | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const same = ({ turn }: LiveComingAnswer) => turn.id === ask.id;
      const show = () => {
        const turn = on.preview(ask);
        if (!turn) return;
        const next = {
          turn,
          ...(card ? { card } : {}),
          ...(unsure ? { unsure } : {}),
        };
        mine = next;
        publish(
          list.some(same)
            ? list.map((entry) => (same(entry) ? next : entry))
            : [...list, next],
        );
      };
      if (after <= 0 || list.some(same)) show();
      else timer = setTimeout(show, after);
      return () => {
        clearTimeout(timer);
        if (mine && list.includes(mine))
          publish(list.filter((entry) => entry !== mine));
      };
    },
    /** They see that it was pressed until its answer is on screen, or it failed. */
    press: async <T>(way: (press: Press) => Promise<T>) => {
      const shown = () => {
        if (presses.delete(press)) on.pressed();
      };
      const press = { id: services.newId(), shown };
      presses.add(press);
      on.pressed();
      try {
        return await way(press);
      } finally {
        shown();
      }
    },
    /** The call ended. */
    clear() {
      presses.clear();
      publish([]);
    },
  };
}
export type ComingAnswers = ReturnType<typeof comingAnswers>;
