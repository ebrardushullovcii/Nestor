import type { ReactNode } from "react";
import type {
  ApplicationReviewAnswer,
  ApplicationReviewAttachment,
  ApplicationDetails,
} from "@nestor/contracts";

import { Disclosure } from "@renderer/components/ui/disclosure";
import type { describeRecord } from "./record-description";
import { SendHistory } from "./send-history";
import { PostSendPageEvidence } from "./post-send-page-evidence";
import { ResumeFile } from "./recorded-resume";
import { AttachmentNote } from "./resume-attachment-evidence";
import { CoverLetter } from "./recorded-cover-letter";
import { RecordedAnswers, AnswerRow } from "./recorded-answers";

import type { ReviewSections } from "./record-review-sections";

export function FilledReview({
  details,
  record,
  sections,
}: {
  details: ApplicationDetails;
  record: NonNullable<ReturnType<typeof describeRecord>>;
  sections: ReviewSections;
}) {
  const { card, profileDetails, hasFormContent } = record;
  const {
    receiptBlock,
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
    // The detail's one disclosure style for work in progress: the same
    // quiet summary as "Log a reply…", contents indented under the chevron.
    <Disclosure
      className="text-sm"
      contentClassName="grid gap-3 pl-7.5"
      defaultOpen
      key="filled"
      summary={
        profileDetails.length
          ? "Details for your browser"
          : hasFormContent
            ? "What Apply filled in"
            : "Application record"
      }
    >
      {details.application.state === "ready" && card?.intermediateSaved ? (
        <p className="text-foreground-soft">
          Earlier answers or attachments were saved on the employer’s site.
          Review the form before you send.
        </p>
      ) : null}
      {receiptBlock}
      {choiceNote}
      <SendHistory details={details} />
      <PostSendPageEvidence details={details} />
      {filledLine}
      <FilledResumeEvidence
        resume={resume}
        details={details}
        card={card}
        resumeAttachment={resumeAttachment}
        recordedHost={recordedHost}
        otherFilesList={otherFilesList}
        profileDetails={profileDetails}
      />
      {waiting}
      {card?.letter || details.letterEdit ? (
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
    </Disclosure>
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
