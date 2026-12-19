import { Check, ChevronRight } from "lucide-react";
import type { LiveJobLink, LiveSession } from "@nestor/contracts";
import { LIVE_INTERVIEWS } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { dateLabel } from "../schedule/schedule";
import type { JobNavigation } from "../shell/job-list";
import { useHistory } from "./use-history";

export function SavedCall({
  call,
  nav,
}: {
  call: LiveSession;
  nav: JobNavigation;
}) {
  const selected = call.id === nav.reviewId;
  const label = [
    call.job?.company ?? "Unlinked call",
    call.title,
    LIVE_INTERVIEWS[call.interview ?? "general"],
    new Date(call.startedAt).toLocaleString(),
  ].join(" · ");
  return (
    <button
      title={label}
      aria-current={selected ? "page" : undefined}
      onClick={() => nav.review(call)}
      className={cn(
        "grid min-w-0 gap-0.5 rounded-(--radius-button) px-2 py-1.5 text-left text-xs focus-ring hover:bg-accent",
        selected && "bg-(--nav-active-surface) font-semibold text-primary",
      )}
    >
      <span className="flex items-center gap-1.5 min-w-0">
        <Check className="size-3.5 shrink-0" />
        <span className="truncate flex-1">{call.title}</span>
        <span className="shrink-0 text-muted-foreground">
          {dateLabel(call.startedAt)}
        </span>
      </span>
    </button>
  );
}

export function GroupLabel({ children }: { children: string }) {
  return (
    <h3 className="mt-3 mb-0.5 flex items-center gap-2 px-2.5 text-[11px] font-semibold leading-4 text-muted-foreground after:h-px after:flex-1 after:bg-(--border)">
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
      {!history.failed && !rows?.length ? (
        <p className="text-sm text-muted-foreground">
          {rows ? "No saved calls for this job." : "Loading calls…"}
        </p>
      ) : null}
      {rows?.map((call) => (
        <SavedCall key={call.id} call={call} nav={nav} />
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
  return (
    <>
      {groups.size && !previous ? <GroupLabel>Previous</GroupLabel> : null}
      {Array.from(groups, ([key, { job, calls }]) => (
        <details
          key={key}
          open={calls.some((call) => nav.reviewId === call.id) || undefined}
          className="group min-w-0"
        >
          <summary className="grid cursor-pointer list-none rounded-(--radius-button) px-2.5 py-1.5 hover:bg-accent focus-ring">
            <span className="flex min-w-0 items-center justify-between gap-1">
              <strong className="truncate text-[13px] font-semibold">
                {job.company}
              </strong>
              <ChevronRight className="size-3.5 shrink-0 group-open:rotate-90" />
            </span>
            <span className="truncate text-[11.5px] text-muted-foreground">
              {job.title}
            </span>
          </summary>
          <div className="grid min-w-0 ml-3 border-l border-(--border-subtle) pl-1.5">
            {calls.map((call) => (
              <SavedCall key={call.id} call={call} nav={nav} />
            ))}
            <Button
              variant="ghost"
              size="xs"
              className="justify-start text-primary"
              onClick={() => nav.add(job)}
            >
              + Add round
            </Button>
          </div>
        </details>
      ))}
      {unlinked.length ? <GroupLabel>Unlinked calls</GroupLabel> : null}
      {unlinked.map((call) => (
        <SavedCall key={call.id} call={call} nav={nav} />
      ))}
      <MoreCalls history={history} />
    </>
  );
}
