import type { ActiveSearch } from "./search-run-state";
import type {
  RunnerSession,
  RunnerStores,
  RunSourceProgress,
  SearchProgressEffects,
} from "./search-runner-context";
import { type SourceWork } from "./source-work";
import type { JobSearchRunnerDeps } from "../discovery/job-search-runner-contracts";

const SOURCE_WRITE_GATHER_MS = 200;

export function createSourceProgress(
  deps: JobSearchRunnerDeps,
  resultRows: RunnerStores["resultRows"],
  state: {
    run: ActiveSearch;
    states: Map<string, SourceWork>;
    signal: AbortSignal;
    session: Pick<RunnerSession, "revision">;
  },
  notify: SearchProgressEffects["notify"],
): RunSourceProgress {
  const { run, states, signal, session } = state;
  const current = (source: SourceWork) =>
    !signal.aborted && states.get(source.target.id) === source;
  // Each site's progress used to commit on its own, several times per
  // site; a 900-site search kept main busy enough to hold screens back.
  // Changes now gather for a moment and commit together.
  const dirty = new Set<SourceWork>();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = null;
    const rows = [...dirty].filter(current);
    dirty.clear();
    if (rows.length === 0) return;
    deps.store.transaction(() => {
      for (const source of rows) resultRows.put(run.record!.id, source.row);
    });
    session.revision++;
    notify();
  };
  const write = (source: SourceWork) => {
    if (!current(source)) return;
    dirty.add(source);
    flushTimer ??= setTimeout(flush, SOURCE_WRITE_GATHER_MS);
  };
  run.flush = flush;

  return { current, flush, write, dirty };
}
