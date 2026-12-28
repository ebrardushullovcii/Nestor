import type { LiveComingAnswer, LiveTurn } from "@nestor/contracts";
import type { LiveServices } from "../ports";
import type { AnswerAsk } from "../prompt/answer-request";

type Ask = AnswerAsk & { readonly id: string };
export interface Place {
  /** The card it was on, whose place it takes. */
  readonly card?: string | undefined;
  /** It may turn out to need no answer. */
  readonly unsure?: boolean;
  /** It came by itself, and then they pressed for it. */
  readonly pressed?: boolean;
  /** Not before this many milliseconds, unless they see it already. */
  readonly after?: number;
}
/** One press of Answer. */
export interface Press {
  /** What it asks gets this id, and so does its answer. */
  readonly id: string;
  /** From then on the person waits. */
  readonly at: number;
  /** Its answer is on screen. */
  readonly shown: () => void;
  /** For a second press of the same: calls this then, too. Returns what both end in. */
  readonly also: (shown: () => void) => Press["turn"];
  /** What it ends in. Null when the person stopped it. */
  readonly turn: Promise<LiveTurn | null>;
  /** Its picture is what they ask about, so Answer is no second press of it. */
  readonly picture?: boolean;
  /** They added to it before its answer began, and it began anew. That happens once. */
  readonly grown?: boolean;
  /** Aborted when the person stops it before that. */
  readonly signal: AbortSignal;
}

/** What was pressed, until its answer is on screen or it failed. */
function openPresses(
  { newId, clock }: Pick<LiveServices, "newId" | "clock">,
  changed: () => void,
) {
  const open = new Map<Press, AbortController>();
  return {
    any: () => open.size > 0,
    /** One of them was pressed after that. */
    since: (at: number) => [...open.keys()].some((press) => press.at > at),
    /** They see that it was pressed until its answer is on screen, or it failed. Null when they stopped it. */
    press: (way: (press: Press) => Promise<LiveTurn | null>): Press["turn"] => {
      const controller = new AbortController();
      const { signal } = controller;
      const others: (() => void)[] = [];
      const shown = () => {
        if (!open.delete(press)) return;
        changed();
        others.forEach((tell) => tell());
      };
      const also = (tell: () => void) => {
        others.push(tell);
        return turn;
      };
      let end: (turn: Press["turn"]) => void = () => undefined;
      const turn: Press["turn"] = new Promise((ended) => (end = ended));
      const press = { id: newId(), at: clock(), shown, also, turn, signal };
      async function run() {
        try {
          return await way(press);
        } catch (error) {
          if (signal.aborted) return null;
          throw error;
        } finally {
          shown();
        }
      }
      open.set(press, controller);
      changed();
      end(run());
      return turn;
    },
    /** Each gives back what it had taken. */
    stop: (which: (press: Press) => boolean) =>
      open.forEach((controller, press) => {
        if (which(press)) controller.abort();
      }),
    /** Until it has given that back. */
    stopped: (id: string) =>
      [...open.keys()].some((one) => one.id === id && one.signal.aborted),
    clear: () => open.clear(),
  };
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
    readonly waitingFor: (id: string) => LiveComingAnswer["waitingFor"];
    /** An answer was asked for, or came. */
    readonly changed: () => void;
  },
) {
  let list: readonly LiveComingAnswer[] = [];
  const presses = openPresses(services, on.changed);
  const shows = (id: string | undefined) =>
    list.some(({ turn }) => turn.id === id);
  function publish(next: typeof list) {
    list = next;
    on.changed();
  }
  // Keep the same array while captions change. Only a change of stage
  // needs a new suggestions event in both windows.
  function snapshot() {
    for (const entry of list) {
      const waitingFor = entry.pressed
        ? undefined
        : on.waitingFor(entry.turn.id);
      if (waitingFor !== entry.waitingFor)
        list = list.map((one) =>
          one === entry ? { ...entry, waitingFor } : one,
        );
    }
    return list;
  }
  return {
    list: snapshot,
    changed: on.changed,
    pressed: presses.any,
    pressedSince: presses.since,
    shows,
    /** Shows it with "Answering…" until the function this returns is called. */
    add(ask: Ask, { card, unsure, pressed, after = 0 }: Place = {}) {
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
          ...(pressed ? { pressed } : {}),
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
        // The stage can change, but a replacement has a new preview, even
        // when a growing question reuses the same id.
        if (mine && list.some((entry) => entry.turn === mine?.turn))
          publish(list.filter((entry) => entry.turn !== mine?.turn));
      };
    },
    press: presses.press,
    /**
     * The person stopped the last box here, or a press that has none yet.
     * Returns what it was, if there was any. While an answer is being
     * `written`, they mean that one and not what may need no answer.
     */
    stop: (written: boolean) => {
      const last = list.findLast(
        ({ turn, unsure }) => !presses.stopped(turn.id) && !(written && unsure),
      );
      presses.stop(({ id }) => !last || id === last.turn.id);
      return last?.turn;
    },
    /** The call ended. */
    clear() {
      presses.clear();
      publish([]);
    },
  };
}
export type ComingAnswers = ReturnType<typeof comingAnswers>;
