import { PreparationTools } from "../prep/preparation-tools";
import { LIVE_TECHNICAL_INTERVIEWS } from "@nestor/contracts";
import type {
  LiveInterviewBrief,
  LiveStartSessionInput,
} from "@nestor/contracts";
import { SetupFooter } from "./setup-footer";
import { useEffect, useState } from "react";

import { SetupHeader } from "./setup-footer";
import type { CallWorkspace } from "../state/use-call-workspace";
import { RoundSetup } from "./round-setup";
import { CallDetails } from "./call-details";
import { InterviewBrief } from "../prep/job-brief";
import { type SaveSettings } from "../settings/setting-fields";
import { CallOverview, audioLabel } from "./call-overview";

import {
  steps,
  SetupAudio,
  SetupAnswers,
  type SetupProps,
  type Step,
} from "./call-setup";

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
  const browse = props.workspace.nav.active;
  useEffect(() => {
    if (props.visible === false || (browse && !jobId)) return;
    let current = true;
    void window.nestor.liveAssistant
      .prepare(
        jobId
          ? {
              action: "select",
              jobId,
              interview,
              ...(browse ? { browse: true } : {}),
            }
          : { action: "clear" },
      )
      .catch(() => {
        if (current && jobId)
          setError("Couldn’t load the selected job. Try linking it again.");
      });
    return () => {
      current = false;
    };
  }, [jobId, interview, browse, props.visible]);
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
    void startCall(acknowledged, callInput(props.workspace)).catch(
      (reason: unknown) => {
        setPending(false);
        setError(reason instanceof Error ? reason.message : String(reason));
      },
    );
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
  const setup = useSetup(props);
  if (props.workspace.entry) return <RoundSetup {...props} {...setup} />;
  return <Unscheduled {...props} setup={setup} />;
}
function Unscheduled(
  props: FormProps & { setup: ReturnType<typeof useSetup> },
) {
  const { setup } = props;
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
  } = setup;
  const status = answerStatus(props, draft);
  return (
    <div className="mx-auto flex min-h-full max-w-472 flex-col gap-3 px-4 pt-4">
      <SetupHeader
        draft={draft}
        active={props.workspace.nav.active}
        step={step}
        visited={visited}
        select={select}
      />
      <PreparationTools {...props} />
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
                browse={props.workspace.nav.active}
                brief={brief}
                ready={props.status.answer.ready}
              />
            </aside>
          ) : null}
          {!props.workspace.nav.active ? (
            <CallOverview {...props} status={status} select={select} />
          ) : null}
        </div>
      </div>
      {!props.workspace.nav.active ? (
        <SetupFooter
          next={steps[steps.indexOf(step) + 1]}
          audio={audioLabel(props)}
          acknowledged={acknowledged}
          pending={pending}
          start={start}
          select={select}
          error={error}
        />
      ) : error ? (
        <p role="alert">{error}</p>
      ) : null}
    </div>
  );
}

function answerStatus(props: FormProps, draft: CallWorkspace["draft"]) {
  const answers = LIVE_TECHNICAL_INTERVIEWS.includes(draft.interview)
    ? props.status.overrides?.technical
    : null;
  const status = answers ? { ...props.status, answer: answers } : props.status;
  return status;
}

function callInput({ draft, key }: CallWorkspace): LiveStartSessionInput {
  return {
    title: draft.title,
    context: draft.context,
    jobId: draft.job?.id,
    interview: draft.interview,
    includeResume: draft.resume,
    includePosting: draft.posting,
    includePrep: draft.prep,
    includeSummaries: draft.summaries,
    ...(key ? { roundKey: key } : {}),
  };
}
