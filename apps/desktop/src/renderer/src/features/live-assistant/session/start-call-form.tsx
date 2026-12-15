import { LIVE_TECHNICAL_INTERVIEWS } from "@nestor/contracts";
import type {
  LiveInterviewBrief,
  LiveStartSessionInput,
} from "@nestor/contracts";
import { ArrowRight, Play, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { PageHeader } from "@renderer/components/page-header";
import type { CallWorkspace } from "../state/use-call-workspace";
import { CallDetails } from "./call-details";
import { InterviewBrief } from "./job-brief";
import { type SaveSettings } from "../settings/setting-fields";
import { CallOverview, audioLabel } from "./call-overview";

import {
  steps,
  SetupSteps,
  SetupAudio,
  SetupAnswers,
  type SetupProps,
  type Step,
} from "./call-setup";

function SetupFooter(props: {
  next: Step | undefined;
  select: (step: Step) => void;
  acknowledged: boolean;
  pending: boolean;
  audio: string;
  start: () => void;
  error: string;
}) {
  const { next, acknowledged } = props;
  return (
    <footer className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 border-t border-(--surface-panel-border) bg-background py-3">
      <div className="flex min-w-0 flex-1 basis-72 items-start gap-2 text-(length:--text-small) leading-5 text-foreground-soft">
        <ShieldCheck className="mt-0.5 size-4 shrink-0 text-primary" />
        <div className="max-w-[70ch]">
          <span className="font-medium text-foreground">{props.audio}. </span>
          {acknowledged
            ? "Calls stay on this computer until you delete them."
            : "Transcription is local. Your AI provider receives recent transcript text, context and submitted images for answers. Calls stay here until deleted."}
          {props.error ? (
            <p role="alert" className="text-destructive">
              {props.error}
            </p>
          ) : null}
        </div>
      </div>
      <div className="ml-auto flex flex-wrap justify-end gap-2">
        {next ? (
          <Button
            type="button"
            variant="outline"
            disabled={props.pending}
            onClick={() => props.select(next)}
          >
            Continue to {next}
            <ArrowRight />
          </Button>
        ) : null}
        <Button type="button" pending={props.pending} onClick={props.start}>
          <Play />
          {acknowledged ? "Start call" : "Agree and start call"}
        </Button>
      </div>
    </footer>
  );
}

async function startCall(acknowledged: boolean, input: LiveStartSessionInput) {
  const bridge = window.nestor.liveAssistant;
  if (!acknowledged)
    await bridge.updateSettings({ acknowledgedAt: new Date().toISOString() });
  await bridge.startSession(input);
}

type FormProps = SetupProps & {
  workspace: CallWorkspace;
  visible?: boolean;
  brief?: LiveInterviewBrief | null | undefined;
};
function useSetup(props: FormProps) {
  const [step, setStep] = useState<Step>("Details");
  const [visited, setVisited] = useState<Step[]>([]);
  const { draft, change } = props.workspace;
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const jobId = draft.job?.id;
  const { interview } = draft;
  useEffect(() => {
    let current = true;
    void window.nestor.liveAssistant
      .prepare(
        jobId ? { action: "select", jobId, interview } : { action: "clear" },
      )
      .catch(() => {
        if (current && jobId)
          setError("Couldn’t load the selected job. Try linking it again.");
      });
    return () => {
      current = false;
    };
  }, [jobId, interview]);
  const brief =
    props.brief?.facts.job.id === jobId && props.brief?.interview === interview
      ? props.brief
      : null;
  const acknowledged = props.settings.acknowledgedAt !== null;
  const select = (next: Step) => {
    setVisited((old) => (old.includes(step) ? old : [...old, step]));
    setStep(next);
  };
  const save: SaveSettings = (patch) => {
    setError("");
    return window.nestor.liveAssistant
      .updateSettings(patch)
      .then(() => undefined)
      .catch(() => setError("Couldn’t save your call preferences."));
  };
  const start = () => {
    setError("");
    setPending(true);
    const { job, title, context, resume } = draft;
    void startCall(acknowledged, {
      title,
      context,
      jobId: job?.id,
      interview,
      includeResume: resume,
    }).catch((reason: unknown) => {
      setPending(false);
      setError(reason instanceof Error ? reason.message : String(reason));
    });
  };
  return {
    step,
    visited,
    select,
    draft,
    change,
    save,
    brief,
    jobId,
    acknowledged,
    pending,
    start,
    error,
  };
}
export function StartCallForm(props: FormProps) {
  const {
    step,
    visited,
    select,
    draft,
    change,
    save,
    brief,
    jobId,
    acknowledged,
    pending,
    start,
    error,
  } = useSetup(props);
  const answers = LIVE_TECHNICAL_INTERVIEWS.includes(draft.interview)
    ? props.status.overrides?.technical
    : null;
  const status = answers ? { ...props.status, answer: answers } : props.status;
  return (
    <div className="mx-auto flex min-h-full max-w-472 flex-col gap-3 px-4 pt-4">
      <PageHeader
        title="Start a call"
        description="Start with your saved preferences or review each step."
      />
      <SetupSteps current={step} visited={visited} select={select} />
      <div className="grid min-w-0 flex-1 content-start items-start gap-3 min-[53rem]:grid-cols-[minmax(0,1fr)_minmax(18rem,39%)]">
        <div className="grid min-w-0 gap-3">
          {step === "Details" ? (
            <CallDetails
              draft={draft}
              change={change}
              entry={props.workspace.entry}
              history={props.workspace.history}
            />
          ) : null}
          {step === "Audio" && props.visible !== false && !pending ? (
            <SetupAudio {...props} save={save} />
          ) : null}
          {step === "Answers" ? (
            <SetupAnswers {...props} status={status} save={save} />
          ) : null}
        </div>
        <div className="grid min-w-0 gap-3">
          {brief ? (
            <aside className="min-w-0 rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel) p-4">
              <InterviewBrief
                context={draft.context}
                key={jobId}
                brief={brief}
                ready={props.status.answer.ready}
              />
            </aside>
          ) : null}
          <CallOverview {...props} status={status} select={select} />
        </div>
      </div>
      <SetupFooter
        next={steps[steps.indexOf(step) + 1]}
        audio={audioLabel(props)}
        acknowledged={acknowledged}
        pending={pending}
        start={start}
        select={select}
        error={error}
      />
    </div>
  );
}
