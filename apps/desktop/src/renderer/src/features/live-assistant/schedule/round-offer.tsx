import type { LiveInterviewEntry } from "@nestor/contracts";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@renderer/components/ui/button";
import { formatTime } from "@renderer/lib/format-date";
import { Problem, useAttempt } from "../shared/attempt";
import { useLiveValue } from "../state/live-store";
import { entryKey, isOpen, nearRound } from "./round-entries";

/** Rounds they said a call isn't, for every window. */
const REFUSED = "nestor.live-assistant.not-this-round";
const listeners = new Set<() => void>();
const refusedText = () => localStorage.getItem(REFUSED) ?? "";
function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}
function refuse(entry: LiveInterviewEntry) {
  const keys = refusedText().split(" ").filter(Boolean).slice(-20);
  localStorage.setItem(REFUSED, [...keys, entryKey(entry)].join(" "));
  listeners.forEach((listener) => listener());
}

/** Asks whether a call without a job is the round scheduled about now. Asks once. */
export function RoundOffer(props: {
  entries: readonly LiveInterviewEntry[];
  /** When the call starts or started. */
  at: number;
  accept: (entry: LiveInterviewEntry) => void;
}) {
  const refused = useSyncExternalStore(subscribe, refusedText).split(" ");
  const entry = nearRound(
    props.entries.filter(
      (item) => isOpen(item) && !refused.includes(entryKey(item)),
    ),
    props.at,
  );
  if (!entry) return null;
  const { job, round, dueAt } = entry;
  const name = [job.company, round, dueAt && formatTime(dueAt)]
    .filter(Boolean)
    .join(", ");
  return (
    <section
      aria-label="Which interview is it?"
      className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 text-(length:--text-small) leading-5"
    >
      <p className="min-w-0 [overflow-wrap:anywhere]">Is this {name}?</p>
      <div className="flex items-center gap-1">
        <Button size="xs" variant="soft" onClick={() => props.accept(entry)}>
          Yes
        </Button>
        <Button size="xs" variant="ghost" onClick={() => refuse(entry)}>
          No
        </Button>
      </div>
    </section>
  );
}

/** The same during a call that was started without saying which one it is. */
export function CallRoundOffer() {
  const session = useLiveValue((view) => view.session);
  const [entries, setEntries] = useState<LiveInterviewEntry[]>([]);
  const { attempt, problem } = useAttempt();
  const unlinked = !!session && !session.job;
  useEffect(() => {
    if (!unlinked) return;
    let current = true;
    void window.nestor.liveAssistant
      .listInterviews()
      .then((rows) => current && setEntries(rows))
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [unlinked]);
  if (!unlinked) return null;
  return (
    <>
      <RoundOffer
        entries={entries}
        at={Date.parse(session.startedAt)}
        accept={(entry) =>
          void attempt(() =>
            window.nestor.liveAssistant.linkJob({
              sessionId: session.id,
              jobId: entry.job.id,
              roundKey: entryKey(entry),
            }),
          )
        }
      />
      <Problem text={problem} />
    </>
  );
}
