import type {
  ApplicationDetails,
  ApplicationReviewAnswer,
  ApplicationReviewCard,
} from "@nestor/contracts";
import { formProgress } from "./form-progress";

/** The host of the page the run recorded, as its address shows it. */
export function pageHost(url: string | null): string | null {
  if (!url) return null;
  const host = URL.parse(url)?.host;
  return host ? host.replace(/^www\./u, "") : null;
}

/** The record's sections (`data-record-section`), for the detail's jump links. */

/**
 * Whether the record shows at all, and whether it is a send. Shared with the
 * detail, whose jump links name only the sections the record draws.
 */
export function describeRecord(details: ApplicationDetails): {
  sent: boolean;
  card: ApplicationReviewCard | null;
  profileDetails: ApplicationReviewAnswer[];
  hasFormContent: boolean;
} | null {
  const { reviewCard: card, receipt, application } = details;
  // Only what reached a form: before any page was filled (a run that could
  // not open the job's page) the resume alone was listed under "What Apply
  // filled in", beside "Nothing was sent".
  if (
    !card &&
    !receipt &&
    application.state !== "submitted" &&
    !application.submittedAt
  )
    return null;
  const { answers, profileDetails, hasFormContent } = formProgress(card);
  if (
    (application.state === "skipped" ||
      application.state === "blocked" ||
      application.state === "stopped" ||
      application.status.reason === "declined") &&
    !receipt &&
    !hasFormContent &&
    !profileDetails.length
  )
    return null;
  const sent =
    receipt?.outcome === "submitted" ||
    (!receipt &&
      (application.state === "submitted" || application.submittedAt !== null));
  return {
    sent,
    card: card ? { ...card, answers } : null,
    profileDetails,
    hasFormContent,
  };
}
