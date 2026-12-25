import { type ReactNode, useState } from "react";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import type { LiveInterviewBrief } from "@nestor/contracts";
import { JobPanel } from "../prep/job-brief";
import { CALL_TAB, CALL_TABS } from "../shell/call-styles";

type Section = "live" | "job";
const SECTIONS: { value: Section; label: string }[] = [
  { value: "live", label: "Transcript" },
  { value: "job", label: "The job" },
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
  const section = selected ?? (quiet ? "job" : "live");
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
          className="min-h-0 flex-1 overflow-y-auto p-4 scroll-edge-shadow [--scroll-edge-inset:1rem]"
          // Someone who started using the brief stays on it when speech starts.
          onFocusCapture={() => select(section)}
        >
          <JobPanel context={context} brief={brief} ready={ready} />
        </div>
      )}
    </>
  );
}
