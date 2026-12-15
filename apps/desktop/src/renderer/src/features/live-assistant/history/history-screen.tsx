import {
  LIVE_INTERVIEWS,
  type LiveJobLink,
  type LiveSession,
} from "@nestor/contracts";
import { useHistory } from "./use-history";
import { useState } from "react";
import { PageHeader } from "@renderer/components/page-header";
import { Button } from "@renderer/components/ui/button";
import { History, Search } from "lucide-react";
import { Input } from "@renderer/components/ui/input";
import { cn } from "@renderer/lib/cn";
import { SessionReview } from "./session-review";

const STATUS_LABEL: Record<LiveSession["status"], string> = {
  active: "Live",
  paused: "Paused",
  ended: "Ended",
  interrupted: "Interrupted",
};

/** Past calls on the left; the chosen one's review on the right. */
export function HistoryScreen(props: {
  historyVersion: number;
  job: LiveJobLink | null;
  onCall: () => void;
  active: boolean;
}) {
  return (
    <div className="screen-scroll-area min-h-0 flex-1 overflow-y-auto px-4 py-4">
      <div className="mx-auto grid min-w-0 max-w-472 gap-3">
        <PageHeader
          title="History"
          description={
            props.job
              ? props.job.company + " · " + props.job.title
              : "Review past calls, meeting notes and linked jobs."
          }
          actions={
            <Button size="sm" variant="outline" onClick={props.onCall}>
              {props.active
                ? "Return to call"
                : props.job
                  ? "Back to prep"
                  : "New call"}
            </Button>
          }
        />
        <HistoryList
          key={props.job?.id}
          job={props.job}
          historyVersion={props.historyVersion}
        />
      </div>
    </div>
  );
}

type HistoryProps = { historyVersion: number; job: LiveJobLink | null };
function HistoryList(props: HistoryProps) {
  const [filter, setFilter] = useState("");
  const history = useHistory(props, filter);
  const visible = history.sessions ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(null);

  if (!history.failed && !filter && !history.stale && !visible.length)
    return <EmptyHistory loading={!history.sessions} />;
  const selected =
    visible.find((session) => session.id === selectedId) ?? visible[0];

  return (
    <div className="grid items-start gap-3 md:grid-cols-[18rem_minmax(0,1fr)]">
      <div className="grid max-h-64 min-w-0 content-start gap-2 overflow-y-auto rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel) p-2 md:sticky md:top-0 md:max-h-[calc(100dvh-9rem)]">
        <div className="sticky top-0 bg-(--surface-panel)">
          <Search className="absolute left-3 top-2 size-4 text-muted-foreground" />
          <Input
            size="toolbar"
            className="pl-9"
            aria-label="Search calls"
            placeholder="Call, type, company or role"
            maxLength={400}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
        {history.failed ? (
          <Button variant="outline" onClick={() => void history.load(false)}>
            Retry loading calls
          </Button>
        ) : !visible.length ? (
          <p className="text-sm text-muted-foreground">No matching calls.</p>
        ) : null}
        <CallList
          visible={visible}
          selected={selected?.id}
          select={setSelectedId}
        />
        {history.more ? (
          <Button
            size="sm"
            variant="outline"
            disabled={history.disableMore}
            onClick={() => void history.load(true)}
          >
            Load older calls
          </Button>
        ) : null}
      </div>
      {selected ? (
        <SessionReview
          historyVersion={props.historyVersion}
          key={selected.id}
          sessionId={selected.id}
        />
      ) : null}
    </div>
  );
}

function CallList(props: {
  visible: readonly LiveSession[];
  selected: string | undefined;
  select: (id: string) => void;
}) {
  return (
    <ul className="grid min-w-0 content-start gap-1" aria-label="Calls">
      {props.visible.map((session) => (
        <li className="min-w-0" key={session.id}>
          <button
            type="button"
            aria-current={session.id === props.selected || undefined}
            className={cn(
              "grid w-full min-w-0 gap-1 focus-ring rounded-(--radius-small) px-3 py-2 text-left hover:bg-accent",
              session.id === props.selected &&
                "selected-bar bg-(--nav-active-surface)",
            )}
            onClick={() => props.select(session.id)}
          >
            <span className="truncate text-sm font-medium text-foreground">
              {session.title}
            </span>
            {session.interview && session.interview !== "general" ? (
              <span className="text-xs font-medium text-primary">
                {LIVE_INTERVIEWS[session.interview]}
              </span>
            ) : null}
            {session.job ? (
              <span className="truncate text-xs text-muted-foreground">
                {session.job.company} · {session.job.title}
              </span>
            ) : null}
            <span className="text-xs text-muted-foreground">
              {new Date(session.startedAt).toLocaleString(undefined, {
                month: "short",
                day: "numeric",
                year: "numeric",
                hour: "numeric",
                minute: "2-digit",
              })}{" "}
              · {STATUS_LABEL[session.status]} · {session.turnCount}{" "}
              {session.turnCount === 1 ? "answer" : "answers"}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function EmptyHistory({ loading }: { loading: boolean }) {
  if (loading)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading calls…
      </p>
    );

  return (
    <div className="grid justify-items-center gap-2 rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel) px-6 py-16 text-center">
      <History className="mb-1 size-6 text-primary" />
      <h2 className="text-base font-semibold">No calls yet</h2>
      <p className="text-sm text-foreground-soft">
        Your transcript, questions and notes will appear here after your first
        call.
      </p>
    </div>
  );
}
