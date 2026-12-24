import {
  LiveInterviewKey,
  LivePlansDated,
  LivePlansSchema,
  type LiveCallPlan,
  type LiveInterviewEntry,
  type LivePlans,
} from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";

const KEY = "call_plans";
const NONE: LivePlans = { calls: {}, rounds: [] };

/** Without those of rounds that are gone: Job Finder can give their number to another job. */
function current(plans: LivePlans, entries: readonly LiveInterviewEntry[]) {
  const known = new Set(["", ...plans.rounds.map(({ id }) => id)]);
  for (const entry of entries) known.add(LiveInterviewKey(entry));
  const calls = Object.entries(LivePlansDated(plans.calls, entries));
  return {
    ...plans,
    calls: Object.fromEntries(calls.filter(([key]) => known.has(key))),
  };
}

/** What was set for calls that haven't started. */
export function callPlans(
  db: DatabaseSync,
  write: (operation: () => void) => void,
) {
  const one = db.prepare("SELECT value FROM meta WHERE key=?");
  const save = db.prepare(
    "INSERT OR REPLACE INTO meta (key,value) VALUES (?,?)",
  );
  const setNotes = db.prepare("UPDATE sessions SET context=? WHERE id=?");
  function saved(): LivePlans {
    const text = one.get(KEY)?.value;
    if (typeof text !== "string") return NONE;
    // Nothing set is better than a Live Assistant that never opens again.
    return LivePlansSchema.safeParse(JSON.parse(text)).data ?? NONE;
  }
  return {
    read: (entries: readonly LiveInterviewEntry[]) => current(saved(), entries),
    /** For a running call that turned out to be this round. */
    of: (roundKey?: string): LiveCallPlan | undefined =>
      roundKey ? saved().calls[roundKey] : undefined,
    /** The round's notes are the call's now. */
    giveNotes: (sessionId: string, notes: string) =>
      write(() => setNotes.run(notes, sessionId)),
    save(plans: LivePlans) {
      const value = JSON.stringify(LivePlansSchema.parse(plans));
      write(() => save.run(KEY, value));
    },
  };
}
