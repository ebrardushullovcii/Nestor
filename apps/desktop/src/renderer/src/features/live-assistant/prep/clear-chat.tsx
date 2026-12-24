import type { LiveInterviewBrief, LivePrepare } from "@nestor/contracts";
import { DeleteButton } from "../shell/delete-button";

export function ClearChat({
  brief,
  run,
}: {
  brief: LiveInterviewBrief;
  run: (input: LivePrepare) => void;
}) {
  return (
    <DeleteButton
      className="ml-auto"
      disabled={!!brief.generating}
      title="Clear this prep chat?"
      description="This deletes these questions and answers. Your calls and notes stay."
      sure="Delete chat"
      act={() =>
        run({
          action: "clearChat",
          jobId: brief.facts.job.id,
          interview: brief.interview,
        })
      }
    >
      Clear chat
    </DeleteButton>
  );
}
