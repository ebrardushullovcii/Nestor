import type { LiveSessionRecord } from "@nestor/contracts";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { useAttempt, Problem } from "../shell/attempt";
import { CALL_TAB, CALL_TABS } from "../shell/call-styles";
import { LoadingNote } from "../shell/loading-note";
import type { CallWorkspace } from "../state/use-call-workspace";
import { CallReview } from "./call-review";
import { Conversation } from "./conversation";
import { scrollPane } from "./question-in-view";
import { ReviewActions } from "./review-actions";
import { ReviewHeader } from "./review-header";
import { useReview } from "./use-history";

const TABS = ["Write-up", "Conversation"] as const;
type Tab = (typeof TABS)[number];

interface ReviewProps {
  sessionId: string;
  workspace: CallWorkspace;
}

/** One past call: how it went, and the conversation itself. */
export function SessionReview({ sessionId, workspace }: ReviewProps) {
  const { nav } = workspace;
  const { record, error, reload } = useReview(sessionId, nav.historyVersion);
  if (!record) return <LoadingCall error={error} reload={reload} />;
  return (
    <article
      className="@container/review grid min-w-0 content-start gap-2 pt-3 pr-2 pb-8 pl-4 [overflow-wrap:anywhere]"
      aria-label={record.session.title}
    >
      <ReviewHeader session={record.session} onLink={workspace.relinked} />
      <Problem text={error ?? ""} />
      <ReviewTabs record={record} reload={reload} workspace={workspace} />
    </article>
  );
}

/** Each tab opens where it was left. */
function useTab() {
  const top = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<Tab>("Write-up");
  const left = useRef<Record<Tab, number>>({ "Write-up": 0, Conversation: 0 });
  const [line, openAt] = useState<string | null>(null);
  const select = useCallback(
    (next: Tab, at: string | null = null) => {
      left.current[tab] = scrollPane(top.current)?.scrollTop ?? 0;
      openAt(at);
      setTab(next);
    },
    [tab],
  );
  useLayoutEffect(() => {
    const pane = scrollPane(top.current);
    if (pane) pane.scrollTop = left.current[tab];
  }, [tab]);
  return { top, tab, select, line };
}

function ReviewTabs(props: {
  record: LiveSessionRecord;
  reload: () => void;
  workspace: CallWorkspace;
}) {
  const { record, reload, workspace } = props;
  const { top, tab, select, line } = useTab();
  const { attempt, problem } = useAttempt();
  return (
    <div ref={top} className="grid min-w-0 gap-5">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 border-b border-(--border-subtle)">
        <SegmentedControl
          label="Review sections"
          value={tab}
          onValueChange={(next) => select(next)}
          variant="tabs"
          className={`${CALL_TABS} w-auto border-b-0 px-0`}
          segmentClassName={CALL_TAB}
          options={TABS.map((value) => ({ value, label: value }))}
        />
        <ReviewActions
          sessionId={record.session.id}
          run={(action) => void attempt(action)}
          onDelete={() => workspace.select("interviews")}
        />
        <Problem text={problem} />
      </div>
      {/* Kept mounted, so an unsaved draft survives a look at the conversation. */}
      <div hidden={tab !== "Write-up"}>
        <CallReview
          record={record}
          nav={workspace.nav}
          reload={reload}
          openLine={(lineId) => select("Conversation", lineId)}
        />
      </div>
      {tab === "Conversation" ? (
        <Conversation record={record} openAt={line} />
      ) : null}
    </div>
  );
}

function LoadingCall(props: { error: string | null; reload: () => void }) {
  if (!props.error)
    return (
      <LoadingNote className="p-4 text-sm text-muted-foreground">
        Loading call…
      </LoadingNote>
    );
  return (
    <div role="alert" className="flex items-center gap-2 p-4 text-sm">
      {props.error}
      <Button size="sm" variant="soft" onClick={props.reload}>
        Retry
      </Button>
    </div>
  );
}
