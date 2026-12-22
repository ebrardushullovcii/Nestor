import type { LiveScreenshotFix, LiveSightProblem } from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { WindowList } from "./window-list";

const LABEL: Record<LiveScreenshotFix, string> = {
  reconnect: "Reconnect",
  "choose-source": "Choose meeting",
  "whole-tab": "Use the whole tab",
};

/** Why there is no picture, and the one button that helps, right beside it. */
export function SightFix({
  problem,
  wholeTab,
  fixed,
}: {
  problem: LiveSightProblem;
  /** Sends the whole tab once, where "Send only the shared screen" found no edges. */
  wholeTab?: () => Promise<void>;
  /** Tries the picture again after the meeting is back. */
  fixed?: () => void;
}) {
  const [choosing, choose] = useState(false);
  const [busy, setBusy] = useState(false);
  const { message, fix } = problem;
  const run = (action: Promise<void>, then?: () => void) => {
    setBusy(true);
    // A refusal comes back as the next status, in this same place.
    void action.then(then, () => undefined).finally(() => setBusy(false));
  };
  const act = () => {
    if (fix === "choose-source") choose(true);
    else if (fix === "reconnect")
      run(window.nestor.liveAssistant.meetingTab("connect"), fixed);
    else if (wholeTab) run(wholeTab());
  };
  if (choosing)
    return (
      <WindowList
        close={() => {
          choose(false);
          fixed?.();
        }}
      />
    );
  const offered = fix && (fix !== "whole-tab" || wholeTab);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-foreground-soft">
      <p role="status" className="min-w-0 flex-1 basis-40 text-xs">
        {message}
      </p>
      {offered ? (
        <Button
          type="button"
          size="xs"
          variant="secondary"
          pending={busy}
          onClick={act}
        >
          {LABEL[fix]}
        </Button>
      ) : null}
    </div>
  );
}
