import { ClipboardList, FileText, Mail } from "lucide-react";
import { DetailFold } from "../detail-fold";
import { plural } from "../../lists";
import type { ApplicationDetails } from "@nestor/contracts";
import { receiptBasis } from "./receipt-basis";
import { formatWhen } from "../timeline/tracker-format";
import type { describeRecord } from "./record-description";
import { SendHistory } from "./send-history";
import { PostSendPageEvidence } from "./post-send-page-evidence";
import { ResumeFile } from "../documents/recorded-resume";
import { CoverLetter } from "../documents/recorded-cover-letter";
import { RecordedAnswers } from "./recorded-answers";
import { Subheading } from "./record-heading";
import type { ReviewSections } from "./record-review-sections";

export function SubmissionReview({
  details,
  record,
  sections,
}: {
  details: ApplicationDetails;
  record: NonNullable<ReturnType<typeof describeRecord>>;
  sections: ReviewSections;
}) {
  const { card } = record;
  const { receipt, mailboxReceipt } = details;
  const {
    receiptBlock,
    notes,
    choiceNote,
    filledLine,
    otherFilesList,
    waiting,
    resume,
    resumeAttachment,
    recordedHost,
  } = sections;
  const visibleAnswers = card?.answers ?? [];
  return (
    <section
      aria-labelledby={`sent-record-${details.application.id}`}
      className="grid min-w-0 text-sm"
      data-sent-record
      data-record-section="sent"
    >
      <DetailFold icon={Mail} summary="Receipts">
        <h3
          className="font-display text-(length:--text-heading-3) font-semibold text-(--text-headline) outline-none"
          id={`sent-record-${details.application.id}`}
          tabIndex={-1}
        >
          Submission record
        </h3>
        <EmailReceiptConfirmed mailboxReceipt={mailboxReceipt} />
        {receiptBlock}
        {choiceNote}
        {notes}
        <PostSendPageEvidence details={details} />
        <EmailReceiptUnavailable
          mailboxReceipt={mailboxReceipt}
          receipt={receipt}
        />
        {filledLine}
        {card?.intendedEmail ? (
          <p className="min-w-0 wrap-anywhere text-xs text-foreground-soft">
            Intended email for this application · {card.intendedEmail}
          </p>
        ) : null}
      </DetailFold>
      <SendHistory details={details} />
      <DetailFold
        icon={FileText}
        summary="Resume"
        meta={resume?.fileName ?? undefined}
      >
        <ResumeFile
          key={`${details.application.id}:${resume?.provenance ?? "none"}:${resume?.fileName ?? ""}`}
          attachmentReceipt={card?.attachmentReceipt}
          attachment={resumeAttachment}
          reportedWithoutSnapshot={
            !card && !!receipt && receiptBasis(receipt) === "person"
          }
          id={details.application.id}
          resume={resume}
          earlierPdfUpload={details.earlierPdfUpload}
          host={recordedHost}
        />
        {otherFilesList ? (
          <div className="grid min-w-0 gap-1.5">
            <Subheading>
              {resumeAttachment ? "Other attachments" : "Attachments"}
            </Subheading>
            {otherFilesList}
          </div>
        ) : null}
      </DetailFold>
      <div className="px-2 pb-3 empty:hidden">{waiting}</div>
      {card?.letter ? (
        <DetailFold icon={FileText} summary="Cover letter">
          <CoverLetter
            details={details}
            files={card.attachments}
            letter={card.letter}
            sent
          />
        </DetailFold>
      ) : null}
      <DetailFold
        icon={ClipboardList}
        summary="What was filled in"
        meta={
          visibleAnswers.length
            ? plural(visibleAnswers.length, "field")
            : undefined
        }
      >
        {visibleAnswers.length ? (
          <RecordedAnswers answers={visibleAnswers} details={details} sent />
        ) : (
          <section
            aria-label="Recorded answers"
            className="grid min-w-0 gap-1"
            data-record-section="answers"
          >
            <Subheading>Recorded answers</Subheading>
            <p className="text-sm text-foreground-soft">
              No form answers were recorded for this application.
            </p>
          </section>
        )}
      </DetailFold>
    </section>
  );
}

function EmailReceiptConfirmed({
  mailboxReceipt,
}: {
  mailboxReceipt: ApplicationDetails["mailboxReceipt"];
}) {
  return mailboxReceipt?.result === "receipt_observed" ? (
    <p
      className="flex items-baseline gap-2 text-sm text-foreground"
      data-mailbox-receipt={mailboxReceipt.result}
    >
      <span aria-hidden className="inline-flex h-lh items-center self-start">
        <span className="size-1.5 rounded-full bg-(--success-text)" />
      </span>
      <span>
        {mailboxReceipt.receivedAt ? (
          <>
            Email confirmed receipt on{" "}
            <time dateTime={mailboxReceipt.receivedAt}>
              {formatWhen(mailboxReceipt.receivedAt)}
            </time>
            .
          </>
        ) : (
          <>
            Email confirmed receipt. Checked{" "}
            <time dateTime={mailboxReceipt.checkedAt}>
              {formatWhen(mailboxReceipt.checkedAt)}
            </time>
            .
          </>
        )}
      </span>
    </p>
  ) : null;
}

function EmailReceiptUnavailable({
  mailboxReceipt,
  receipt,
}: {
  mailboxReceipt: ApplicationDetails["mailboxReceipt"];
  receipt: ApplicationDetails["receipt"];
}) {
  return (
    <>
      {mailboxReceipt && mailboxReceipt.result !== "receipt_observed" ? (
        <p
          className="text-sm text-foreground-muted"
          data-mailbox-receipt={mailboxReceipt.result}
        >
          No confirmation email found as of{" "}
          <time dateTime={mailboxReceipt.checkedAt}>
            {formatWhen(mailboxReceipt.checkedAt)}
          </time>
          . Some employers don’t send one.
        </p>
      ) : null}
      {!receipt && mailboxReceipt?.result !== "receipt_observed" ? (
        <p className="text-xs text-foreground-soft">
          Marked as submitted. No submission receipt was recorded.
        </p>
      ) : null}
    </>
  );
}
