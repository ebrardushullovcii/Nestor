import type {
  ApplicationDetails,
  ApplicationDocumentRevision,
} from "@nestor/contracts";

/**
 * The letter the person saved for an unsent application, when it is not
 * already the letter the last run put on the form.
 *
 * `approved` is the same lookup the next fill or send reads as
 * `approvedLetterText`, so what this shows is what goes out next. A sent
 * application shows only what was sent.
 */
export function pendingLetterEdit(
  details: Pick<ApplicationDetails, "application" | "reviewCard" | "receipt">,
  approved: ApplicationDocumentRevision | null,
): ApplicationDetails["letterEdit"] {
  if (!approved?.approvedAt || approved.kind !== "cover_letter") return undefined;
  const { application, receipt } = details;
  if (
    application.state === "submitted" ||
    application.submittedAt !== null ||
    receipt?.outcome === "submitted"
  )
    return undefined;
  const text = approved.content.trim();
  if (!text || details.reviewCard?.letter?.text.trim() === text)
    return undefined;
  return { text: approved.content, savedAt: approved.approvedAt };
}
