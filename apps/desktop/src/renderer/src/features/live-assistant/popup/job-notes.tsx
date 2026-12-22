import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { InterviewBrief } from "../prep/job-brief";
import { JOB_SECTIONS, type JobSection } from "../prep/job-sections";
import { CALL_TAB, CALL_TABS } from "../shell/call-styles";
import { useLiveValue } from "../state/live-store";

/** What waits on the answers while the notes are open. */
function useWaiting() {
  const newest = useLiveValue((view) => view.turns.at(-1)?.id);
  const questions = useLiveValue(
    (view) => view.suggestions.filter(({ passed }) => !passed).length,
  );
  const [seen] = useState(newest);
  if (questions) return "New question";
  return newest === seen ? null : "New answer";
}

/** The job's brief, company and other roles, in place of the answers until closed. */
export function JobNotes(props: { context: string; close: () => void }) {
  const [section, select] = useState<JobSection>("role");
  const brief = useLiveValue((view) => view.brief);
  const ready = useLiveValue((view) => view.status.answer.ready);
  const waiting = useWaiting();
  return (
    <section
      aria-label="Job notes"
      className="flex min-h-0 flex-1 flex-col gap-2"
    >
      <Button
        autoFocus
        type="button"
        size="xs"
        variant={waiting ? "primary" : "secondary"}
        className="self-start"
        onClick={props.close}
      >
        <ArrowLeft />
        {waiting ?? "Back to answers"}
      </Button>
      {brief ? (
        <>
          <SegmentedControl
            variant="tabs"
            label="Job notes"
            value={section}
            className={CALL_TABS + " px-0"}
            segmentClassName={CALL_TAB}
            onValueChange={select}
            options={JOB_SECTIONS}
          />
          <div className="-mr-2 min-h-0 flex-1 overflow-y-auto">
            <InterviewBrief
              context={props.context}
              panel={section}
              brief={brief}
              ready={!!ready}
            />
          </div>
        </>
      ) : (
        <p className="text-(length:--text-small) text-foreground-soft">
          Loading the job notes…
        </p>
      )}
    </section>
  );
}
