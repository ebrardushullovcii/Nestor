import { Suspense, useCallback, useState } from "react";
import type {
  ApplicationAttachmentReceipt,
  SentResume,
} from "@nestor/contracts";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { useToast } from "@renderer/components/ui/toast";
import {
  isDocxFileName,
  isSharedProfileResume,
  AttachmentNote,
} from "./resume-attachment-evidence";
import { Subheading } from "../record/record-heading";
import { ArchivedPdfPreview } from "./lazy-archived-pdf-preview";
import type { RecordedResumeProps } from "./recorded-resume-props";
import { PreparedResumeFile } from "./prepared-resume-file";

export function ResumeFile(props: RecordedResumeProps) {
  const { resume, attachmentReceipt, id } = props;
  const [previewOpen, setPreviewOpen] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState<"open" | "reveal" | null>(null);
  const markUnavailable = useCallback(() => setUnavailable(true), []);
  const { showToast } = useToast();
  const {
    isWordFile,
    displayProvenance,
    sharedProfile,
    siteCopy,
    showPreparedCopy,
    preparedCopy,
    available,
    isVerified,
    canPreviewPdf,
  } = resumeProvenance({ resume, unavailable, props, attachmentReceipt });
  async function act(action: "open" | "reveal") {
    setBusy(action);
    try {
      const api = window.nestor.jobFinder;
      const result = await (action === "open"
        ? api.openApplicationResume({ id })
        : api.revealApplicationResume({ id }));
      if (result === "unavailable") setUnavailable(true);
      else if (result === "failed")
        showToast({
          title: isWordFile
            ? "Couldn’t open the Word file."
            : "Couldn’t open the PDF viewer.",
          tone: "warning",
        });
    } catch {
      showToast({
        title: isWordFile
          ? "Couldn’t access the archived Word file."
          : "Couldn’t access the archived PDF.",
        tone: "warning",
      });
    } finally {
      setBusy(null);
    }
  }
  return (
    <section
      aria-label="Archived resume"
      className="grid min-w-0 gap-2"
      data-record-section="resume"
      data-resume-provenance={displayProvenance}
      data-resume-source={
        sharedProfile ? "shared_profile" : siteCopy ? "site_saved" : undefined
      }
    >
      <Subheading>Resume</Subheading>
      <SiteResumeEvidence
        sharedProfile={sharedProfile}
        props={props}
        attachmentReceipt={attachmentReceipt}
        siteCopy={siteCopy}
      />
      {/* A quiet well, not a third box: the panel is the only frame. */}
      {showPreparedCopy ? (
        <PreparedResumeFile
          resume={resume}
          props={props}
          siteCopy={siteCopy}
          attachmentReceipt={attachmentReceipt}
          preparedCopy={preparedCopy}
          available={available}
          isVerified={isVerified}
          displayProvenance={displayProvenance}
          isWordFile={isWordFile}
          sharedProfile={sharedProfile}
          act={act}
          busy={busy}
        />
      ) : null}
      {canPreviewPdf ? (
        <Disclosure
          summary="Preview PDF"
          summaryClassName="-ml-2"
          open={previewOpen}
          onOpenChange={setPreviewOpen}
        >
          {previewOpen ? (
            <Suspense fallback={<p role="status">Opening the PDF…</p>}>
              <ArchivedPdfPreview id={id} onUnavailable={markUnavailable} />
            </Suspense>
          ) : null}
        </Disclosure>
      ) : null}
      {resume?.textContent ? (
        <Disclosure
          // Without the PDF, the saved words are the record: open them.
          key={String(available)}
          defaultOpen={!available}
          summary="Resume text"
          summaryClassName="-ml-2"
          contentClassName="max-h-72 overflow-auto overscroll-contain rounded-(--radius-field) bg-(--surface-well) p-3 text-(length:--text-small) leading-5 whitespace-pre-wrap wrap-anywhere text-foreground-soft"
        >
          {resume.textContent}
        </Disclosure>
      ) : null}
    </section>
  );
}

function resumeProvenance({
  resume,
  unavailable,
  props,
  attachmentReceipt,
}: {
  resume: SentResume | null | undefined;
  unavailable: boolean;
  props: RecordedResumeProps;
  attachmentReceipt: ApplicationAttachmentReceipt | undefined;
}) {
  const provenance = resume?.provenance ?? "unavailable";
  const displayProvenance: SentResume["provenance"] = unavailable
    ? "unavailable"
    : provenance;
  const isWordFile =
    provenance === "verified_sent_docx" || isDocxFileName(resume?.fileName);
  const available = !unavailable && provenance !== "unavailable";
  const canPreviewPdf = available && !isWordFile;
  const isVerified =
    displayProvenance === "verified_sent_pdf" ||
    displayProvenance === "verified_sent_docx";
  const preparedCopy =
    props.reportedWithoutSnapshot && available && !isVerified;
  const siteCopy = attachmentReceipt?.mode === "stored_profile" && !isVerified;
  const sharedProfile = siteCopy && isSharedProfileResume(attachmentReceipt);
  // Beside a site's own résumé, Nestor's copy is only a reference. With no
  // copy to show, the site's résumé is the whole record.
  const showPreparedCopy =
    !siteCopy ||
    available ||
    Boolean(resume?.fileName || props.earlierPdfUpload);

  return {
    isWordFile,
    displayProvenance,
    sharedProfile,
    siteCopy,
    showPreparedCopy,
    preparedCopy,
    available,
    isVerified,
    canPreviewPdf,
  };
}

function SiteResumeEvidence({
  sharedProfile,
  props,
  attachmentReceipt,
  siteCopy,
}: {
  sharedProfile: boolean;
  props: RecordedResumeProps;
  attachmentReceipt: ApplicationAttachmentReceipt | undefined;
  siteCopy: boolean;
}) {
  return sharedProfile ? (
    <div className="grid min-w-0 gap-1" data-shared-profile-resume>
      <p className="min-w-0 wrap-anywhere font-medium">
        {props.sent === false ? "Uses" : "Sent via"} your shared{" "}
        {props.host ? `${props.host} ` : "site "}profile résumé
      </p>
      <AttachmentNote receipt={attachmentReceipt} />
      <p className="wrap-anywhere text-xs text-foreground-soft">
        This form had no file upload control of its own. The site attaches the
        résumé saved on your profile there.
      </p>
    </div>
  ) : siteCopy ? (
    <div className="grid gap-1">
      <p className="font-medium">Saved résumé used on the site</p>
      <AttachmentNote receipt={attachmentReceipt} />
    </div>
  ) : null;
}
