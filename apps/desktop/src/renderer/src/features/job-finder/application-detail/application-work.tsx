import { SentReview } from "./sent-review";
import { type ApplicationDetails, type TrackerStatus } from "@nestor/contracts";
import { CircleStop } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { useToast } from "@renderer/components/ui/toast";
import { describeError } from "./use-application";
import { useViewedApplication } from "./application-send-toast";
import { applicationWorkDetail } from "./application-work-detail";
import { ApplyActions } from "./apply-actions";
import { canStopApply } from "./application-action-availability";

/**
 * Apply's side of one application: Open (and Stop, unless the status line
 * above carries it) while it is in flight, and the read-only record of what
 * went on the form.
 */
export function ApplicationWork(props: {
  details: ApplicationDetails | null;
  /** Off where the detail's Apply status line shows {@link StopApply}. */
  showStop: boolean;
  /** The job's application page, for Apply by hand after a failure or Stop. */
  applyUrl?: string | null;
  /** Off when the detail header already displays the formatted blocked handoff. */
  hideActionNeededLine?: boolean;
  /** Current tracker status: an employer reply/rejection already confirms delivery. */
  trackerStatus?: TrackerStatus | undefined;
}) {
  const { details } = props;
  useViewedApplication({ props });
  if (!details) return null;
  const { showDetailParagraph, detail } = applicationWorkDetail({ details });
  return (
    <>
      <ApplyActions
        applyUrl={props.applyUrl ?? null}
        details={details}
        hideActionNeededLine={props.hideActionNeededLine ?? false}
        showStop={props.showStop}
        trackerStatus={props.trackerStatus}
      />
      {showDetailParagraph ? (
        <p className="whitespace-pre-line wrap-anywhere text-sm text-foreground">
          {detail}
        </p>
      ) : null}
      {details.application.state === "blocked" &&
        details.receipt?.outcome !== "not_submitted" &&
        details.reviewCard?.waitingOnYou
          .filter((item) => item !== details.application.error)
          .map((item) => (
            <p key={item} className="text-sm text-foreground">
              {item}
            </p>
          ))}
      <SentReview key={details.application.id} details={details} />
    </>
  );
}

/**
 * Stop, as a quiet button on Apply's status line: it stops Apply before it
 * sends, so it sits with the state it ends rather than with the forward
 * actions. The action row then stays on one line beside it, even at the
 * narrowest pane ("Answer in Needs you · Open application").
 */
export function StopApply(props: { details: ApplicationDetails | null }) {
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const { details } = props;
  if (!details || !canStopApply(details)) return null;
  const stop = async () => {
    setBusy(true);
    try {
      const done = await window.nestor.jobFinder.stopApplication({
        id: details.application.id,
      });
      showToast(
        done
          ? {
              title: details.application.receiptCheckPending
                ? "Receipt check stopped."
                : "Application stopped.",
            }
          : { title: "It had already moved on.", tone: "warning" },
      );
    } catch (error) {
      showToast({ title: describeError(error), tone: "warning" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button
      className="-my-1"
      data-stop-apply
      onClick={() => void stop()}
      pending={busy}
      size="toolbar"
      variant="ghost"
    >
      <CircleStop aria-hidden />
      {details.application.receiptCheckPending ? "Stop check" : "Stop"}
    </Button>
  );
}

export { useApplicationWork } from "./application-send-toast";
