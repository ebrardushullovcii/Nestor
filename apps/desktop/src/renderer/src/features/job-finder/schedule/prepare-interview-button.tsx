import { LiveInterviewKey, type LiveInterviewEntry } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { useToast } from "@renderer/components/ui/toast";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";

function roundHref(entry: Pick<LiveInterviewEntry, "job" | "eventId">) {
  return "/live-assistant?round=" + encodeURIComponent(LiveInterviewKey(entry));
}

export function PrepareInterviewButton({
  entry,
  label,
}: {
  entry: Pick<LiveInterviewEntry, "job"> & { eventId: number };
  label: string;
}) {
  return (
    <Button asChild size="sm" variant="ghost">
      <Link
        to={roundHref(entry)}
        aria-label={`Prepare for ${label} in Live Assistant`}
        title="Open interview prep in Live Assistant"
        data-schedule-prepare={entry.eventId}
      >
        Prepare
      </Link>
    </Button>
  );
}

export function PrepareUndatedInterviewButton({
  jobId,
  label,
}: {
  jobId: number;
  label: string;
}) {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [pending, setPending] = useState(false);
  const prepare = async () => {
    setPending(true);
    try {
      // Needs a date is grouped by job. The waiting entry can already have
      // an event ID if a round was added without a time in Applications.
      const rounds = await window.nestor.liveAssistant.listInterviews();
      const round = rounds.find(
        (entry) => entry.job.id === jobId && !entry.done && !entry.dueAt,
      );
      if (!round) {
        showToast({
          title: "This interview is no longer waiting for a date",
          tone: "warning",
        });
        return;
      }
      await navigate(roundHref(round));
    } catch {
      showToast({ title: "Couldn’t open interview prep", tone: "warning" });
    } finally {
      setPending(false);
    }
  };
  return (
    <Button
      // Same edge and text size as Set date above it.
      className="px-1.5 text-(length:--text-small)"
      size="xs"
      variant="ghost"
      pending={pending}
      onClick={() => void prepare()}
      aria-label={`Prepare for ${label} in Live Assistant`}
      title="Open interview prep in Live Assistant"
      data-schedule-prepare-undated={jobId}
    >
      Prepare
    </Button>
  );
}
