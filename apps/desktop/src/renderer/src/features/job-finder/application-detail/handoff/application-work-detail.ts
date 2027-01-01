import type { ApplicationDetails } from "@nestor/contracts";
import { isUnfilledDeclinedReady } from "../actions/application-action-availability";

export function applicationWorkDetail({
  details,
}: {
  details: ApplicationDetails;
}) {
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
