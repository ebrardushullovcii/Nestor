import { type ReactNode, Suspense, useCallback, useState } from "react";
import type {
  ApplicationReviewAnswer,
  ApplicationDetails,
  JobDetail,
} from "@nestor/contracts";
import { HintTip } from "@renderer/components/ui/tooltip";

import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { useJobFinderOverlayOwnership } from "../../shared/navigation/job-finder-overlay-ownership";
import { JobPosting } from "../job-posting";
import { StatusBadge } from "../../shared/notices/status-badge";
import { LEVEL_LABEL } from "../../shared/resume/resume-format";
import { receiptBasis } from "./receipt-basis";
import { formatWhen } from "../tracking/tracker-format";
import { isSharedProfileResume } from "../documents/resume-attachment-evidence";
import { describeRecord, pageHost } from "./record-description";
import { ResumeFile } from "../documents/recorded-resume";

import { SendReceipt, originalSentAtForReceipt } from "./send-receipt";

import { PostSendPageEvidence } from "./post-send-page-evidence";
import { RecordedAnswers } from "./recorded-answers";
import { CoverLetter } from "../documents/recorded-cover-letter";

import { ArchivedPdfPreview } from "../documents/lazy-archived-pdf-preview";

/**
 * What Apply put on the form, and its receipt once sent. Read-only: it shows
 * what the run recorded, and nothing here can change or send it.
 */
function deliveryLabel(details: ApplicationDetails): string {
  const { application, receipt } = details;
  if (application.receiptCheckPending) {
    return application.receiptCheckAt &&
      Date.parse(application.receiptCheckAt) > Date.now()
      ? `Receipt check scheduled · ${formatWhen(application.receiptCheckAt)}`
      : "Receipt check pending";
  }
  if (receipt?.outcome === "not_submitted") return "Not delivered";
  if (!receipt && application.state === "submitted")
    return "No receipt on file";
  if (!receipt || receipt.outcome !== "submitted") return "Receipt unconfirmed";
  switch (receiptBasis(receipt)) {
    case "confirmation_artifact":
      return "Receipt confirmed";
    case "person":
      return "Confirmed by you";
    case "model":
      return "Send recorded by AI";
    case "browser":
      return "Send recorded by browser";
    case "page_note":
      return "Page note only";
    case "none":
      return "No receipt evidence";
  }
}

function attachmentLabel(details: ApplicationDetails) {
  const file = details.sentResume;
  const mode = details.reviewCard?.attachmentReceipt?.mode;
  if (
    file?.provenance === "verified_sent_pdf" ||
    file?.provenance === "verified_sent_docx"
  ) {
    const format = file.provenance === "verified_sent_pdf" ? "PDF" : "Word";
    return [
      file.level && LEVEL_LABEL[file.level],
      format,
      "· verified attachment",
    ]
      .filter(Boolean)
      .join(" ");
  }
  if (mode === "stored_profile")
    return isSharedProfileResume(details.reviewCard?.attachmentReceipt)
      ? "Shared site profile résumé"
      : "Saved résumé on the site";
  if (mode === "no_file_input") return "No resume upload on the form";
  if (mode === "file_uploaded") return "Upload recorded · file unverified";
  return "Resume upload not confirmed";
}

/** Keep the archived page in sight while reading the listing and answers.
 * The PDF worker starts only on request, never while arrowing through rows. */
export function EvidenceReview({
  details,
  job,
  hideFormLinks,
  jumps,
}: {
  details: ApplicationDetails;
  job: JobDetail;
  hideFormLinks: boolean;
  /** The record's section links; Review side by side ends their row. */
  jumps?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  useJobFinderOverlayOwnership({
    active: open,
    modal: true,
    close: () => setOpen(false),
  });
  const record = describeRecord(details);
  const file = details.sentResume;
  const card = record?.card;
  const answers = card?.answers ?? [];
  const receipt = details.receipt;
  const verified = file?.provenance === "verified_sent_pdf";
  const delivery = deliveryLabel(details);
  const uncertain =
    receipt?.outcome === "outcome_uncertain" ||
    (!receipt && details.application.state === "uncertain");
  const confirmed =
    receipt?.outcome === "submitted" &&
    receiptBasis(receipt) === "confirmation_artifact";
  const attachment = attachmentLabel(details);
  const verifiedAttachment =
    verified || file?.provenance === "verified_sent_docx";
  const deliveryHint =
    delivery === "Send recorded by AI"
      ? "The AI recorded a send. Employer confirmation, when available, appears in the submission record."
      : null;
  // What was sent, then one row of where to look: the section links and
  // Review side by side together, never a lone right-aligned button line.
  // Match the pill shape of the section jump links when rendered inline with
  // them so the row keeps uniform control geometry (K1).
  const review = (
    <Button
      aria-label="Review side by side"
      title="Review resume, posting and answers side by side"
      variant="ghost"
      size="xs"
      onClick={() => setOpen(true)}
    >
      {jumps ? "Compare" : "Review side by side"}
    </Button>
  );
  return (
    <div className="grid min-w-0 gap-3" data-send-evidence>
      <SendEvidenceBadges
        deliveryHint={deliveryHint}
        uncertain={uncertain}
        confirmed={confirmed}
        delivery={delivery}
        verifiedAttachment={verifiedAttachment}
        attachment={attachment}
        jumps={jumps}
        review={review}
      />
      {jumps ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {jumps}
          {review}
        </div>
      ) : null}
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        className="max-w-7xl"
        title={`${job.company} · ${job.title}`}
        closeLabel="Close application review"
      >
        <EvidenceComparison
          attachment={attachment}
          verified={verified}
          file={file}
          details={details}
          card={card}
          receipt={receipt}
          record={record}
          delivery={delivery}
          job={job}
          hideFormLinks={hideFormLinks}
          answers={answers}
        />
      </Dialog>
    </div>
  );
}

function VerifiedPreview({ id, name }: { id: number; name: string | null }) {
  const [missing, setMissing] = useState(false);
  const unavailable = useCallback(() => setMissing(true), []);
  return (
    <>
      <p className="break-all text-xs text-foreground-soft">{name}</p>
      {missing ? (
        <p role="status">The archived PDF is unavailable on this computer.</p>
      ) : (
        <Suspense fallback={<p role="status">Opening the PDF…</p>}>
          <ArchivedPdfPreview id={id} onUnavailable={unavailable} />
        </Suspense>
      )}
    </>
  );
}

function SendEvidenceBadges({
  deliveryHint,
  uncertain,
  confirmed,
  delivery,
  verifiedAttachment,
  attachment,
  jumps,
  review,
}: {
  deliveryHint: string | null;
  uncertain: boolean;
  confirmed: boolean;
  delivery: string;
  verifiedAttachment: boolean;
  attachment: string;
  jumps: ReactNode;
  review: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
      {/* The status above already says an uncertain send is unconfirmed. */}
      {uncertain ? null : (
        <HintTip content={deliveryHint}>
          <span
            className="inline-flex max-w-full rounded-(--radius-badge) focus-ring"
            tabIndex={deliveryHint ? 0 : undefined}
          >
            <StatusBadge tone={confirmed ? "positive" : "neutral"}>
              {delivery}
            </StatusBadge>
          </span>
        </HintTip>
      )}
      <HintTip
        content={
          verifiedAttachment
            ? "The archived file matches the résumé selected for this submission. Delivery is tracked separately."
            : null
        }
      >
        <span
          className="inline-flex max-w-full rounded-(--radius-badge) focus-ring"
          tabIndex={verifiedAttachment ? 0 : undefined}
        >
          <StatusBadge tone={verifiedAttachment ? "positive" : "neutral"}>
            {attachment}
          </StatusBadge>
        </span>
      </HintTip>
      {jumps ? null : review}
    </div>
  );
}

function EvidenceComparison({
  attachment,
  verified,
  file,
  details,
  card,
  receipt,
  record,
  delivery,
  job,
  hideFormLinks,
  answers,
}: {
  attachment: string;
  verified: boolean;
  file: ApplicationDetails["sentResume"];
  details: ApplicationDetails;
  card: ApplicationDetails["reviewCard"] | undefined;
  receipt: ApplicationDetails["receipt"];
  record: ReturnType<typeof describeRecord>;
  delivery: string;
  job: JobDetail;
  hideFormLinks: boolean;
  answers: ApplicationReviewAnswer[];
}) {
  return (
    <div className="grid min-w-0 gap-5 text-sm md:h-[min(75vh,52rem)] md:grid-cols-2">
      <div className="grid min-h-0 min-w-0 content-start gap-2 overflow-y-auto overscroll-contain pr-2">
        <h3 className="font-semibold">{attachment}</h3>
        {verified && file ? (
          <VerifiedPreview
            key={details.application.id}
            id={details.application.id}
            name={file.fileName}
          />
        ) : (
          <ResumeFile
            id={details.application.id}
            resume={file}
            attachment={undefined}
            reportedWithoutSnapshot={
              !card && !!receipt && receiptBasis(receipt) === "person"
            }
            attachmentReceipt={card?.attachmentReceipt}
            earlierPdfUpload={details.earlierPdfUpload}
            host={card ? pageHost(card.pageUrl) : null}
            sent={!!record?.sent}
          />
        )}
      </div>
      <div className="grid min-h-0 min-w-0 content-start gap-4 overflow-y-auto overscroll-contain pr-3">
        <div className="grid gap-2">
          <h3 className="font-semibold">{delivery}</h3>
          {receipt ? (
            <SendReceipt
              receipt={receipt}
              originalSentAt={originalSentAtForReceipt(details, receipt)}
            />
          ) : (
            <p className="text-(length:--text-small) leading-5 text-foreground-soft">
              {record?.sent
                ? "Marked as sent without a saved receipt."
                : "The site did not confirm delivery. Check before retrying."}
            </p>
          )}
          <PostSendPageEvidence details={details} />
        </div>
        <JobPosting
          job={job}
          formUrl={card?.pageUrl ?? null}
          hideFormLinks={hideFormLinks}
        />
        {answers.length ? (
          <RecordedAnswers
            answers={answers}
            details={details}
            sent={!!record?.sent}
          />
        ) : (
          <p className="text-foreground-soft">No form answers were recorded.</p>
        )}
        {card?.letter ? (
          <CoverLetter
            details={details}
            files={card.attachments}
            letter={card.letter}
            sent={!!record?.sent}
          />
        ) : null}
      </div>
    </div>
  );
}
