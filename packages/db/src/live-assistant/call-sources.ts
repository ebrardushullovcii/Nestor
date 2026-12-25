import { LiveSourcesSchema, type LiveSources } from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";

/** What each call was allowed to use, for what is written about it later. */
export function callSources(
  db: DatabaseSync,
  /** It changes during a call, when the file can be in use. */
  write: (operation: () => void) => void,
) {
  const one = db.prepare("SELECT sources FROM sessions WHERE id=?");
  const save = db.prepare("UPDATE sessions SET sources=? WHERE id=?");
  return {
    /** Nothing for a call from before this was kept. */
    read(sessionId: string): LiveSources | undefined {
      const saved = one.get(sessionId)?.sources;
      return typeof saved === "string"
        ? // A call from before projects could be chosen had none.
          LiveSourcesSchema.parse({ projects: false, ...JSON.parse(saved) })
        : undefined;
    },
    save(sessionId: string, sources: LiveSources) {
      const chosen = JSON.stringify(LiveSourcesSchema.parse(sources));
      write(() => save.run(chosen, sessionId));
    },
  };
}
