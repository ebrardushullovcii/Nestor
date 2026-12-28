import { Check, ChevronRight, CircleAlert } from "lucide-react";
import {
  type LiveJobLink,
  type LiveSession,
  LIVE_INTERVIEWS,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { formatDateTime } from "@renderer/lib/format-date";
import { callDay } from "../shared/call-day";
import {
  AddRound,
  ROUNDS,
  NAV_ROW_DETAIL,
  NAV_ROW_TITLE,
  navRowVariants,
  useOpenRowInView,
} from "./sidebar-rows";
import type { JobNavigation } from "./use-call-workspace";
import { useHistory } from "../review/use-history";
import { LoadingNote } from "../shared/loading-note";

/** Rounds that are over, here and in the schedule. */
export const EARLIER = "Earlier interviews";

export function SavedCall({
  call,
  nav,
  among,
}: {
  call: LiveSession;
  nav: JobNavigation;
  /** The calls of the same list. */
  among: readonly LiveSession[];
}) {
  const selected = call.id === nav.reviewId;
  const cutOff = call.status === "interrupted";
  const Icon = cutOff ? CircleAlert : Check;
  const label = [
    call.job?.company ?? "Unlinked call",
    call.title,
    LIVE_INTERVIEWS[call.interview ?? "general"],
    formatDateTime(call.startedAt),
    cutOff && "Cut off before it ended",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      title={label}
      aria-current={selected ? "page" : undefined}
      onClick={() => nav.review(call)}
      className={cn(navRowVariants({ selected }), "grid gap-0.5")}
    >
      <span className="flex items-start gap-1.5 min-w-0">
        <Icon className="mt-0.5 size-3.5 shrink-0" />
        <span className="line-clamp-2 min-w-0 flex-1">{call.title}</span>
        <span className="shrink-0 font-normal text-muted-foreground tabular-nums">
          {callDay(call, among)}
        </span>
      </span>
    </button>
  );
}

export function GroupLabel({ children }: { children: string }) {
  return (
    <h3 className="mt-3 mb-0.5 flex items-center gap-2 px-2.5 text-xs font-semibold leading-4 text-muted-foreground after:h-px after:flex-1 after:bg-(--border)">
      {children}
    </h3>
  );
}
export function MoreCalls({
  history,
}: {
  history: ReturnType<typeof useHistory>;
}) {
  if (history.failed)
    return (
      <Button
        size="xs"
        variant="ghost"
        onClick={() => void history.load(false)}
      >
        Retry loading calls
      </Button>
    );
  if (!history.more) return null;
  return (
    <Button
      size="xs"
      variant="ghost"
      disabled={history.disableMore}
      onClick={() => void history.load(true)}
    >
      Load older calls
    </Button>
  );
}

export function SavedCalls({
  nav,
  job,
}: {
  nav: JobNavigation;
  job: LiveJobLink;
}) {
  const history = useHistory({ job, historyVersion: nav.historyVersion }, "");
  const rows = history.sessions?.filter((call) => call.endedAt);
  return (
    <div className="grid min-w-0 gap-1">
      {!history.failed && rows && !rows.length ? (
        <p className="text-sm text-muted-foreground">
          No saved calls for this job.
        </p>
      ) : null}
      {!history.failed && !rows ? (
        <LoadingNote className="text-sm text-muted-foreground">
          Loading calls…
        </LoadingNote>
      ) : null}
      {rows?.map((call) => (
        <SavedCall key={call.id} call={call} nav={nav} among={rows} />
      ))}
      <MoreCalls history={history} />
    </div>
  );
}

const jobKey = ({ id, company, title }: LiveJobLink) =>
  JSON.stringify([id, company, title]);
function archived(nav: JobNavigation, rows: readonly LiveSession[]) {
  const current = new Set(nav.schedule.jobs.map(({ job }) => jobKey(job)));
  const groups = new Map<string, { job: LiveJobLink; calls: LiveSession[] }>();
  const unlinked: LiveSession[] = [];
  for (const call of rows) {
    if (!call.endedAt) continue;
    if (!call.job) {
      unlinked.push(call);
      continue;
    }
    const key = jobKey(call.job);
    if (current.has(key)) continue;
    const group = groups.get(key) ?? { job: call.job, calls: [] };
    group.calls.unshift(call);
    groups.set(key, group);
  }
  return { groups, unlinked };
}
const nothing = ({ sessions, stale }: ReturnType<typeof useHistory>) =>
  !stale && sessions?.length === 0;

export function PastGroups({
  nav,
  previous,
}: {
  nav: JobNavigation;
  previous: boolean;
}) {
  const history = useHistory(
    { job: null, historyVersion: nav.historyVersion },
    nav.schedule.query,
  );
  const { groups, unlinked } = archived(nav, history.sessions ?? []);
  const list = useOpenRowInView(nav.opening, !!history.sessions);
  if (
    nav.schedule.query &&
    !nav.namedDraft &&
    !nav.schedule.jobs.length &&
    nothing(history)
  )
    return (
      <p
        role="status"
        className="px-2.5 py-2 text-(length:--text-small) leading-5 text-muted-foreground"
      >
        Nothing found. Search looks at companies, roles and call names, not at
        what was said.
      </p>
    );
  return (
    <div ref={list} className="grid min-w-0 gap-0.5">
      {groups.size && !previous ? <GroupLabel>{EARLIER}</GroupLabel> : null}
      {Array.from(groups, ([key, { job, calls }]) => (
        <details
          key={key}
          data-company
          open={calls.some((call) => nav.reviewId === call.id) || undefined}
          className="group min-w-0"
        >
          <summary
            className={cn(
              navRowVariants({ size: "job" }),
              "cursor-pointer list-none",
            )}
          >
            <span className="flex min-w-0 items-center justify-between gap-1">
              <strong className={NAV_ROW_TITLE}>{job.company}</strong>
              <ChevronRight className="size-3.5 shrink-0 group-open:rotate-90" />
            </span>
            <span className={NAV_ROW_DETAIL}>{job.title}</span>
          </summary>
          <div className={ROUNDS}>
            {calls.map((call) => (
              <SavedCall key={call.id} call={call} nav={nav} among={calls} />
            ))}
            <AddRound job={job} add={nav.add} />
          </div>
        </details>
      ))}
      {unlinked.length ? <GroupLabel>Calls without a job</GroupLabel> : null}
      {unlinked.map((call) => (
        <SavedCall key={call.id} call={call} nav={nav} among={unlinked} />
      ))}
      <MoreCalls history={history} />
    </div>
  );
}
