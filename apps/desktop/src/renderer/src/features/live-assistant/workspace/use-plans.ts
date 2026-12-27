import type { LiveAddedRound, LiveCallPlan } from "@nestor/contracts";
import { useEffect, useState } from "react";
import type { RoundEntry } from "../schedule/round-entries";

/** Tries, half a second apart. */
const SAID_AFTER = 6;

export type Plans = ReturnType<typeof usePlans>;

/** A round the person added. It has no date, and Job Finder doesn't know it. */
export const addedRound = ({ id, job, name }: LiveAddedRound): RoundEntry => ({
  job,
  localKey: id,
  round: name,
  dueAt: null,
  eventId: null,
  place: null,
  done: false,
});

/** What was set for calls to come, and the rounds the person added. Both outlast a restart. */
export function usePlans() {
  const [calls, setCalls] = useState<Record<string, LiveCallPlan>>({});
  const [rounds, setRounds] = useState<readonly LiveAddedRound[]>([]);
  const [read, setRead] = useState<"waiting" | "done" | "failed">("waiting");
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let left = false;
    const load = (tries: number) =>
      window.nestor.liveAssistant.readPlans().then(
        (plans) => {
          if (left) return;
          setCalls(plans.calls);
          setRounds(plans.rounds);
          setRead("done");
        },
        () => {
          if (left) return;
          // Its file can be in use for a moment. The page says so after a while.
          if (tries === SAID_AFTER) setRead("failed");
          timer = setTimeout(() => void load(tries + 1), 500);
        },
      );
    void load(1);
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, []);
  useEffect(() => {
    // What wasn't read yet is not written over.
    if (read !== "done") return;
    void window.nestor.liveAssistant
      .savePlans({ calls, rounds: [...rounds] })
      .catch(() => undefined);
  }, [read, calls, rounds]);
  return {
    calls,
    setCalls,
    rounds,
    setRounds,
    ready: read === "done",
    problem:
      read === "failed"
        ? "Couldn’t load what you set for your calls. Nestor keeps trying."
        : null,
  };
}
