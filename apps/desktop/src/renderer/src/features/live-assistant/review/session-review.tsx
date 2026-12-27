import {
  type LiveSessionRecord,
  LIVE_INTERVIEWS,
  type LiveSession,
} from "@nestor/contracts";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Download, Ellipsis, Trash2 } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { Button } from "@renderer/components/ui/button";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { formatDateTime } from "@renderer/lib/format-date";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { useAttempt, Problem } from "../shared/attempt";
import { CALL_TAB, CALL_TABS } from "../shared/call-tabs";
import { LoadingNote } from "../shared/loading-note";
import type { CallWorkspace } from "../workspace/use-call-workspace";
import { CallReview } from "./call-review";
import { Conversation } from "./conversation";
import { scrollPane } from "./question-in-view";
import { useReview } from "./use-history";
import { LinkCall } from "../prep/link-call";
import { SureDialog } from "../shared/delete-button";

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

/** How long it was. Of a call that was cut off nobody knows. */
function length({ startedAt, endedAt, status }: LiveSession) {
  if (!endedAt || status === "interrupted") return "";
  const minutes = (Date.parse(endedAt) - Date.parse(startedAt)) / 60_000;
  return minutes < 1 ? "" : `${Math.round(minutes)} min`;
}

/** In one line: what kind of call, when, how long, and for which job. */
function ReviewHeader(props: {
  session: LiveSession;
  onLink: (session: LiveSession) => void;
}) {
  const { session } = props;
  const facts = [
    LIVE_INTERVIEWS[session.interview ?? "general"],
    formatDateTime(session.startedAt),
    length(session),
  ];
  return (
    // The dot stands before the job, and is cut off where the job starts a line.
    <header className="flex min-h-8 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 overflow-clip [overflow-clip-margin:4px]">
      <p className="text-(length:--text-small) text-foreground-soft tabular-nums">
        {facts.filter(Boolean).join(" · ")}
      </p>
      {session.endedAt ? (
        <div
          className={cn(
            "relative min-w-0",
            session.job &&
              "before:absolute before:top-0.5 before:-left-2 before:text-(length:--text-small) before:leading-5 before:text-foreground-soft before:content-['·']",
          )}
        >
          <LinkCall titled session={session} linked={props.onLink} />
        </div>
      ) : null}
    </header>
  );
}

function download(file: {
  fileName: string;
  mimeType: string;
  content: string;
}) {
  const url = URL.createObjectURL(
    new Blob([file.content], { type: file.mimeType }),
  );
  const link = Object.assign(document.createElement("a"), {
    href: url,
    download: file.fileName,
  });
  link.click();
  URL.revokeObjectURL(url);
}

function MenuItem(props: { act: () => void; children: ReactNode }) {
  return (
    <DropdownMenu.Item
      onSelect={props.act}
      className="flex h-8 cursor-default items-center gap-2 rounded-(--radius-small) px-2 text-(length:--text-small) outline-none data-highlighted:bg-accent [&>svg]:size-4 [&>svg]:text-muted-foreground"
    >
      {props.children}
    </DropdownMenu.Item>
  );
}

/** What few people need, and what can't be taken back. */
function MoreActions(props: { exportJson: () => void; askDelete: () => void }) {
  return (
    <DropdownMenu.Root modal={false}>
      <HintTip content="More">
        <DropdownMenu.Trigger asChild>
          <Button size="icon-sm" variant="soft" aria-label="More">
            <Ellipsis />
          </Button>
        </DropdownMenu.Trigger>
      </HintTip>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className={cn(POPOVER_SURFACE_CLASS, "static min-w-48 p-1")}
        >
          <MenuItem act={props.exportJson}>
            <Download /> Export JSON
          </MenuItem>
          <MenuItem act={props.askDelete}>
            <Trash2 /> Delete call…
          </MenuItem>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** Export it as a file, or delete it. */
function ReviewActions(props: {
  sessionId: string;
  onDelete: () => void;
  run: (action: () => Promise<unknown>) => void;
}) {
  const { run } = props;
  const [sure, ask] = useState(false);
  const exportAs = (format: "markdown" | "json") =>
    run(() =>
      window.nestor.liveAssistant
        .exportSession({ sessionId: props.sessionId, format })
        .then(download),
    );
  return (
    <div className="flex flex-wrap gap-2">
      <HintTip content="The whole call as text">
        <Button size="sm" variant="soft" onClick={() => exportAs("markdown")}>
          <Download /> Export text
        </Button>
      </HintTip>
      <MoreActions
        exportJson={() => exportAs("json")}
        askDelete={() => ask(true)}
      />
      <SureDialog
        title="Delete this call?"
        description="This deletes its transcript, answers, notes and pictures for good."
        sure="Delete call"
        open={sure}
        show={ask}
        act={() =>
          run(() =>
            window.nestor.liveAssistant
              .deleteSession(props.sessionId)
              .then(props.onDelete),
          )
        }
      />
    </div>
  );
}
