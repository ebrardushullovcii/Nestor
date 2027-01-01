import type {
  ApplicationAttachmentReceipt,
  ApplicationReviewAttachment,
  SentResume,
} from "@nestor/contracts";
import { formatWhen } from "../timeline/tracker-format";

const RESUME_PROVENANCE_LABEL = {
  verified_sent_pdf: "Archived PDF matches the form attachment",
  verified_sent_docx: "Archived Word file matches the form attachment",
  archived_attachment_unconfirmed: "Archived resume — attachment unconfirmed",
  archived_no_pdf_upload_recorded: "Archived resume — no PDF upload recorded",
  unavailable: "Archived PDF unavailable on this computer",
} satisfies Record<SentResume["provenance"], string>;

export function isDocxFileName(fileName: string | null | undefined): boolean {
  return Boolean(fileName && /\.docx$/iu.test(fileName));
}

export function resumeProvenanceLabel(
  provenance: SentResume["provenance"],
  isWordFile: boolean,
): string {
  if (isWordFile && provenance === "unavailable") {
    return "Archived Word file unavailable on this computer";
  }
  if (isWordFile && provenance === "archived_no_pdf_upload_recorded") {
    return "Archived Word résumé — no upload recorded";
  }
  return RESUME_PROVENANCE_LABEL[provenance];
}

export function AttachmentEvidence({
  file,
}: {
  file: ApplicationReviewAttachment;
}) {
  const status = file.retained
    ? "retained"
    : file.uploadedAt || file.savedSha256
      ? "uploaded"
      : "recorded";
  return (
    <span
      className="block wrap-anywhere text-xs text-foreground-soft"
      data-attachment-status={status}
    >
      {status === "retained"
        ? "Already on the form"
        : status === "uploaded"
          ? "Uploaded"
          : "Attachment recorded"}
      {!file.retained && file.uploadedAt ? (
        <time dateTime={file.uploadedAt}> {formatWhen(file.uploadedAt)}</time>
      ) : null}
      {" · "}
      {file.field}
    </span>
  );
}

/**
 * The board sent the résumé saved on the person's profile there, and the form
 * had no file upload control of its own (Wellfound, Work at a Startup).
 * Nothing was missing: there was nothing to upload.
 */
export function isSharedProfileResume(
  receipt: ApplicationAttachmentReceipt | undefined,
): boolean {
  return (
    receipt?.mode === "stored_profile" && receipt.fileInputObserved === false
  );
}

export function AttachmentNote({
  receipt,
}: {
  receipt: ApplicationAttachmentReceipt | undefined;
}) {
  if (!receipt || receipt.mode === "file_uploaded") return null;
  let note: string;
  switch (receipt.mode) {
    case "stored_profile":
      note = isSharedProfileResume(receipt)
        ? receipt.selectedResumeLabel
          ? `Résumé on your site profile · ${receipt.selectedResumeLabel}`
          : "The résumé saved on your profile on that site."
        : receipt.selectedResumeLabel
          ? `Saved resume selected on the site · ${receipt.selectedResumeLabel}`
          : "A saved profile resume was selected on the site.";
      break;
    case "no_file_input":
      note = "Nestor saw no file upload field and recorded no PDF upload.";
      break;
    case "upload_unconfirmed":
      note = receipt.uploadsAttempted
        ? `${receipt.uploadsAttempted} upload ${receipt.uploadsAttempted === 1 ? "attempt" : "attempts"} recorded. No upload was confirmed.`
        : "No upload was confirmed.";
      break;
  }
  return (
    <p
      className="wrap-anywhere text-xs text-foreground-soft"
      data-attachment-receipt-mode={receipt.mode}
    >
      {note}
    </p>
  );
}
