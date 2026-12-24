import { useEffect, useState } from "react";
import type { LiveSession } from "@nestor/contracts";
import { LIVE_INTERVIEWS, LIVE_NO_JOB } from "@nestor/contracts";
import { Dialog } from "@renderer/components/ui/dialog";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import type { LiveViewState } from "../state/apply-live-event";
import type { CallWorkspace } from "../state/use-call-workspace";
import { SavedCalls } from "../sidebar/past-calls";
import { SessionReview } from "../review/session-review";
import { InterviewBrief, PrepArea } from "../prep/job-brief";
import { LinkCall } from "../prep/link-call";
import { UsedInCall } from "../prep/used-in-call";
import { UsedLine } from "../prep/used-line";
import { answerRoute } from "../settings/answer-route";
import { SentApplication } from "../prep/sent-application";
import { LiveCallView } from "./live-call-view";
import { RoundHeader } from "../setup/round-header";
import { StartCallForm } from "../setup/start-call-form";

type Props = {
  view: LiveViewState;
  rail: boolean;
  workspace: CallWorkspace;
};
export function CallScreens(props: Props) {
  const { view, workspace } = props;
  const { tab, nav, past, history, reviewed, preparing } = workspace;
  const current =
    tab === "review" ? reviewed : tab === "call" ? view.session : null;
  const live = tab === "call" && !preparing;
  return (
    <>
      {current ? <RoundSwitch workspace={workspace} current={current} /> : null}
      {current && preparing ? (
        <SessionPrep
          key={current.id}
          current={current}
          view={view}
          linked={workspace.relinked}
        />
      ) : null}
      {view.session ? (
        <div
          hidden={!live}
          data-scroll-gutter="none"
          className="min-h-0 flex-1 overflow-y-auto scroll-edge-shadow [--scroll-edge-inset:0px]"
        >
          <LiveCallView
            key={view.session.id}
            visible={live}
            rail={props.rail}
            view={view}
          />
        </div>
      ) : null}
      <SetupScreen {...props} />
      {tab === "review" && reviewed ? (
        <div
          hidden={preparing}
          data-review-pane
          className="min-h-0 flex-1 overflow-y-auto scroll-edge-shadow [--scroll-edge-inset:0px]"
        >
          <SessionReview
            key={reviewed.id}
            sessionId={reviewed.id}
            workspace={workspace}
          />
        </div>
      ) : null}
      {past ? (
        <Dialog
          title={past.company + " · Past calls"}
          open
          onClose={() => history(null)}
        >
          <SavedCalls nav={nav} job={past} />
        </Dialog>
      ) : null}
    </>
  );
}

function RoundSwitch({
  workspace,
  current,
}: {
  workspace: CallWorkspace;
  current: LiveSession;
}) {
  const { preparing, prepare, tab } = workspace;
  const label = tab === "review" ? "Review" : "Live";
  return (
    <RoundHeader company={current.job?.company} title={current.title}>
      <SegmentedControl
        label="Interview views"
        className="shrink-0"
        value={preparing ? "prep" : "session"}
        onValueChange={(value) => prepare(value === "prep")}
        options={[
          { value: "prep", label: "Prep" },
          { value: "session", label },
        ]}
      />
    </RoundHeader>
  );
}

function SessionPrep({
  current,
  view,
  linked,
}: {
  current: LiveSession;
  view: LiveViewState;
  /** A saved call got another job. */
  linked: (session: LiveSession) => void;
}) {
  const { id, job, context, interview = "general" } = current;
  const [failed, setFailed] = useState(false);
  const own = current.id === view.session?.id;
  const browse = !!view.session && !own;
  const brief = browse ? view.browsing : view.brief;
  useEffect(() => {
    if (own) return;
    void window.nestor.liveAssistant
      .prepare({
        action: "select",
        jobId: job?.id ?? LIVE_NO_JOB,
        ...(job ? {} : { sessionId: id }),
        interview,
        browse,
      })
      .then(
        () => setFailed(false),
        () => setFailed(true),
      );
  }, [own, id, job, interview, browse]);
  return (
    <section
      data-scroll-gutter="none"
      className="flex min-h-0 flex-1 flex-col overflow-auto"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-(--border-subtle) px-4 py-2 text-(length:--text-small) text-foreground-soft">
        {LIVE_INTERVIEWS[interview]}
        <LinkCall session={current} linked={own ? undefined : linked} />
      </div>
      {context ? (
        <p className="px-4 pb-2 whitespace-pre-line text-sm [overflow-wrap:anywhere]">
          {context}
        </p>
      ) : null}
      {failed ? (
        <p role="alert" className="px-4 py-3 text-sm leading-6">
          Couldn’t open this job. If it was deleted, link another one or remove
          the link.
        </p>
      ) : null}
      {brief && matchesRound(brief, current) ? (
        <PrepArea linked={!!job}>
          <InterviewBrief
            brief={brief}
            context={context}
            ready={answerRoute(view.status, interview).ready}
            browse={browse}
            {...(own
              ? {
                  uses: <UsedInCall Chips={UsedLine} />,
                  sources: view.answerContext ?? undefined,
                }
              : {})}
            sent={<SentApplication jobId={brief.facts.job.id} />}
          />
        </PrepArea>
      ) : null}
    </section>
  );
}

function SetupScreen({ view, workspace }: Props) {
  const { tab, settingsOpen } = workspace;
  const active = !!view.session;
  const visible = tab === "prep" || (!active && tab === "call");
  if (active && !visible) return null;
  return (
    <div hidden={!visible} className="flex min-h-0 flex-1 flex-col">
      <StartCallForm
        key={workspace.key}
        workspace={workspace}
        visible={visible && !settingsOpen}
        brief={active ? view.browsing : view.brief}
        settings={view.settings}
        status={view.status}
      />
    </div>
  );
}

function matchesRound(
  brief: NonNullable<LiveViewState["brief"]>,
  current: LiveSession,
) {
  return (
    brief.facts.job.id === (current.job?.id ?? LIVE_NO_JOB) &&
    (!!current.job || brief.sessionId === current.id) &&
    brief.interview === (current.interview ?? "general")
  );
}
