import type {
  ApplicationReviewAttachment,
  ApplicationAttachmentReceipt,
  ApplicationDetails,
  SentResume,
} from "@nestor/contracts";

export type RecordedResumeProps = {
  resume: SentResume | null | undefined;
  reportedWithoutSnapshot: boolean;
  attachmentReceipt?: ApplicationAttachmentReceipt | undefined;
  earlierPdfUpload: ApplicationDetails["earlierPdfUpload"];
  id: number;
  attachment: ApplicationReviewAttachment | undefined;
  /** Whether the record is of a send; a form still open reads "Uses". */
  sent?: boolean;
  /** Host of the page the form was recorded on, to name the board. */
  host?: string | null;
};
