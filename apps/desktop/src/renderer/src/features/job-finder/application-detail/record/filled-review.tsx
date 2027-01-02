import type { ReactNode } from "react";
import type {
  ApplicationReviewAnswer,
  ApplicationReviewAttachment,
  ApplicationDetails,
} from "@nestor/contracts";

import { ClipboardList, FileText, Mail } from "lucide-react";
import { DetailFold } from "../detail-fold";
import { plural } from "../../lists";
import type { describeRecord } from "./record-description";
import { SendHistory } from "./send-history";
import { PostSendPageEvidence } from "./post-send-page-evidence";
import { ResumeFile } from "../documents/recorded-resume";
import { AttachmentNote } from "../documents/resume-attachment-evidence";
import { CoverLetter } from "../documents/recorded-cover-letter";
import { RecordedAnswers, AnswerRow } from "./recorded-answers";

import type { ReviewSections } from "./record-review-sections";

export function FilledReview({
  details,
  record,
  sections,
  resumeLink,
}: {
  details: ApplicationDetails;
  record: NonNullable<ReturnType<typeof describeRecord>>;
  sections: ReviewSections;
  resumeLink: ReactNode;
}) {
  const { card, profileDetails } = record;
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
  // Waiting for the person's check: what was filled in and the resume are what
  // they came to read, so both are open and the answers come first.
  const toReview = details.application.state === "ready";
  const runNotes = (
    <>
      {notes}
      {filledLine}
    </>
  );
  const showResume = Boolean(
    resumeLink ||
    otherFilesList ||
    (resume && resume.provenance !== "unavailable"),
  );
  return (
    <>
      {showResume ? (
        <DetailFold
          icon={FileText}
          startsOpen={toReview}
          summary="Resume"
          meta={resume?.fileName ?? details.resumeFileName ?? undefined}
        >
          {resumeLink}
          <FilledResumeEvidence
            resume={resume}
            details={details}
            card={card}
            resumeAttachment={resumeAttachment}
            recordedHost={recordedHost}
            otherFilesList={otherFilesList}
            profileDetails={profileDetails}
          />
        </DetailFold>
      ) : null}
      {receiptBlock ? (
        <DetailFold icon={Mail} summary="Receipts">
          {receiptBlock}
        </DetailFold>
      ) : null}
      <SendHistory details={details} />
      <PostSendPageEvidence details={details} />
      <DetailFold
        icon={ClipboardList}
        startsOpen={toReview}
        summary="What was filled in"
        meta={
          visibleAnswers.length
            ? plural(visibleAnswers.length, "field")
            : undefined
        }
      >
        {toReview && card?.intermediateSaved ? (
          <p className="text-foreground-soft">
            Earlier answers or attachments were saved on the employer’s site.
            Review the form before you send.
          </p>
        ) : null}
        {choiceNote}
        {toReview ? null : runNotes}
        {waiting}
        {!showResume ? (
          <FilledResumeEvidence
            resume={resume}
            details={details}
            card={card}
            resumeAttachment={resumeAttachment}
            recordedHost={recordedHost}
            otherFilesList={null}
            profileDetails={profileDetails}
          />
        ) : null}
        {visibleAnswers.length ? (
          <RecordedAnswers
            answers={visibleAnswers}
            details={details}
            sent={false}
          />
        ) : null}
        {profileDetails.length ? (
          <div className="grid gap-2" data-profile-details>
            <p className="font-medium">Profile details to copy</p>
            <p className="text-xs text-foreground-soft">
              These details come from your profile. Nestor didn’t record them as
              form answers.
            </p>
            <dl className="grid gap-2">
              {profileDetails.map((answer) => (
                <AnswerRow
                  answer={answer}
                  details={details}
                  key={answer.fieldKey}
                  profileOnly
                  sent={false}
                />
              ))}
            </dl>
          </div>
        ) : null}
        {toReview ? runNotes : null}
      </DetailFold>
      <FilledCoverLetter details={details} card={card} />
    </>
  );
}

function FilledCoverLetter({
  details,
  card,
}: {
  details: ApplicationDetails;
  card: ApplicationDetails["reviewCard"];
}) {
  return (
    <>
      {card?.letter || details.letterEdit ? (
        <DetailFold icon={FileText} summary="Cover letter">
          <CoverLetter
            details={details}
            editable={
              details.application.state !== "running" &&
              details.application.state !== "submitting"
            }
            files={card?.attachments ?? []}
            letter={card?.letter ?? null}
            sent={false}
          />
        </DetailFold>
      ) : null}
    </>
  );
}

function FilledResumeEvidence({
  resume,
  details,
  card,
  resumeAttachment,
  recordedHost,
  otherFilesList,
  profileDetails,
}: {
  resume: ApplicationDetails["sentResume"];
  details: ApplicationDetails;
  card: ApplicationDetails["reviewCard"] | undefined;
  resumeAttachment: ApplicationReviewAttachment | undefined;
  recordedHost: string | null;
  otherFilesList: ReactNode;
  profileDetails: ApplicationReviewAnswer[];
}) {
  return (
    <>
      {resume && resume.provenance !== "unavailable" ? (
        <ResumeFile
          key={`${details.application.id}:${resume.provenance}:${resume.fileName ?? ""}`}
          attachmentReceipt={card?.attachmentReceipt}
          attachment={resumeAttachment}
          reportedWithoutSnapshot={false}
          id={details.application.id}
          resume={resume}
          earlierPdfUpload={details.earlierPdfUpload}
          host={recordedHost}
          sent={false}
        />
      ) : null}
      {otherFilesList}
      {(!resume || resume.provenance === "unavailable") &&
      profileDetails.length &&
      details.resumeFileName ? (
        <p className="wrap-anywhere text-foreground-soft" data-selected-resume>
          Selected resume · {details.resumeFileName}
        </p>
      ) : null}
      {profileDetails.length ||
      card?.attachmentReceipt?.mode !== "no_file_input" ? (
        <AttachmentNote receipt={card?.attachmentReceipt} />
      ) : null}
    </>
  );
}
