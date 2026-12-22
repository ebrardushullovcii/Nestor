import {
  LIVE_CONTEXT_LIMIT,
  LIVE_TECHNICAL_INTERVIEWS,
} from "@nestor/contracts";
import { AudioLines } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { InterviewBrief } from "../prep/job-brief";
import { SentApplication } from "../prep/sent-application";
import { PrepTools } from "../prep/preparation-tools";
import { JoinMeeting } from "../schedule/meeting-place";
import { CallDetails } from "./call-details";
import { SetupAnswers, SetupAudio } from "./call-setup";
import { FirstCall } from "./first-call";
import { PrepBar } from "./prep-bar";
import { RoundHeader } from "./round-header";
import { usePrep, useStart, type FormProps } from "./use-call-setup";

type Call = ReturnType<typeof useStart>;

function PrepHeader({ workspace, call }: FormProps & { call: Call }) {
  const { draft, entry, nav } = workspace;
  return (
    <RoundHeader
      company={draft.job?.company}
      title={draft.title || draft.job?.title || "New call"}
    >
      <div className="flex shrink-0 items-center gap-2">
        <JoinMeeting place={entry?.place ?? null} />
        {!nav.active ? (
          <Button size="sm" onClick={call.start} pending={call.pending}>
            <AudioLines />
            Start call
          </Button>
        ) : null}
      </div>
    </RoundHeader>
  );
}

/** Audio and answers for the coming call, beside a linked job's details. */
function SetupPanel(props: FormProps & { call: Call; details: ReactNode }) {
  const { call, details, workspace } = props;
  if (workspace.nav.active)
    return details ? (
      <div className="border-b border-(--border-subtle) p-4">{details}</div>
    ) : null;
  return (
    <div className="grid shrink-0 items-start gap-3 border-b border-(--border-subtle) p-4 md:grid-cols-2">
      {details}
      <div className={details ? "grid gap-3" : "contents"}>
        {props.visible !== false && !call.pending ? (
          <SetupAudio {...props} save={call.save} />
        ) : null}
        <SetupAnswers
          {...props}
          status={answerStatus(props)}
          save={call.save}
        />
      </div>
    </div>
  );
}

/** Prep for one call, with or without a job, and the button that starts it. */
export function StartCallForm(props: FormProps) {
  const { draft, change, entry, history, nav } = props.workspace;
  const prep = usePrep(props);
  const call = useStart(props);
  const [setup, showSetup] = useState(false);
  const linked = !!draft.job;
  const error = call.error || (prep.failed && "Couldn’t load prep.");
  const details = (
    <CallDetails
      draft={draft}
      change={change}
      entry={entry}
      history={history}
    />
  );
  return (
    <div className="flex min-h-full min-w-0 flex-col min-[53rem]:h-full">
      <PrepHeader {...props} call={call} />
      <PrepBar {...props} setup={setup} showSetup={showSetup} />
      {error ? (
        <p role="alert" className="px-4 pt-3 text-sm text-destructive">
          {error}{" "}
          {!call.error ? (
            <Button variant="outline" size="sm" onClick={prep.retry}>
              Retry
            </Button>
          ) : null}
        </p>
      ) : null}
      {setup ? (
        <SetupPanel {...props} call={call} details={linked ? details : null} />
      ) : null}
      <div
        className={cn(
          "min-h-0 flex-1",
          linked
            ? "flex flex-col"
            : "grid content-start gap-4 p-4 min-[53rem]:grid-cols-2 min-[53rem]:content-stretch",
        )}
      >
        {linked ? null : details}
        {prep.brief ? (
          <InterviewBrief
            full
            context={prepContext(draft.title, draft.context)}
            hasNotes={!!draft.context.trim()}
            browse={nav.active}
            brief={prep.brief}
            ready={answerStatus(props).answer.ready}
            sent={<SentApplication jobId={prep.brief.facts.job.id} />}
            tools={
              nav.active ? null : (
                <PrepTools
                  workspace={props.workspace}
                  settings={props.settings}
                />
              )
            }
          />
        ) : null}
      </div>
      {call.asking ? (
        <FirstCall close={() => call.ask(false)} agree={call.run} />
      ) : null}
    </div>
  );
}

function prepContext(title: string, notes: string) {
  const named = `Call: ${title.trim()}\n${notes}`;
  return title.trim() && named.length <= LIVE_CONTEXT_LIMIT ? named : notes;
}

function answerStatus({ status, workspace }: FormProps) {
  const technical =
    LIVE_TECHNICAL_INTERVIEWS.includes(workspace.draft.interview) &&
    status.overrides?.technical;
  return technical ? { ...status, answer: technical } : status;
}
