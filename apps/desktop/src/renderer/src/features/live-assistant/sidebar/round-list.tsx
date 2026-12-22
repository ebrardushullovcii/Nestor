import { callLook } from "../session/hearing";
import { AudioLines, CirclePause, CalendarDays, Plus } from "lucide-react";
import type { LiveInterviewEntry, LiveSession } from "@nestor/contracts";
import { cva } from "class-variance-authority";
import { cn } from "@renderer/lib/cn";
import { formatDateTime } from "@renderer/lib/format-date";
import type { JobNavigation } from "./job-list";
import { SavedCall, MoreCalls } from "../review/history-screen";
import { useHistory } from "../review/use-history";
import { entryKey, rowTime } from "../schedule/schedule";
import { navRowVariants } from "../shell/nav-row";

/** The call in progress, pinned at the top of the sidebar; amber while paused. */
const activeRoundVariants = cva(
  "flex w-full items-center gap-1.5 border border-(--surface-panel-border) py-2 font-medium",
  {
    variants: {
      look: {
        warning: "text-(--warning-text)",
        quiet: "text-foreground",
        heard: "text-primary",
      },
    },
    defaultVariants: { look: "heard" },
  },
);
export function ActiveRound({
  nav,
  compact,
}: {
  nav: JobNavigation;
  compact: boolean;
}) {
  const { session, status } = nav;
  if (!session) return null;
  const paused = session.status === "paused";
  const Icon = paused ? CirclePause : AudioLines;
  const title = [session.job?.company, session.title, status]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      type="button"
      title={"Return to call · " + title}
      aria-label="Current call"
      aria-description={title}
      aria-current={nav.showingLive ? "page" : undefined}
      onClick={() => nav.open()}
      className={cn(
        navRowVariants({ selected: nav.showingLive }),
        activeRoundVariants({ look: callLook(status) }),
      )}
    >
      <Icon className="size-4 shrink-0" />
      <span className="grid min-w-0 flex-1">
        {compact && session.job ? (
          <small className="truncate">{session.job.company}</small>
        ) : null}
        <span className="truncate font-semibold">{session.title}</span>
        <span className="text-xs font-semibold">{status}</span>
      </span>
    </button>
  );
}
const row = "flex items-center gap-1.5";

type Row =
  | { item: LiveInterviewEntry; at: number }
  | { call: LiveSession; at: number };
function timeline(
  nav: JobNavigation,
  jobId: number,
  calls: readonly LiveSession[],
) {
  const saved = new Set(calls.map((call) => call.roundKey));
  const entries = nav.schedule.matched.filter(
    (item) => item.job.id === jobId && !saved.has(entryKey(item)),
  );
  const rows: Row[] = entries.map((item) => ({
    item,
    at: item.dueAt ? Date.parse(item.dueAt) : Infinity,
  }));
  for (const call of calls)
    if (call.endedAt) rows.push({ call, at: Date.parse(call.startedAt) });
  return rows.sort((a, b) => a.at - b.at);
}
export function JobRounds({
  nav,
  entry,
}: {
  nav: JobNavigation;
  entry: LiveInterviewEntry;
}) {
  const history = useHistory(
    { job: entry.job, historyVersion: nav.historyVersion },
    nav.schedule.query,
  );
  const rows = timeline(nav, entry.job.id, history.sessions ?? []);
  const extra =
    nav.session?.job?.id === entry.job.id &&
    !rows.some(
      (row) => "item" in row && entryKey(row.item) === nav.session?.roundKey,
    );
  return (
    <div className="grid min-w-0 ml-3 gap-0.5 border-l border-(--surface-panel-border) pl-2">
      <MoreCalls history={history} />
      {rows.map((item) =>
        "call" in item ? (
          <SavedCall key={item.call.id} call={item.call} nav={nav} />
        ) : (
          <ScheduledRound
            key={entryKey(item.item)}
            item={item.item}
            nav={nav}
          />
        ),
      )}
      {extra ? <ActiveRound nav={nav} compact={false} /> : null}
      <button
        type="button"
        className={cn(navRowVariants(), row, "text-primary")}
        onClick={() => nav.add(entry.job)}
      >
        <Plus className="size-3.5" />
        Add round
      </button>
    </div>
  );
}
function ScheduledRound({
  nav,
  item,
}: {
  nav: JobNavigation;
  item: LiveInterviewEntry;
}) {
  const key = entryKey(item);
  if (nav.session?.roundKey === key)
    return <ActiveRound nav={nav} compact={false} />;
  const label = rowTime(item.dueAt, nav.schedule.today);
  return (
    <button
      type="button"
      title={[item.round ?? item.job.title, formatDateTime(item.dueAt)]
        .filter(Boolean)
        .join(" · ")}
      className={cn(
        navRowVariants({
          selected: nav.selectedKey === key,
        }),
        "flex items-start gap-1.5",
      )}
      onClick={() => nav.open(item)}
    >
      <CalendarDays className="mt-0.5 size-3.5 shrink-0" />
      <span className="line-clamp-2 min-w-0 flex-1">
        {item.round || "Interview"}
      </span>
      <span className="shrink-0 tabular-nums">{label}</span>
    </button>
  );
}
