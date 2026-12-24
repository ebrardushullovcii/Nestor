import { LivePlansSchema, type LivePlans } from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";

const KEY = "call_plans";
const NONE: LivePlans = { calls: {}, rounds: [] };

/** What was set for calls that haven't started. */
export function callPlans(
  db: DatabaseSync,
  write: (operation: () => void) => void,
) {
  const one = db.prepare("SELECT value FROM meta WHERE key=?");
  const save = db.prepare(
    "INSERT OR REPLACE INTO meta (key,value) VALUES (?,?)",
  );
  return {
    /** Without those of rounds that are gone: Job Finder can give their number to another job. */
    read(rounds: ReadonlySet<string>): LivePlans {
      const saved = one.get(KEY)?.value;
      if (typeof saved !== "string") return NONE;
      const plans = LivePlansSchema.safeParse(JSON.parse(saved)).data ?? NONE;
      const added = new Set(plans.rounds.map(({ id }) => id));
      const calls = Object.entries(plans.calls).filter(
        ([key]) => !key || added.has(key) || rounds.has(key),
      );
      return { ...plans, calls: Object.fromEntries(calls) };
    },
    save(plans: LivePlans) {
      const value = JSON.stringify(LivePlansSchema.parse(plans));
      write(() => save.run(KEY, value));
    },
  };
}
