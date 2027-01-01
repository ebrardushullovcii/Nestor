import {
  type DailyRunApplicationState,
  type DailyRunReport,
} from "@nestor/contracts";
import { useEffect, useState } from "react";
import { onApplicationChanges } from "../../shared/application-changes";
import { describeFailure } from "../../shared/notices/describe-failure";

export const pageSize = 20;
type Query = {
  cycleId: string;
  offset: number;
  preparationOffset?: number;
  state?: DailyRunApplicationState;
};

export function useDailyHistory(input: { initialCycleId: string }) {
  const { initialCycleId } = input;
  const [query, setQuery] = useState<Query>({
    cycleId: initialCycleId,
    offset: 0,
  });
  const [report, setReport] = useState<DailyRunReport | null>(null);
  const [loadedQuery, setLoadedQuery] = useState<Query | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let generation = 0;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read() {
      const ticket = ++generation;
      try {
        const result = await window.nestor.jobs.run("daily_run_report", {
          ...query,
          limit: pageSize,
        });
        if (disposed || generation !== ticket) return;
        if (!result) {
          setReport(null);
          setError("This run is no longer in history.");
          return;
        }
        const count = query.state
          ? (result.current[query.state] ?? 0)
          : result.total;
        if (query.offset && query.offset >= count) {
          setQuery({
            ...query,
            offset: Math.max(0, Math.ceil(count / pageSize) - 1) * pageSize,
          });
          return;
        }
        if (
          query.preparationOffset &&
          query.preparationOffset >= result.preparation.total
        ) {
          setQuery({
            ...query,
            preparationOffset:
              Math.max(0, Math.ceil(result.preparation.total / pageSize) - 1) *
              pageSize,
          });
          return;
        }
        setReport(result);
        setLoadedQuery(query);
        setError("");
      } catch (cause) {
        if (!disposed && generation === ticket)
          setError(
            describeFailure(cause, { action: "load this run" }).userMessage,
          );
      }
    }
    void read();
    const off = onApplicationChanges(read, () => {
      generation++;
    }, ["move", "stage", "resume"]);
    const stop = window.nestor.dailyRun?.onChange(() => {
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        void read();
      }, 120);
    });
    return () => {
      disposed = true;
      clearTimeout(timer);
      off();
      stop?.();
    };
  }, [query, revision]);

  const goTo = (cycleId: string | null) => {
    if (!cycleId) return;
    setReport(null);
    setError("");
    setQuery({ cycleId, offset: 0 });
  };
  const changePage = (next: Query) => {
    const preparationOffset =
      next.preparationOffset ?? query.preparationOffset ?? 0;
    if (
      next.offset === query.offset &&
      next.state === query.state &&
      preparationOffset === (query.preparationOffset ?? 0)
    )
      return;
    setQuery({ ...next, preparationOffset });
    setError("");
  };
  const updating = loadedQuery !== query;
  return {
    query,
    report,
    loadedQuery,
    error,
    setError,
    setRevision,
    goTo,
    changePage,
    updating,
  };
}
