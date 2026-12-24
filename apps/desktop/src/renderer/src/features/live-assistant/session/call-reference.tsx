import { type ReactNode, useState } from "react";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import type { LiveInterviewBrief } from "@nestor/contracts";
import { InterviewBrief } from "../prep/job-brief";
import { JOB_SECTIONS, type JobSection } from "../prep/job-sections";
import { CALL_TAB, CALL_TABS } from "../shell/call-styles";

type Section = "live" | JobSection;
const SECTIONS: { value: Section; label: string; ariaLabel?: string }[] = [
  { value: "live", label: "Transcript" },
  ...JOB_SECTIONS,
];

/** The transcript, and beside it the job's brief when the call has a job. */
export function CallReference(props: {
  brief: LiveInterviewBrief | null | undefined;
  context: string;
  ready: boolean;
  /** Nothing is being heard, so the brief is the more useful side to open on. */
  quiet: boolean;
  children: ReactNode;
}) {
  const { brief, context, ready, children, quiet } = props;
  const [selected, select] = useState<Section>();
  const section = selected ?? (quiet ? "role" : "live");
  if (!brief?.facts.job.id) return children;
  return (
    <>
      <SegmentedControl
        variant="tabs"
        label="Call view"
        value={section}
        className={CALL_TABS + " gap-4 px-4"}
        segmentClassName={CALL_TAB}
        onValueChange={select}
        options={SECTIONS}
      />
      {section === "live" ? (
        children
      ) : (
        <div
          className="min-h-0 flex-1 overflow-y-auto p-4"
          // Someone who started using the brief stays on it when speech starts.
          onFocusCapture={() => select(section)}
        >
          <InterviewBrief
            context={context}
            panel={section}
            brief={brief}
            ready={ready}
          />
        </div>
      )}
    </>
  );
}
