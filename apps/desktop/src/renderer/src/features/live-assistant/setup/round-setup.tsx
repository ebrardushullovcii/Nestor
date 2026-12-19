import { PreparationTools } from "../prep/preparation-tools";
import type { LiveInterviewBrief } from "@nestor/contracts";
import { useState } from "react";
import { AudioLines, Settings2 } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { RoundHeader } from "./round-header";
import type { SaveSettings } from "../settings/setting-fields";
import type { CallWorkspace } from "../state/use-call-workspace";
import { CallDetails, CallType } from "./call-details";
import { SetupAudio, SetupAnswers, type SetupProps } from "./call-setup";
import { audioLabel } from "./call-overview";
import { InterviewBrief } from "../prep/job-brief";

type RoundProps = SetupProps & {
  workspace: CallWorkspace;
  brief: LiveInterviewBrief | null;
  visible?: boolean;
  pending: boolean;
  acknowledged: boolean;
  start: () => void;
  error: string;
  save: SaveSettings;
};

export function RoundSetup(props: RoundProps) {
  const { workspace, brief, pending } = props;
  const { draft, change, entry, nav } = workspace;
  const [details, setDetails] = useState(!!entry?.localKey);
  return (
    <div className="flex h-full min-w-0 flex-col">
      <RoundTitle workspace={workspace} />
      <div className="grid shrink-0 gap-2 border-b border-(--border-subtle) px-4 py-3">
        <RoundHeading {...props} />
        <div className="flex flex-wrap items-center gap-2">
          <CallType compact draft={draft} change={change} />
          <Button
            size="sm"
            variant="ghost"
            className="text-xs"
            aria-expanded={details}
            onClick={() => setDetails(!details)}
          >
            <Settings2 />
            {details ? "Close details" : "Call details"}
          </Button>
          <PreparationTools {...props} />
          {!nav.active ? (
            <Button
              size="sm"
              className="ml-auto text-xs font-semibold"
              onClick={props.start}
              pending={pending}
            >
              <AudioLines />
              {props.acknowledged ? "Start call" : "Agree and start call"}
            </Button>
          ) : null}
        </div>
        {!nav.active ? <CaptureNotice {...props} details={details} /> : null}
        {props.error ? (
          <p role="alert" className="text-sm text-destructive">
            {props.error}
          </p>
        ) : null}
      </div>
      {details ? <RoundDetails {...props} /> : null}
      {brief ? (
        <InterviewBrief
          full
          context={draft.context}
          browse={nav.active}
          brief={brief}
          ready={props.status.answer.ready}
        />
      ) : null}
    </div>
  );
}

function RoundTitle({ workspace }: { workspace: CallWorkspace }) {
  const { draft } = workspace;
  return (
    <RoundHeader
      company={draft.job?.company}
      title={draft.title || draft.job?.title || "Interview"}
    />
  );
}

function CaptureNotice(props: RoundProps & { details: boolean }) {
  if (props.acknowledged && !props.details) return null;
  return (
    <p className="text-xs text-muted-foreground">
      {props.acknowledged ? (
        "Calls stay on this computer until deleted."
      ) : (
        <>
          {audioLabel(props)} · Transcription is local. Your AI provider
          receives recent transcript text, context and submitted images for
          answers. Calls stay here until deleted.
        </>
      )}
    </p>
  );
}

function RoundHeading(props: RoundProps) {
  const { entry, draft, nav } = props.workspace;
  const { capture } = props.settings;
  const place = entry?.place;
  const capturedApp =
    !nav.active && props.status.transcription.ready && capture.systemAudio
      ? capture.application?.label
      : null;
  return (
    <p className="text-xs text-muted-foreground">
      {[
        draft.job?.title,
        entry?.dueAt
          ? new Date(entry.dueAt).toLocaleString(undefined, {
              dateStyle: "medium",
              timeStyle: "short",
            })
          : "Awaiting date",
        place !== capturedApp ? place : null,
        !nav.active && props.acknowledged ? audioLabel(props) : null,
      ]
        .filter(Boolean)
        .join(" · ")}
    </p>
  );
}

function RoundDetails(props: RoundProps) {
  const { workspace, visible, pending, save } = props;
  const { draft, change, entry, nav, history } = workspace;
  return (
    <div className="grid shrink-0 items-start gap-3 border-b border-(--border-subtle) p-4 md:grid-cols-2">
      <CallDetails
        draft={draft}
        change={change}
        entry={entry}
        history={history}
      />
      {!nav.active ? (
        <div className="grid gap-3">
          {visible && !pending ? <SetupAudio {...props} save={save} /> : null}
          <SetupAnswers {...props} save={save} />
        </div>
      ) : null}
    </div>
  );
}
