import type {
  JobChange,
  ScheduleEventItem,
  ScheduleUndatedItem,
} from "@nestor/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

import { describeError } from "@renderer/features/applications/use-application";
import { useEffectWhileKeptRouteShown } from "@renderer/features/job-finder/lib/kept-route-visibility";

export interface ScheduleData {
  /** Open entries (overdue ones included), earliest first. */
  open: ScheduleEventItem[];
  /** Entries marked done, latest first. */
  done: ScheduleEventItem[];
  /** Active interview, assessment and offer roles with nothing dated. */
  undated: ScheduleUndatedItem[];
  /** Active applications in the tracker; 0 is the person's first day. */
  totalApplications: number;
}

export interface ScheduleState {
  data: ScheduleData | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
  /** The clock the screen reads, ticking while it is shown. */
  now: Date;
}

const SCHEDULE_LIMIT = 1000;
const CLOCK_MS = 30_000;
const COALESCE_MS = 150;

/** Tracker edits, Undo, mailbox checks and new applications move the schedule. */
function affectsSchedule(change: JobChange): "immediate" | boolean {
  if (change.cause === "tracker" || change.deliveryChanged) return "immediate";
  return change.cause === "application" || change.stages.includes("applied");
}

/**
 * The Schedule's data: open and done entries, roles that still need a date,
 * and whether any application exists yet. Re-read on tracker changes while
 * shown; a change seen while the screen is hidden behind another route is
 * read when it is shown again.
 */
export function useSchedule(): ScheduleState {
  const [data, setData] = useState<ScheduleData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => new Date());
  const seq = useRef(0);
  const dirty = useRef(true);
  const reloadWhileShown = useRef<(() => void) | null>(null);

  const load = useCallback(() => {
    dirty.current = false;
    const id = ++seq.current;
    setLoading(true);
    void Promise.all([
      window.nestor.tracker.run("list_schedule", {
        scope: "upcoming",
        limit: SCHEDULE_LIMIT,
      }),
      window.nestor.tracker.run("list_schedule", {
        scope: "past",
        limit: SCHEDULE_LIMIT,
      }),
      window.nestor.tracker.run("list_applications", { limit: 1 }),
    ])
      .then(([upcoming, past, applications]) => {
        if (id !== seq.current) return;
        setData({
          open: upcoming.events,
          done: past.events,
          undated: upcoming.undated,
          totalApplications: applications.total,
        });
        setError(null);
        setNow(new Date());
      })
      .catch((reason: unknown) => {
        if (id !== seq.current) return;
        setError(describeError(reason));
      })
      .finally(() => {
        if (id === seq.current) setLoading(false);
      });
  }, []);

  useEffect(() => {
    let timer: number | null = null;
    const unsubscribe = window.nestor.jobs.onChange((change) => {
      const affects = affectsSchedule(change);
      if (!affects) return;
      dirty.current = true;
      const reload = reloadWhileShown.current;
      if (!reload) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(
        () => {
          timer = null;
          reload();
        },
        affects === "immediate" ? 0 : COALESCE_MS,
      );
    });
    return () => {
      unsubscribe();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);

  useEffectWhileKeptRouteShown(() => {
    reloadWhileShown.current = load;
    if (dirty.current) load();
    else setNow(new Date());
    const tick = window.setInterval(() => setNow(new Date()), CLOCK_MS);
    return () => {
      reloadWhileShown.current = null;
      window.clearInterval(tick);
    };
  }, [load]);

  return { data, error, loading, reload: load, now };
}
