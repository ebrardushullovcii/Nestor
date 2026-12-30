import { isWebPageUrl, type JobDetail } from "@nestor/contracts";

/** Shown on a form reopened in the paired browser without a site step. */
export const REOPENED_IN_PAIRED_BROWSER =
  "Nestor reopened this application here because its filled page is no longer open. Finish and send it here, or use Refill for review in Nestor to fill it again.";

/**
 * What the run started by the person's Send is told. Their press is the
 * instruction to send; the model finds the form's own send control on the
 * page as it is now, restoring what they reviewed if the page lost it.
 */
export const PERSON_SEND_INSTRUCTION =
  'The person reviewed this filled application in Job Finder and pressed Send. Send the exact form the person reviewed as it stands — DO NOT tick, untick, fill, or edit ANY field or optional checkbox unless the site reports a blocking validation error or requests a post-send verification code. The one exception is the person\'s own letter: when this run has an Approved application letter, it is their latest edit and part of what they are sending, so first put it in place of any letter text or earlier letter file still on the form (type "letter" or upload documentId "letter"), and touch nothing else. Send it now, once, with submit_application on the form\'s own final send control as it is on the page. If the page was reloaded, closed or lost answers, first restore only the exact answers and files from the earlier application state (they are what the person reviewed), with the approved letter instead of any earlier letter, then send. Read the send ledger facts first: a send to this posting that is already confirmed or uncertain is not sent again without checking the site.';

/**
 * An apply link that is not a web page, told to the run as a fact. No tab
 * opens a mailto: link, so the run starts on the listing; the address,
 * subject and text the link carries are the model's to apply with, from the
 * person's mail in a second tab or however it judges best.
 */
export function applyLinkInstruction(
  job: Pick<JobDetail, "url" | "applyUrl">,
): string | null {
  if (!job.applyUrl || isWebPageUrl(job.applyUrl)) return null;
  let link: URL | null = null;
  try {
    link = new URL(job.applyUrl);
  } catch {
    link = null;
  }
  if (link?.protocol !== "mailto:")
    return `This posting's apply link is ${JSON.stringify(job.applyUrl)}, which is not a web page, so this run opened on the listing at ${job.url}. Read the listing for how it asks applicants to apply.`;
  const params = link.searchParams;
  const decode = (value: string) => {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  };
  const to = [decode(link.pathname), ...params.getAll("to")]
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean);
  const cc = params.getAll("cc").join(", ").trim();
  const subject = params.get("subject")?.trim();
  const body = params.get("body")?.trim();
  return [
    `This posting is applied to by email: its apply link is ${JSON.stringify(job.applyUrl)}, an email address rather than a web form, so this run opened on the listing at ${job.url}.`,
    `The application is an email to ${to.join(", ") || "the address the listing names"}`,
    cc ? `, copied to ${cc}` : "",
    subject ? `, with the subject ${JSON.stringify(subject)}` : "",
    body ? `, starting from this text: ${JSON.stringify(body)}` : "",
    ".",
    " Read the listing for anything it asks applicants to send or write. The person's signed-in mail is open to you in a second tab (Gmail composes at https://mail.google.com/mail/?view=cm&fs=1&to=<address>); attach the resume to that email and write its message from the person's facts. That mail client's Send is this application's send control.",
  ].join("");
}

/**
 * Stored fit judgment and any previously observed employer-page location
 * evidence for this posting, supplied as apply facts (ADR 0079) so the model
 * sees known location/eligibility context alongside the raw listing.
 */
export function jobFitFactsInstruction(
  job: Pick<JobDetail, "fitScore" | "fitSummary" | "fitShort" | "facts"> & {
    fit?: JobDetail["fit"];
  },
): string | null {
  const parts: string[] = [];
  if (job.fitScore !== null) parts.push(`fitScore=${job.fitScore}`);
  if (job.fitShort?.trim())
    parts.push(`fitShort=${JSON.stringify(job.fitShort.trim())}`);
  if (job.fitSummary?.trim())
    parts.push(`fitSummary=${JSON.stringify(job.fitSummary.trim())}`);
  if (job.fit?.eligibility)
    parts.push(`fitEligibility=${JSON.stringify(job.fit.eligibility)}`);
  const {
    listingLocation,
    listingCardText,
    employerPageLocation,
    employerPosting,
  } = job.facts ?? {};
  if (listingLocation || listingCardText)
    parts.push(
      `boardListing=${JSON.stringify({ listingLocation, listingCardText })}`,
    );
  if (employerPageLocation)
    parts.push(`employerPageLocation=${JSON.stringify(employerPageLocation)}`);
  if (employerPosting)
    parts.push(`employerPosting=${JSON.stringify(employerPosting)}`);
  if (parts.length === 0) return null;
  return `Stored job fit and location facts (data from a prior assessment, board and employer; verify against the live posting; a low fitScore is never itself an eligibility conflict). Distinguish workplace, hiring area and remote schedule. ${parts.join("; ")}.`;
}

export function formatLocalClockWithOffset(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const hours = pad(Math.floor(abs / 60));
  const minutes = pad(abs % 60);
  const local = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${hours}:${minutes}`;
  let zone: string | null = null;
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (resolved && resolved.trim().length > 0) zone = resolved.trim();
  } catch {
    zone = null;
  }
  return zone ? `${local} (${zone})` : local;
}
