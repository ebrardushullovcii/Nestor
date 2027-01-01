import type {
  ApplicationDetails,
  ApplicationReviewAttachment,
} from "@nestor/contracts";
import type { ReactNode } from "react";
import { Paperclip } from "lucide-react";
import { formatWhen } from "../timeline/tracker-format";
import type { describeRecord } from "./record-description";
import { AttachmentEvidence } from "../documents/resume-attachment-evidence";

export function eligibilityChoiceNote(
  decision: ApplicationDetails["eligibilityChoice"],
) {
  return decision ? (
    <p
      className="text-xs text-foreground-soft"
      data-eligibility-choice={decision}
    >
      {decision === "this_job"
        ? "You chose to apply despite the eligibility conflict for this job only."
        : decision === "always_for_picks"
          ? "You chose Always apply for this job and future jobs you pick."
          : decision === "saved_setting"
            ? "Eligibility setting at the time · Always apply to jobs I pick."
            : "You confirmed applying to this job despite the eligibility conflict."}
    </p>
  ) : null;
}

export function recordedFormCaption(
  details: ApplicationDetails,
  { card, hasFormContent }: NonNullable<ReturnType<typeof describeRecord>>,
  recordedHost: string | null,
) {
  // The job the fields were recorded for, and the host of the page the run
  // recorded them on. The card's site label names the employer, which need
  // not be the site that showed the form (a job board, say).
  const { title, company } = details.application;
  return card && hasFormContent ? (
    <p
      className="text-(length:--text-small) leading-5 text-foreground-soft"
      data-fields-recorded-for
    >
      {[
        `Fields recorded for ${
          title.trim() && company.trim()
            ? `${title} at ${company}`
            : title.trim() || company.trim() || "this job"
        }`,
        recordedHost ? ` on ${recordedHost}` : "",
        ` · ${formatWhen(card.preparedAt)}`,
      ].join("")}
    </p>
  ) : null;
}

export function recordedAttachments(
  details: ApplicationDetails,
  files: readonly ApplicationReviewAttachment[],
) {
  const resume = details.sentResume;
  // Only the main process verifies the archive. If multiple fields share
  // the filename, the public record doesn't tell us which one matched.
  const verifiedSent =
    resume?.provenance === "verified_sent_pdf" ||
    resume?.provenance === "verified_sent_docx";
  const matches = verifiedSent
    ? files.filter((file) => file.fileName === resume.fileName)
    : [];
  const resumeAttachment = matches.length === 1 ? matches[0] : undefined;
  const otherFiles = files.filter((file) => file !== resumeAttachment);
  const otherFilesList =
    otherFiles.length > 0 ? (
      <ul className="grid min-w-0 gap-1.5">
        {otherFiles.map((file, index) => (
          <li
            className="flex min-w-0 items-baseline gap-2"
            key={`${file.fileName}:${index}`}
          >
            <Paperclip
              aria-hidden
              className="size-3.5 shrink-0 translate-y-0.5 text-foreground-muted"
            />
            <span className="grid min-w-0 gap-0.5">
              <span className="min-w-0 wrap-anywhere text-foreground">
                {file.fileName}
              </span>
              {file.label !== file.field ? (
                <span className="wrap-anywhere text-xs text-foreground-soft">
                  {file.label}
                </span>
              ) : null}
              <AttachmentEvidence file={file} />
            </span>
          </li>
        ))}
      </ul>
    ) : null;
  return { resume, resumeAttachment, otherFilesList };
}

export function waitingForPerson(
  details: ApplicationDetails,
  card: ApplicationDetails["reviewCard"],
) {
  return card &&
    details.application.state !== "blocked" &&
    card.waitingOnYou.length > 0 ? (
    // Body text with an amber marker: a run of amber prose read as a
    // warning banner, where amber only means "waiting on you".
    <ul className="grid gap-0.5 text-foreground">
      {card.waitingOnYou.map((item) => (
        <li className="flex items-baseline gap-2" key={item}>
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 -translate-y-0.5 rounded-full bg-(--warning-text)"
          />
          <span className="min-w-0">{item}</span>
        </li>
      ))}
    </ul>
  ) : null;
}

export interface ReviewSections {
  receiptBlock: ReactNode;
  notes: ReactNode;
  choiceNote: ReactNode;
  filledLine: ReactNode;
  otherFilesList: ReactNode;
  waiting: ReactNode;
  resume: ApplicationDetails["sentResume"];
  resumeAttachment: ApplicationReviewAttachment | undefined;
  recordedHost: string | null;
}
