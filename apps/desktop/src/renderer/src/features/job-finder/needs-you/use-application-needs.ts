import type { ApplicationListPage, ApplicationRow } from "@nestor/contracts";
import { useToast } from "@renderer/components/ui/toast";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openPreparedApplication } from "../application-detail/actions/open-application";
import { onApplicationChanges } from "../shared/application-changes";
import { describeFailure } from "../shared/notices/describe-failure";
import type { AnswerRecipient } from "./progress/answer-progress";
import { failureToast } from "./needs-action-error";

/** The list and workbench share these application queues. A late read
 * must not bring a settled send or a closed form back onto the screen. */
export function useApplicationNeeds(state: "ready" | "uncertain") {
  const [rows, setRows] = useState<ApplicationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const lane = state === "ready" ? "ready" : "unconfirmed";
  const refresh = useCallback(async () => {
    const read = ++latest.current;
    const list = window.nestor.jobFinder?.listApplications;
    if (!list) {
      setLoading(false);
      return;
    }
    try {
      const next = new Map<number, ApplicationRow>();
      let cursor: string | null = null;
      do {
        const page: ApplicationListPage = await list({
          state,
          limit: state === "ready" ? 50 : 20,
          ...(cursor ? { cursor } : {}),
        });
        if (read !== latest.current) return;
        // The store lists these two lanes; a late page never brings back a
        // row that has since left its lane.
        for (const row of page.rows)
          if (row.status.live && row.status.lane === lane)
            next.set(row.id, row);
        cursor = page.nextCursor;
      } while (cursor);
      setRows([...next.values()]);
      setError(null);
    } catch (failure) {
      if (read === latest.current) setError(describeFailure(failure).sentence);
    } finally {
      if (read === latest.current) setLoading(false);
    }
  }, [state, lane]);
  useEffect(() => {
    const unsubscribe = onApplicationChanges(refresh, () => latest.current++);
    void refresh();
    return () => {
      latest.current++;
      unsubscribe();
    };
  }, [refresh]);
  const remove = useCallback((id: number) => {
    latest.current++;
    setRows((previous) => previous.filter((row) => row.id !== id));
  }, []);
  return { rows, loading, error, remove, refresh };
}

export function useOpenReady() {
  const { showToast } = useToast();
  const [opening, setOpening] = useState<number | null>(null);
  const openReady = async (id: number) => {
    setOpening(id);
    try {
      if (!(await openPreparedApplication(id, showToast)))
        showToast({
          title: "This form is no longer open. Find it in Applications.",
          tone: "warning",
        });
    } catch (error) {
      showToast(failureToast(error, "open this application form"));
    } finally {
      setOpening(null);
    }
  };
  return { opening, openReady };
}

// Keep a live progress row until the corresponding action is actually visible.
// A later send or a new question can move it back out of these queues.
export function useAnsweredQueues(
  recipients: readonly AnswerRecipient[],
  uncertain: ApplicationRow[],
  ready?: ApplicationRow[],
) {
  return useMemo(() => {
    const answered = new Map(recipients.map((role) => [role.id, role.jobId]));
    const shown = new Set<number>();
    const recentFirst = (rows: ApplicationRow[]) => {
      if (!answered.size) return rows;
      const recent = [];
      const rest = [];
      for (const row of rows) {
        if (answered.get(row.id) === row.jobId) {
          shown.add(row.id);
          recent.push(row);
        } else rest.push(row);
      }
      return recent.length ? [...recent, ...rest] : rows;
    };
    return {
      ready: recentFirst(ready ?? []),
      uncertain: recentFirst(uncertain),
      shown,
      progress: shown.size
        ? recipients.filter((role) => !shown.has(role.id))
        : recipients,
    };
  }, [recipients, uncertain, ready]);
}
