import { ArrowRight, Play, ShieldCheck } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import type { Step } from "./call-setup";
export function SetupFooter(props: {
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

import { PageHeader } from "@renderer/components/page-header";
import { SetupSteps } from "./call-setup";
import type { Draft } from "./call-details";
export function SetupHeader({
  draft,
  active,
  step,
  visited,
  select,
}: {
  draft: Draft;
  active: boolean;
  step: Step;
  visited: Step[];
  select: (step: Step) => void;
}) {
  return (
    <>
      <PageHeader
        title={draft.job ? draft.title || draft.job.title : "Start a call"}
        description={
          draft.job
            ? [draft.job.company, draft.job.title].join(" · ")
            : "Start with your saved preferences or review each step."
        }
      />
      {!active ? (
        <SetupSteps current={step} visited={visited} select={select} />
      ) : null}
    </>
  );
}
