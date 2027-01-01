import type { ReactNode } from "react";
import { StickyNote } from "lucide-react";
import { DetailFold } from "../detail-fold";
import { SentReview } from "../record/sent-review";
import type { ApplicationDetails } from "@nestor/contracts";
import { useViewedApplication } from "../actions/application-send-toast";

import { isUnfilledDeclinedReady } from "../actions/application-action-availability";

export function ApplicationWorkRecord(props: {
  details: ApplicationDetails | null;
  resumeLink: ReactNode;
}) {
  const { details } = props;
  useViewedApplication({ props });
  if (!details) return null;
  const { showDetailParagraph, detail } = applicationWorkDetail({ details });
  const warnings =
    details.application.state === "blocked" &&
    details.receipt?.outcome !== "not_submitted"
      ? (details.reviewCard?.waitingOnYou.filter(
          (item) => item !== details.application.error,
        ) ?? [])
      : [];
  const notes =
    showDetailParagraph || warnings.length ? (
      <>
        {showDetailParagraph ? (
          <p className="whitespace-pre-line wrap-anywhere text-sm text-foreground">
            {detail}
          </p>
        ) : null}
        {warnings.map((item) => (
          <p key={item} className="text-sm text-foreground">
            {item}
          </p>
        ))}
      </>
    ) : null;
  return (
    <SentReview
      key={details.application.id}
      details={details}
      resumeLink={props.resumeLink}
      notes={notes}
      emptyRecord={
        notes ? (
          <DetailFold icon={StickyNote} summary="Application record">
            {notes}
          </DetailFold>
        ) : null
      }
    />
  );
}

export { useApplicationWork } from "../actions/application-send-toast";

function applicationWorkDetail({ details }: { details: ApplicationDetails }) {
  const skipped = details.application.state === "skipped";
  const stopped = details.application.state === "stopped";
  const unfilledDeclined = isUnfilledDeclinedReady(details);
  const detail =
    details.alreadyApplied?.evidence ||
    (skipped ? details.application.error : null) ||
    details.detail ||
    (stopped || unfilledDeclined ? details.application.error : null) ||
    details.summary;
  const showDetailParagraph =
    Boolean(detail) &&
    (skipped ||
      unfilledDeclined ||
      (details.application.state === "ready" && !details.application.error) ||
      (stopped && !details.application.error));

  return { showDetailParagraph, detail };
}
