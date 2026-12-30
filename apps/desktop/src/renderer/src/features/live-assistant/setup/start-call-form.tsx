import {
  LIVE_CONTEXT_LIMIT,
  LiveSourcesSchema,
  type LiveInterviewBrief,
} from "@nestor/contracts";
import { Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { InterviewBrief, PrepArea } from "../prep/job-brief";
import { useSetupNeeded } from "../readiness/setup-needed";
import { SentApplication } from "../prep/sent-application";
import { PracticeTool } from "../prep/practice-round";
import { UsedBeforeCall } from "../prep/used-line";
import { OpenMeeting } from "../schedule/meeting-place";
import { DeleteButton } from "../shared/delete-button";
import { CallDetails } from "./call-details";
import { SetupAnswers, SetupAudio } from "./audio-and-answers";
import { SpeechQuestion } from "./speech-question";
import { AudioConsent } from "./audio-consent";
import { FirstCall } from "./first-call";
import { PrepBar } from "./prep-bar";
import { RoundHeader } from "./round-header";
import { StartButton } from "./start-button";
import { usePrep, useStart, type FormProps } from "./use-start-call";

type Call = ReturnType<typeof useStart>;

function PrepHeader({ workspace, call }: FormProps & { call: Call }) {
  const { draft, entry, nav, removeRound } = workspace;
  const added = entry?.localKey;
  const needed = useSetupNeeded(draft.interview);
  return (
    <RoundHeader
      company={draft.job?.company}
      // Without a round, the line below names the job.
      title={draft.title || entry?.job.title || "New call"}
    >
      <div className="flex shrink-0 items-center gap-2">
        {added ? (
          <DeleteButton
            title="Remove this round?"
            description="Its settings and notes are deleted too."
            sure="Remove round"
            act={() => removeRound(added)}
          >
            <Trash2 /> Remove round
          </DeleteButton>
        ) : null}
        <OpenMeeting place={entry?.place ?? null} />
        {!nav.active ? (
          <StartButton
            needed={needed}
            start={call.start}
            pending={call.pending}
          />
        ) : null}
      </div>
    </RoundHeader>
  );
}

/** What they agree to or choose before the call starts. */
function BeforeCall({ settings, call }: FormProps & { call: Call }) {
  const { ownSpeech } = settings;
  const close = () => call.ask(false);
  return typeof ownSpeech === "object" ? (
    <SpeechQuestion
      earlier={ownSpeech}
      close={close}
      notNow={() => call.run()}
      answer={(send) => call.run({ ownSpeech: send })}
    />
  ) : (
    <FirstCall
      ownSpeech={ownSpeech}
      settings={settings}
      save={call.save}
      close={close}
      agree={() => call.run({ acknowledgedAt: new Date().toISOString() })}
    />
  );
}

/** Audio and answers for the coming call, beside a linked job's details. */
function SetupPanel(props: FormProps & { call: Call; details: ReactNode }) {
  const { call, details, workspace } = props;
  if (workspace.nav.active)
    return details ? (
      <div className="border-b border-(--border-subtle) p-4 pr-[calc(1rem-var(--lane,0px))]">
        {details}
      </div>
    ) : null;
  return (
    <div className="grid shrink-0 items-start gap-3 border-b border-(--border-subtle) p-4 pr-[calc(1rem-var(--lane,0px))] md:grid-cols-2">
      {details}
      <div className={details ? "grid gap-3" : "contents"}>
        {props.visible !== false && !call.pending && !workspace.settingsOpen ? (
          <SetupAudio {...props} save={call.save} />
        ) : null}
        <SetupAnswers
          settings={props.settings}
          save={call.save}
          interview={workspace.draft.interview}
        />
      </div>
    </div>
  );
}

/** The prep chat, what it and the call may use, and what is known about the job. */
function CallBrief(props: FormProps & { brief: LiveInterviewBrief }) {
  const { brief, status } = props;
  const { draft, change, nav } = props.workspace;
  return (
    <InterviewBrief
      context={prepContext(draft.title, draft.context)}
      hasNotes={!!draft.context.trim()}
      browse={nav.active}
      brief={brief}
      ready={status.answer.ready}
      sent={<SentApplication jobId={brief.facts.job.id} />}
      uses={
        <UsedBeforeCall
          jobId={draft.job?.id ?? null}
          value={draft}
          change={change}
        />
      }
      sources={LiveSourcesSchema.parse(draft)}
      tools={
        nav.active ? null : (
          <PracticeTool
            ready={(status.practice ?? status.answer).ready}
            draft={draft}
          />
        )
      }
    />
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
      historyVersion={nav.historyVersion}
    />
  );
  return (
    <>
      {/* Above what scrolls, so a scrollbar never moves their buttons. */}
      <PrepHeader {...props} call={call} />
      <PrepBar {...props} setup={setup} showSetup={showSetup} />
      <div
        data-scroll-gutter="none"
        className="min-h-0 flex-1 overflow-y-auto [container-type:scroll-state]"
      >
        {/* The scrollbar takes its lane from the space at the end, so what is below ends where the buttons above do. */}
        <div className="[@container_scroll-state(scrollable:y)]:[--lane:0.5rem] flex min-h-full min-w-0 flex-col min-[53rem]:h-full">
          {error ? (
            <p
              role="alert"
              className="pt-3 pr-[calc(1rem-var(--lane,0px))] pl-4 text-sm text-destructive"
            >
              {error}{" "}
              {!call.error ? (
                <Button variant="soft" size="sm" onClick={prep.retry}>
                  Retry
                </Button>
              ) : null}
            </p>
          ) : null}
          {setup ? (
            <SetupPanel
              {...props}
              call={call}
              details={linked ? details : null}
            />
          ) : null}
          <PrepArea linked={linked}>
            {linked ? null : details}
            {prep.brief ? <CallBrief {...props} brief={prep.brief} /> : null}
          </PrepArea>
        </div>
      </div>
      {call.askingVoice ? <AudioConsent {...props} call={call} /> : null}
      {call.asking ? <BeforeCall {...props} call={call} /> : null}
    </>
  );
}

function prepContext(title: string, notes: string) {
  const named = `Call: ${title.trim()}\n${notes}`;
  return title.trim() && named.length <= LIVE_CONTEXT_LIMIT ? named : notes;
}
