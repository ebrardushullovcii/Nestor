import type { LiveInterviewBrief, LivePrepare } from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";

export function ClearChat({
  brief,
  run,
}: {
  brief: LiveInterviewBrief;
  run: (input: LivePrepare) => void;
}) {
  const [open, setOpen] = useState(false);
  const clear = () => {
    run({
      action: "clearChat",
      jobId: brief.facts.job.id,
      interview: brief.interview,
    });
    setOpen(false);
  };
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        className="ml-auto"
        disabled={!!brief.generating}
        onClick={() => setOpen(true)}
      >
        Clear chat
      </Button>
      <Dialog
        title="Clear this prep chat?"
        description="This deletes these questions and answers. Your calls and notes stay."
        open={open}
        size="sm"
        onClose={() => setOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={clear}>
              Delete chat
            </Button>
          </>
        }
      />
    </>
  );
}
