import { HintTip } from "@renderer/components/ui/tooltip";
import { lazy, Suspense, useCallback, useState, type ReactNode } from "react";
import type {
  ApplicationAfterPressObservation,
  ApplicationAttachmentReceipt,
  ApplicationDetails,
  ApplicationReviewAttachment,
  ApplicationReviewAnswer,
  ApplicationReviewCard,
  SentResume,
  JobDetail,
} from "@nestor/contracts";
import {
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Paperclip,
  Search,
} from "lucide-react";
import { Badge } from "@renderer/components/ui/badge";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { useJobFinderOverlayOwnership } from "@renderer/features/job-finder/lib/job-finder-overlay-ownership";
import { JobPosting } from "./job-posting";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { Input } from "@renderer/components/ui/input";
import { Textarea } from "@renderer/components/ui/textarea";
import { useToast } from "@renderer/components/ui/toast";
import {
  CopyButton,
  CopyIconButton,
} from "@renderer/features/job-finder/components/copy-button";
import { StatusBadge } from "@renderer/features/job-finder/components/status-badge";
import { isUnfilledDeclinedApplication } from "@renderer/features/job-finder/lib/application-work-state";
import {
  LEVEL_HINT,
  LEVEL_LABEL,
} from "@renderer/features/shortlisted/resume-format";
import {
  formatReviewGrounding,
  formatReviewLabel,
} from "@renderer/features/needs-you/handoff-text";
import { cn } from "@renderer/lib/cn";
import { formProgress } from "./form-progress";
import {
  evidenceDestination,
  evidenceSource,
  formatReceiptMoment,
  hasRecordedChecker,
  isReopenedForCheck,
  receiptBasis,
  receiptCheckPages,
  receiptCheckSource,
  receiptCheckedBy,
  unavailableReceiptSources,
} from "./receipt-basis";
import { formatWhen } from "./tracker-format";

const ArchivedPdfPreview = lazy(() => import("./archived-pdf-preview"));

/**
 * A multi-select answer is stored as a JSON list of its exact options so an
 * option containing a comma keeps its identity. Show it as the plain list
 * the person chose; any other answer is shown exactly as stored.
 */
function reviewAnswerText(answer: string): string {
  if (!answer.startsWith("[")) return answer;
  try {
    const choices: unknown = JSON.parse(answer);
    return Array.isArray(choices) &&
      choices.length > 0 &&
      choices.every((choice) => typeof choice === "string")
      ? choices.join(", ")
      : answer;
  } catch {
    return answer;
  }
}

/** The host of the page the run recorded, as its address shows it. */
function pageHost(url: string | null): string | null {
  if (!url) return null;
  const host = URL.parse(url)?.host;
  return host ? host.replace(/^www\./u, "") : null;
}

/** The record's sections (`data-record-section`), for the detail's jump links. */
export type RecordSection = "sent" | "resume" | "letter" | "answers";

/** A subsection heading inside the record: small, set, never a box. */
function Subheading(props: {
  children: ReactNode;
  count?: string;
  aside?: ReactNode;
}) {
  return (
    <div className="flex min-h-8 min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <h4
        className="text-(length:--text-small) font-semibold text-foreground outline-none"
        tabIndex={-1}
      >
        {props.children}
        {/* A real space, so the heading reads "Recorded answers 26". */}
        {props.count ? " " : null}
        {props.count ? (
          <span className="ml-1.5 font-normal tabular-nums text-foreground-muted">
            {props.count}
          </span>
        ) : null}
      </h4>
      {props.aside}
    </div>
  );
}

const SHOW_FILE_LABEL =
  typeof navigator !== "undefined" && /^Mac/u.test(navigator.platform)
    ? "Show in Finder"
    : "Show in folder";

const RESUME_PROVENANCE_LABEL = {
  verified_sent_pdf: "Archived PDF matches the form attachment",
  verified_sent_docx: "Archived Word file matches the form attachment",
  archived_attachment_unconfirmed: "Archived resume — attachment unconfirmed",
  archived_no_pdf_upload_recorded: "Archived resume — no PDF upload recorded",
  unavailable: "Archived PDF unavailable on this computer",
} satisfies Record<SentResume["provenance"], string>;

function isDocxFileName(fileName: string | null | undefined): boolean {
  return Boolean(fileName && /\.docx$/iu.test(fileName));
}

function resumeProvenanceLabel(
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

function AttachmentEvidence({ file }: { file: ApplicationReviewAttachment }) {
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
function isSharedProfileResume(
  receipt: ApplicationAttachmentReceipt | undefined,
): boolean {
  return (
    receipt?.mode === "stored_profile" && receipt.fileInputObserved === false
  );
}

function AttachmentNote({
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

function ResumeFile(props: {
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
}) {
  const { resume, attachmentReceipt, id } = props;
  const [previewOpen, setPreviewOpen] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState<"open" | "reveal" | null>(null);
  const markUnavailable = useCallback(() => setUnavailable(true), []);
  const { showToast } = useToast();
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
  const preparedCopy = props.reportedWithoutSnapshot && available && !isVerified;
  const siteCopy = attachmentReceipt?.mode === "stored_profile" && !isVerified;
  const sharedProfile = siteCopy && isSharedProfileResume(attachmentReceipt);
  // Beside a site's own résumé, Nestor's copy is only a reference. With no
  // copy to show, the site's résumé is the whole record.
  const showPreparedCopy =
    !siteCopy ||
    available ||
    Boolean(resume?.fileName || props.earlierPdfUpload);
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
      {sharedProfile ? (
        <div className="grid min-w-0 gap-1" data-shared-profile-resume>
          <p className="min-w-0 wrap-anywhere font-medium">
            {props.sent === false ? "Uses" : "Sent via"} your shared{" "}
            {props.host ? `${props.host} ` : "site "}profile résumé
          </p>
          <AttachmentNote receipt={attachmentReceipt} />
          <p className="wrap-anywhere text-xs text-foreground-soft">
            This form had no file upload control of its own. The site attaches
            the résumé saved on your profile there.
          </p>
        </div>
      ) : siteCopy ? (
        <div className="grid gap-1">
          <p className="font-medium">Saved résumé used on the site</p>
          <AttachmentNote receipt={attachmentReceipt} />
        </div>
      ) : null}
      {/* A quiet well, not a third box: the panel is the only frame. */}
      {showPreparedCopy ? (
      <div className="grid min-w-0 gap-3 rounded-(--radius-field) bg-(--surface-well) p-3">
        <div
          className={cn(
            "flex min-w-0 gap-3",
            resume?.fileName ||
              resume?.level ||
              props.attachment ||
              !siteCopy && attachmentReceipt ||
              preparedCopy ||
              (siteCopy && available) ||
              (resume &&
                "matchesPreflightHash" in resume &&
                resume.matchesPreflightHash) ||
              props.earlierPdfUpload
              ? "items-start"
              : "items-center",
          )}
        >
          <span
            aria-hidden="true"
            className="flex size-9 shrink-0 items-center justify-center rounded-(--radius-small) bg-(--surface-panel-raised) text-foreground-soft"
          >
            <FileText className="size-4.5" />
          </span>
          <div className="grid min-w-0 flex-1 gap-0.5">
            {resume?.fileName || resume?.level ? (
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                {resume?.fileName ? (
                  <p className="min-w-0 font-semibold break-all text-foreground">
                    {resume.fileName}
                  </p>
                ) : null}
                {resume?.level ? (
                  <Badge
                    className="shrink-0"
                    data-resume-level={resume.level}
                    title={LEVEL_HINT[resume.level]}
                  >
                    {LEVEL_LABEL[resume.level]}
                  </Badge>
                ) : null}
              </div>
            ) : null}
            <div role="status">
              <StatusBadge
                className="text-left"
                tone={isVerified ? "positive" : "neutral"}
              >
                {preparedCopy || (siteCopy && available)
                  ? "Copy prepared by Nestor"
                  : siteCopy
                    ? "Nestor’s prepared copy unavailable"
                    : resumeProvenanceLabel(displayProvenance, isWordFile)}
              </StatusBadge>
            </div>
            {props.attachment ? (
              <AttachmentEvidence file={props.attachment} />
            ) : null}
            {!siteCopy ? <AttachmentNote receipt={attachmentReceipt} /> : null}
            {preparedCopy ? (
              <p className="text-xs text-foreground-soft">
                You confirmed the application was sent. Nestor can’t verify which résumé you used.
              </p>
            ) : siteCopy && available ? (
              <p className="text-xs text-foreground-soft">
                {sharedProfile
                  ? "For reference only, not uploaded. The site sent your profile résumé; the two files may differ."
                  : "The site used its saved résumé. The two files may differ."}
              </p>
            ) : resume &&
            "matchesPreflightHash" in resume &&
            resume.matchesPreflightHash ? (
              <p className="text-xs text-foreground-soft">
                {isWordFile
                  ? "This Word file matches the resume selected before submission."
                  : "This PDF matches the resume selected before submission."}
              </p>
            ) : null}
            {props.earlierPdfUpload ? (
              <p className="wrap-anywhere text-xs text-foreground-soft">
                {props.earlierPdfUpload.fileName} was recorded as a{" "}
                {isDocxFileName(props.earlierPdfUpload.fileName)
                  ? "Word résumé"
                  : "PDF"}{" "}
                upload before this send, on attempt{" "}
                {props.earlierPdfUpload.attempt} ·{" "}
                {formatWhen(props.earlierPdfUpload.recordedAt)}
              </p>
            ) : null}
          </div>
        </div>
        {available ? (
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => void act("open")}
              disabled={busy !== null}
              pending={busy === "open"}
              size="toolbar"
              variant="outline"
            >
              <ExternalLink aria-hidden />
              {isWordFile ? "Open Word file" : "Open PDF"}
            </Button>
            <Button
              onClick={() => void act("reveal")}
              disabled={busy !== null}
              pending={busy === "reveal"}
              size="toolbar"
              variant="ghost"
            >
              <FolderOpen aria-hidden />
              {SHOW_FILE_LABEL}
            </Button>
          </div>
        ) : null}
      </div>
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

/** Letter text, a few lines first: the whole of it is one press away. */
function LetterText(props: { text: string; marker?: string }) {
  const [full, setFull] = useState(false);
  const long = props.text.length > 420 || props.text.split("\n").length > 6;
  return (
    <>
      <p
        className={cn(
          "max-w-prose whitespace-pre-wrap wrap-anywhere text-foreground",
          long && !full && "line-clamp-6",
        )}
        data-cover-letter={props.marker ?? ""}
      >
        {props.text}
      </p>
      {long ? (
        <Button
          aria-expanded={full}
          className="justify-self-start px-0"
          onClick={() => setFull((value) => !value)}
          size="xs"
          variant="link"
        >
          {full ? "Show less" : "Show the whole letter"}
        </Button>
      ) : null}
    </>
  );
}

/** Each field the run put the letter in: typed into a box, or a file it attached. */
export function letterPlacements(
  letter: NonNullable<ApplicationReviewCard["letter"]>,
  files: readonly ApplicationReviewAttachment[],
): string[] {
  return [...new Set(letter.fields ?? [])].map((field) => {
    const file = files.find((entry) => entry.field === field);
    return file
      ? `Attached as ${file.fileName} to “${field}”`
      : `Typed into “${field}”`;
  });
}

const WIN_ANSI_EXTRAS: Readonly<Record<string, number>> = {
  "\u20AC": 0x80,
  "\u2026": 0x85,
  "\u2018": 0x91,
  "\u2019": 0x92,
  "\u201C": 0x93,
  "\u201D": 0x94,
  "\u2022": 0x95,
  "\u2013": 0x96,
  "\u2014": 0x97,
};

function escapePdfWinAnsi(line: string): string {
  let out = "";
  for (const ch of line) {
    if (ch === "\\" || ch === "(" || ch === ")") {
      out += `\\${ch}`;
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code <= 0x7e) {
      out += ch;
      continue;
    }
    if (code === 0xa0) {
      out += " ";
      continue;
    }
    const extra = WIN_ANSI_EXTRAS[ch];
    if (extra !== undefined) {
      out += `\\${extra.toString(8).padStart(3, "0")}`;
      continue;
    }
    if (code >= 0xa1 && code <= 0xff) {
      out += `\\${code.toString(8).padStart(3, "0")}`;
      continue;
    }
    const ascii = ch.normalize("NFKD").replace(/[^\x20-\x7e]/gu, "");
    if (ascii) {
      for (const fallback of ascii) {
        out +=
          fallback === "\\" || fallback === "(" || fallback === ")"
            ? `\\${fallback}`
            : fallback;
      }
    }
  }
  return out;
}

function wrapCoverLetterLines(text: string, maxChars = 82): string[] {
  const lines: string[] = [];
  for (const rawParagraph of text.replace(/\r\n?/gu, "\n").split("\n")) {
    const paragraph = rawParagraph.trimEnd();
    if (!paragraph.trim()) {
      lines.push("");
      continue;
    }
    const words = paragraph.split(/\s+/u).filter(Boolean);
    let current = "";
    for (const word of words) {
      if (!current) {
        if (word.length <= maxChars) {
          current = word;
        } else {
          for (let i = 0; i < word.length; i += maxChars) {
            const slice = word.slice(i, i + maxChars);
            if (i + maxChars < word.length) lines.push(slice);
            else current = slice;
          }
        }
      } else if (current.length + 1 + word.length <= maxChars) {
        current = `${current} ${word}`;
      } else {
        lines.push(current);
        if (word.length <= maxChars) {
          current = word;
        } else {
          current = "";
          for (let i = 0; i < word.length; i += maxChars) {
            const slice = word.slice(i, i + maxChars);
            if (i + maxChars < word.length) lines.push(slice);
            else current = slice;
          }
        }
      }
    }
    if (current) lines.push(current);
  }
  return lines.length > 0 ? lines : [""];
}

/**
 * Pure client-side PDF 1.4 generator for cover letters: US Letter pages,
 * WinAnsi-encoded Type1 Helvetica, word-wrapped paragraphs, and exact xref
 * byte offsets. Never requires Node or Electron primitives in the renderer.
 */
export function buildCoverLetterPdfBytes(text: string): Uint8Array<ArrayBuffer> {
  const linesPerPage = 44;
  const wrapped = wrapCoverLetterLines(text);
  const pages: string[][] = [];
  for (let offset = 0; offset < wrapped.length; offset += linesPerPage) {
    pages.push(wrapped.slice(offset, offset + linesPerPage));
  }
  const pageObjectIds = pages.map((_, index) => 4 + index * 2);
  const objects: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  ];
  pages.forEach((pageLines, index) => {
    const contentId = 5 + index * 2;
    const ops = [
      "BT",
      "/F1 11 Tf",
      "15.5 TL",
      "60 732 Td",
      ...pageLines.map((line, lineIndex) =>
        lineIndex === 0
          ? `(${escapePdfWinAnsi(line)}) Tj`
          : `T* (${escapePdfWinAnsi(line)}) Tj`,
      ),
      "ET",
    ].join("\n");
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    objects.push(`<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`);
  });
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  objects.forEach((object, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  const buffer = new ArrayBuffer(pdf.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < pdf.length; i += 1) {
    bytes[i] = pdf.charCodeAt(i);
  }
  return bytes;
}

export function coverLetterPdfFileName(
  details: ApplicationDetails,
  files: readonly ApplicationReviewAttachment[],
  letter: ApplicationReviewCard["letter"],
): string {
  const fields = new Set(letter?.fields ?? []);
  const attachedPdf = files.find(
    (file) => fields.has(file.field) && /\.pdf$/iu.test(file.fileName),
  );
  if (attachedPdf?.fileName.trim()) {
    return attachedPdf.fileName.trim().replace(/[/\\]/gu, "-");
  }
  const slug = (details.application.company || "application")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return `${slug || "application"}-cover-letter.pdf`;
}

/**
 * The letter this application asked for, as the run recorded it on the form:
 * where it went, what it was written from, and, before sending, the person's
 * own correction. A saved correction goes on the form at the next fill or
 * send; until then the record keeps showing what is on the form.
 */
function CoverLetter(props: {
  letter: ApplicationReviewCard["letter"];
  files: readonly ApplicationReviewAttachment[];
  details: ApplicationDetails;
  sent: boolean;
  editable?: boolean;
}) {
  const { letter, details } = props;
  const { showToast } = useToast();
  const [savedHere, setSavedHere] = useState<{
    text: string;
    savedAt: string;
  } | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recorded = letter?.text ?? null;
  const savedEdit = props.sent ? null : (savedHere ?? details.letterEdit ?? null);
  const pending =
    savedEdit && savedEdit.text.trim() !== recorded?.trim() ? savedEdit : null;
  const current = pending?.text ?? recorded;
  if (!current) return null;
  const placements = letter ? letterPlacements(letter, props.files) : [];
  const groundedIn = formatReviewGrounding(
    letter?.groundedIn,
    "the letter written for this application",
    details,
  );
  async function save(text: string) {
    setSaving(true);
    setError(null);
    try {
      const result = await window.nestor.jobFinder.saveApplicationLetter({
        id: details.application.id,
        text,
      });
      if (!result.saved) {
        setError(result.reason ?? "The letter wasn’t saved.");
        return;
      }
      setSavedHere({ text: text.trim(), savedAt: new Date().toISOString() });
      setDraft(null);
      showToast({ title: "Letter saved for this application." });
    } catch {
      setError("The letter wasn’t saved. Try again.");
    } finally {
      setSaving(false);
    }
  }
  function downloadPdf(letterText: string) {
    try {
      const bytes = buildCoverLetterPdfBytes(letterText);
      const blob = new Blob([bytes], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = coverLetterPdfFileName(details, props.files, letter);
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1_000);
      }
    } catch {
      showToast({
        title: "Couldn’t export the cover letter PDF.",
        tone: "warning",
      });
    }
  }
  return (
    <section
      aria-label="Cover letter"
      className="grid min-w-0 gap-1.5"
      data-record-section="letter"
      data-letter-edit-pending={pending ? true : undefined}
    >
      <Subheading
        aside={
          <div className="flex flex-wrap items-center gap-1">
            <CopyButton
              label="Copy letter"
              size="toolbar"
              text={current}
              variant="ghost"
            />
            <Button
              onClick={() => downloadPdf(current)}
              size="toolbar"
              type="button"
              variant="ghost"
            >
              <Download aria-hidden />
              Download PDF
            </Button>
          </div>
        }
      >
        Cover letter
      </Subheading>
      {letter?.reviewReason ? (
        <p className="text-xs text-foreground-soft">{letter.reviewReason}</p>
      ) : null}
      {draft !== null ? (
        <div className="grid min-w-0 gap-2" data-letter-editor>
          <Textarea
            aria-label="Edit cover letter"
            className="min-h-64 max-w-prose resize-y"
            maxLength={12_000}
            onChange={(event) => setDraft(event.target.value)}
            value={draft}
          />
          {error ? (
            <p className="text-xs text-(--warning-text)" role="alert">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={saving || !draft.trim()}
              onClick={() => void save(draft)}
              size="compact"
            >
              {saving ? "Saving…" : "Save letter"}
            </Button>
            <Button
              disabled={saving}
              onClick={() => {
                setDraft(null);
                setError(null);
              }}
              size="compact"
              variant="ghost"
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <>
          {pending ? (
            <p className="text-xs text-foreground-soft" data-letter-edit-note>
              Your edit, saved {formatWhen(pending.savedAt)}. Apply puts it on
              the form in place of the earlier letter when it next fills or
              sends this application.
            </p>
          ) : null}
          <LetterText marker={pending ? "edit" : "recorded"} text={current} />
          {props.editable ? (
            <Button
              className="justify-self-start"
              onClick={() => setDraft(current)}
              size="compact"
              variant="outline"
            >
              Edit letter
            </Button>
          ) : null}
        </>
      )}
      {pending && recorded ? (
        <Disclosure className="text-xs" summary="Letter on the form now">
          <LetterText marker="on-form" text={recorded} />
        </Disclosure>
      ) : null}
      {placements.length ? (
        <ul className="grid gap-0.5 text-xs text-foreground-soft" data-letter-fields>
          {placements.map((placement) => (
            <li key={placement}>
              {props.sent ? "Sent · " : ""}
              {placement}
            </li>
          ))}
        </ul>
      ) : null}
      {groundedIn.length ? (
        <Disclosure className="text-xs" summary="What the letter was written from">
          <ul className="grid gap-1" data-letter-grounding>
            {groundedIn.map((entry) => (
              <li className="wrap-anywhere" key={entry}>
                {entry}
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
    </section>
  );
}

/** An internal key such as `profile.workArrangement`, with no words around it. */
const INTERNAL_KEY = /^[a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_-]+)*$/u;

/**
 * The recorded source in words. Known fact keys get their profile names; any
 * other bare internal key is spelled out ("profile work arrangement") rather
 * than shown in camelCase. Anything else is kept exactly as recorded.
 */
function readableSource(
  answer: ApplicationReviewAnswer,
  details: ApplicationDetails,
): string {
  const source =
    formatReviewGrounding([answer.source], answer.source, details)[0] ??
    formatReviewLabel(answer.source, answer.source, details);
  if (!INTERNAL_KEY.test(source) || !/[.A-Z_]/u.test(source)) return source;
  return source
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replace(/[._-]+/gu, " ")
    .toLowerCase()
    .trim();
}

/**
 * Where the record says an answer came from, in the run's own words. A stored
 * profile fact or saved answer the run cited reads "based on …". An answer
 * Apply chose for this application, a value shown on the form, and a value
 * recorded without a source each keep the phrase the run recorded. Nothing
 * here is inferred from the question or the value.
 */
function answerAttribution(
  answer: ApplicationReviewAnswer,
  details: ApplicationDetails,
): string {
  const source = readableSource(answer, details);
  const storedSource =
    !answer.written &&
    (answer.sourceId?.startsWith("profile.") ||
      answer.sourceId?.startsWith("answerLibrary.")) &&
    answer.source !== "chosen for this application";
  return storedSource ? `based on ${source}` : source;
}

function AnswerRow(props: {
  answer: ApplicationReviewAnswer;
  details: ApplicationDetails;
  sent: boolean;
  profileOnly?: boolean;
}) {
  const { answer, details } = props;
  const text = reviewAnswerText(answer.answer);
  const question = formatReviewLabel(answer.question, answer.source, details);
  const groundedIn = formatReviewGrounding(
    answer.groundedIn,
    answer.source,
    details,
  );
  return (
    <div
      className={cn(
        "group/copy grid min-w-0 gap-0.5",
        props.sent && "py-2.5 first:pt-0 last:pb-0",
      )}
      data-answer={props.profileOnly ? undefined : true}
      data-profile-detail={props.profileOnly || undefined}
    >
      <dt className="pr-8 text-foreground-soft">{question}</dt>
      <dd className="relative min-w-0 pr-8 whitespace-pre-wrap wrap-anywhere text-foreground">
        {text}
        {/* Profile details to copy are introduced as coming from the profile.
            Real spaces keep the value and its source apart when read aloud. */}
        {props.profileOnly ? null : (
          <>
            {" "}
            <span
              className="ml-1.5 text-xs text-foreground-muted"
              data-answer-source
            >
              {answerAttribution(answer, details)}
            </span>
          </>
        )}
        {groundedIn.length > 0 ? " " : null}
        {groundedIn.length > 0 ? (
          <span className="block text-xs text-foreground-muted">
            Based on {groundedIn.join(" · ")}
          </span>
        ) : null}
        {/* Beside the answer it copies, in the row's right gutter. */}
        <CopyIconButton
          accessibleName={`answer to “${question}”`}
          className="absolute -top-0.5 right-1"
          text={text}
        />
      </dd>
    </div>
  );
}

function RecordedAnswers({
  answers,
  details,
  sent,
}: {
  answers: ApplicationReviewAnswer[];
  details: ApplicationDetails;
  sent: boolean;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const matching = needle
    ? answers.filter((item) =>
        (item.question + "\n" + reviewAnswerText(item.answer))
          .toLowerCase()
          .includes(needle),
      )
    : answers;
  // Every answer, whatever the search shows: the whole form in one paste.
  const allText = answers
    .map(
      (item) =>
        formatReviewLabel(item.question, item.source, details) +
        "\n" +
        reviewAnswerText(item.answer),
    )
    .join("\n\n");
  // The run records every field it filled on the site's pages, which on a
  // job board can include signing up and the board's own profile.
  const recordedFieldsNote = (
    <p className="text-xs text-foreground-soft" data-recorded-fields-note>
      Fields Apply recorded on the site’s pages for this job. They can include
      account sign-up and site profile fields, not only answers sent to the
      employer.
    </p>
  );
  return (
    <section
      aria-label="Recorded answers"
      className="grid min-w-0 gap-2"
      data-record-section="answers"
    >
      {sent ? (
        <>
          <Subheading
            aside={
              <CopyButton
                accessibleName="answers"
                label="Copy all"
                size="toolbar"
                text={allText}
                variant="ghost"
              />
            }
            count={
              needle
                ? `${matching.length} of ${answers.length}`
                : String(answers.length)
            }
          >
            Recorded answers
          </Subheading>
          {recordedFieldsNote}
          {answers.length > 3 ? (
            <label className="relative min-w-0">
              <Search
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-foreground-muted"
              />
              <Input
                aria-label="Search recorded answers"
                className="h-8 pl-8"
                type="search"
                placeholder="Search questions or answers"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
          ) : null}
        </>
      ) : (
        recordedFieldsNote
      )}
      {!matching.length ? (
        <p role="status" className="py-2 text-sm text-foreground-soft">
          No matching answers.
        </p>
      ) : (
        <dl
          className={
            sent
              ? // A long form scrolls in place, so the job and the timeline
                // below stay a short scroll away.
                "grid max-h-[28rem] divide-y divide-(--surface-panel-border) overflow-y-auto overscroll-contain"
              : "grid gap-2"
          }
        >
          {matching.map((answer, index) => (
            <AnswerRow
              answer={answer}
              details={details}
              key={answer.fieldKey ?? `${answer.question}:${index}`}
              sent={sent}
            />
          ))}
        </dl>
      )}
    </section>
  );
}

// The ledger's outcome, as recorded. What it rests on is the timing line and
// each note's source, never a verdict read from the notes' words.
const OUTCOME_LABEL = {
  submitted: "Recorded as sent",
  not_submitted: "Not sent",
  outcome_uncertain: "Not sure it went through",
} as const;

const OUTCOME_TONE = {
  submitted: "positive",
  not_submitted: "neutral",
  outcome_uncertain: "warning",
} as const;

/**
 * Whether the record shows at all, and whether it is a send. Shared with the
 * detail, whose jump links name only the sections the record draws.
 */
export function describeRecord(details: ApplicationDetails): {
  sent: boolean;
  card: ApplicationReviewCard | null;
  profileDetails: ApplicationReviewAnswer[];
  hasFormContent: boolean;
} | null {
  const { reviewCard: card, receipt, application } = details;
  // Only what reached a form: before any page was filled (a run that could
  // not open the job's page) the resume alone was listed under "What Apply
  // filled in", beside "Nothing was sent".
  if (
    !card &&
    !receipt &&
    application.state !== "submitted" &&
    !application.submittedAt
  )
    return null;
  const { answers, profileDetails, hasFormContent } = formProgress(card);
  if (
    (application.state === "skipped" ||
      application.state === "blocked" ||
      application.state === "stopped" ||
      isUnfilledDeclinedApplication(details)) &&
    !receipt &&
    !hasFormContent &&
    !profileDetails.length
  )
    return null;
  const sent =
    receipt?.outcome === "submitted" ||
    (!receipt &&
      (application.state === "submitted" || application.submittedAt !== null));
  return {
    sent,
    card: card ? { ...card, answers } : null,
    profileDetails,
    hasFormContent,
  };
}

/**
 * Finds the original confirmed-send timestamp for a re-confirmed receipt so
 * attempt, original sent, and later check dates stay distinct on screen.
 */
function originalSentAtForReceipt(
  details: ApplicationDetails,
  receipt: NonNullable<ApplicationDetails["receipt"]>,
): string | null {
  if (receipt.outcome !== "submitted") return null;
  const sameCallSubmitted = (details.sendHistory ?? []).filter(
    (entry) =>
      entry.idempotencyKey === receipt.idempotencyKey &&
      entry.outcome === "submitted",
  );
  const earliest = sameCallSubmitted[0];
  if (earliest && earliest.id !== receipt.id) {
    return earliest.verifiedAt ?? earliest.attemptedAt;
  }
  return details.application.submittedAt;
}

/**
 * The words the person typed when reopening, from the format the reopen
 * record writes ("…for checking: <their note>", or an older build's
 * `Their note: “…”`). The rest of that summary is Nestor's wording, so the
 * top-level view shows only their note. Raw evidence stays verbatim inside
 * Send history.
 */
function extractReopenUserNote(
  summary: string,
): { text: string; typedByPerson: boolean } | null {
  const trimmed = summary.trim();
  const modern = /^The person reopened this send for checking:\s*(.+)$/u.exec(
    trimmed,
  );
  if (modern?.[1]?.trim())
    return { text: modern[1].trim(), typedByPerson: true };
  const legacy = /Their note:\s*[“"](.+)[”"]\s*$/u.exec(trimmed);
  if (legacy?.[1]?.trim())
    return { text: legacy[1].trim(), typedByPerson: true };
  if (trimmed.startsWith("The person reopened this send for checking")) {
    return null;
  }
  return trimmed ? { text: trimmed, typedByPerson: false } : null;
}

export interface PostSendPageEvidenceItem {
  pageText: string;
  title: string | null;
  pageUrl: string | null;
  observedAt: string | null;
  headings: readonly string[];
}

type ApplicationDetailsWithPostSendEvidence = ApplicationDetails & {
  postSendPages?: readonly ApplicationAfterPressObservation[] | undefined;
  postSendEvidence?: readonly ApplicationAfterPressObservation[] | undefined;
  afterPress?: readonly ApplicationAfterPressObservation[] | undefined;
  confirmationPageText?: string | null | undefined;
  pageText?: string | null | undefined;
};

/**
 * Extracts persisted post-send employer pageText evidence from application
 * details (post-press page observations, receipt evidence pageText, or raw
 * post-submit page detail not already shown verbatim in evidence summaries).
 */
export function extractPostSendPageEvidence(
  details: ApplicationDetails,
): PostSendPageEvidenceItem[] {
  const extended = details as ApplicationDetailsWithPostSendEvidence;
  const items: PostSendPageEvidenceItem[] = [];
  const seen = new Set<string>();
  const add = (item: PostSendPageEvidenceItem) => {
    const text = item.pageText.trim();
    if (!text || seen.has(text)) return;
    seen.add(text);
    items.push({ ...item, pageText: text });
  };

  const observationLists = [
    extended.postSendPages,
    extended.postSendEvidence,
    extended.afterPress,
  ];
  for (const list of observationLists) {
    if (!list) continue;
    for (const obs of list) {
      if (obs && typeof obs.pageText === "string" && obs.pageText.trim()) {
        add({
          pageText: obs.pageText,
          title: obs.title?.trim() || null,
          pageUrl: obs.pageUrl?.trim() || null,
          observedAt: obs.observedAt?.trim() || null,
          headings: obs.headings ?? [],
        });
      }
    }
  }

  for (const direct of [extended.confirmationPageText, extended.pageText]) {
    if (typeof direct === "string" && direct.trim()) {
      add({
        pageText: direct,
        title: null,
        pageUrl: null,
        observedAt: details.receipt?.verifiedAt ?? details.receipt?.attemptedAt ?? null,
        headings: [],
      });
    }
  }

  const receipts = [
    ...(details.receipt ? [details.receipt] : []),
    ...(details.otherSendReceipts ?? []),
  ];
  for (const receipt of receipts) {
    const shownSummaries = new Set(
      receipt.evidence.map((entry) => entry.summary.trim()),
    );
    for (const entry of receipt.evidence) {
      const record = entry as Record<string, unknown>;
      if (typeof record.pageText === "string" && record.pageText.trim()) {
        add({
          pageText: record.pageText,
          title: null,
          pageUrl: evidenceDestination(entry),
          observedAt: entry.observedAt,
          headings: [],
        });
      }
    }
    const detailText = receipt.browserAction?.detail?.trim();
    if (detailText && !shownSummaries.has(detailText)) {
      add({
        pageText: detailText,
        title: null,
        pageUrl: receipt.evidence[0]
          ? evidenceDestination(receipt.evidence[0])
          : null,
        observedAt: receipt.verifiedAt ?? receipt.attemptedAt,
        headings: [],
      });
    }
  }

  return items;
}

function PostSendPageEvidence({ details }: { details: ApplicationDetails }) {
  const items = extractPostSendPageEvidence(details);
  if (items.length === 0) return null;
  return (
    <Disclosure
      className="text-xs"
      contentClassName="grid gap-2.5 pt-1"
      summary={
        items.length === 1
          ? "Employer confirmation page"
          : `Employer confirmation page (${items.length})`
      }
      summaryClassName="-ml-2"
    >
      <div className="grid gap-2.5" data-post-send-evidence>
        {items.map((item, index) => {
          const meta = [
            item.title,
            item.pageUrl ? (pageHost(item.pageUrl) ?? item.pageUrl) : null,
            item.observedAt ? formatWhen(item.observedAt) : null,
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <div
              className="grid min-w-0 gap-1.5 rounded-(--radius-field) bg-(--surface-well) p-3"
              key={`${item.observedAt ?? ""}:${index}`}
            >
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 wrap-anywhere text-xs text-foreground-muted">
                  {meta || "Saved employer page text"}
                </span>
                <CopyButton
                  accessibleName="employer confirmation page text"
                  label="Copy text"
                  size="toolbar"
                  text={item.pageText}
                  variant="ghost"
                />
              </div>
              <div
                className="max-h-64 overflow-auto overscroll-contain whitespace-pre-wrap wrap-anywhere text-(length:--text-small) leading-5 text-foreground-soft"
                data-post-send-page-text
              >
                {item.pageText}
              </div>
            </div>
          );
        })}
      </div>
    </Disclosure>
  );
}

function SendReceipt({
  receipt,
  originalSentAt = null,
  inHistory = false,
  record,
  omitTried = false,
  omitRequestLine = false,
  omitOutcomeBadge = false,
  emailConfirmed = false,
  position,
}: {
  receipt: NonNullable<ApplicationDetails["receipt"]>;
  originalSentAt?: string | null;
  inHistory?: boolean;
  /**
   * In Send history: whether this record is the one the ledger holds in
   * effect now, or one a later revision of the same send replaced.
   */
  record?: "current" | "replaced";
  /** The send's group heading already names when it was tried. */
  omitTried?: boolean;
  /** An earlier revision of this send already showed the same request line. */
  omitRequestLine?: boolean;
  /** EvidenceReview directly above already displays the delivery StatusBadge. */
  omitOutcomeBadge?: boolean;
  emailConfirmed?: boolean;
  /** In Send history: this record's place among its send's records. */
  position?: { index: number; count: number };
}) {
  const reopened = isReopenedForCheck(receipt);
  const basis = receiptBasis(receipt);
  const checkedBy = receiptCheckedBy(receipt);
  // Send history tells apart records written within the same minute.
  const when = inHistory ? formatReceiptMoment : formatWhen;
  const triedText = when(receipt.attemptedAt);
  // When this record was tried, then what it records after that.
  const after: string[] = [];
  if (receipt.outcome === "submitted") {
    const sentText = originalSentAt ? when(originalSentAt) : null;
    const verifiedText = receipt.verifiedAt ? when(receipt.verifiedAt) : null;
    if (sentText && verifiedText && sentText !== verifiedText)
      after.push(`first recorded ${sentText}`);
    if (verifiedText) after.push(`${checkedBy} ${verifiedText}`);
  } else if (reopened) {
    const reopenedAt = receipt.evidence[0]?.observedAt
      ? when(receipt.evidence[0].observedAt)
      : null;
    if (reopenedAt) after.push(`you reopened it ${reopenedAt}`);
  } else if (receipt.outcome === "not_submitted") {
    const checkedAt =
      receipt.verifiedAt ?? receipt.evidence[0]?.observedAt ?? null;
    if (checkedAt) after.push(`${checkedBy} ${when(checkedAt)}`);
  } else {
    const checkedAt = receipt.evidence[0]?.observedAt ?? null;
    const checkedText = checkedAt ? when(checkedAt) : null;
    if (checkedText && checkedText !== triedText)
      after.push(`${checkedBy} ${checkedText}`);
  }
  const timingLine = (
    omitTried ? after : [`Tried ${triedText}`, ...after]
  ).join(" · ");
  // Moments the timing line already gives; an evidence entry observed at
  // another moment says when, in Send history.
  const shownMoments = new Set(
    [receipt.attemptedAt, receipt.verifiedAt, receipt.evidence[0]?.observedAt]
      .filter((value): value is string => Boolean(value))
      .map((value) => when(value)),
  );

  const visibleEvidence = (
    reopened && !inHistory
      ? receipt.evidence.flatMap((entry) => {
          const note = extractReopenUserNote(entry.summary);
          return note
            ? [{ entry, text: note.text, typedByPerson: note.typedByPerson }]
            : [];
        })
      : receipt.evidence.map((entry) => ({
          entry,
          text: entry.summary,
          typedByPerson: false,
        }))
  ).map(({ entry, text, typedByPerson }) => {
    const noted = inHistory ? when(entry.observedAt) : "";
    return {
      id: entry.id,
      kind: entry.kind,
      source: typedByPerson ? "Your note" : evidenceSource(entry, receipt),
      text,
      check: entry.receiptCheck ? receiptCheckSource(entry.receiptCheck) : null,
      pages: entry.receiptCheck ? receiptCheckPages(entry.receiptCheck) : [],
      unavailable: entry.receiptCheck ? unavailableReceiptSources(entry.receiptCheck) : null,
      // Older evidence can point to either the form or the confirmation page.
      destination: entry.kind === "operator_confirmation" ? null : evidenceDestination(entry),
      notedAt: noted && !shownMoments.has(noted) ? noted : null,
    };
  });
  const evidenceList = visibleEvidence.length > 0 ? (
    <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-0.5 border-l-2 border-(--surface-panel-border) pl-3">
      {visibleEvidence.map((entry) => (
        <li
          // Long confirmation quotes and URLs wrap inside the pane
          // instead of pushing it wider than the detail (D1/D2).
          className="min-w-0 wrap-anywhere text-(length:--text-small) leading-5 text-foreground-soft"
          key={entry.id}
          data-evidence-kind={entry.kind}
        >
          {entry.check && <span className="block font-medium">{entry.check}</span>}
          {entry.unavailable && <span className="block">{entry.unavailable}</span>}
          <span className="text-foreground-muted">{entry.source}: </span>
          <span data-evidence-note>{entry.text}</span>
          {entry.pages.map((page) => (
            <span
              className="block truncate text-foreground-muted"
              data-receipt-check-page
              key={page}
              title={page}
            >
              {`Page open during check: ${pageHost(page) ?? page}`}
            </span>
          ))}
          {entry.destination && !entry.pages.includes(entry.destination) && (
            <span
              className="block truncate text-foreground-muted"
              data-evidence-destination
              title={entry.destination}
            >
              {`Recorded page: ${pageHost(entry.destination) ?? entry.destination}`}
            </span>
          )}
          {entry.notedAt && (
            <span className="block text-foreground-muted">{`Noted ${entry.notedAt}`}</span>
          )}
        </li>
      ))}
    </ul>
  ) : null;
  // A record with no recorded checker is shown as recorded, not as a
  // confirmation: it carries no positive weight.
  const tone =
    receipt.outcome === "submitted" && !hasRecordedChecker(receipt)
      ? "neutral"
      : OUTCOME_TONE[receipt.outcome];

  return (
    <div
      className="grid min-w-0 gap-1.5"
      data-submission-receipt
      data-outcome={receipt.outcome}
      data-receipt-basis={basis}
      data-outcome-tone={tone}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        {position ? (
          <span
            className="text-xs tabular-nums text-foreground-muted"
            data-send-history-position={position.index}
          >
            {`Record ${position.index} of ${position.count}`}
          </span>
        ) : null}
        {record ? (
          <span
            className={
              record === "current"
                ? "text-xs font-medium text-foreground"
                : "text-xs text-foreground-muted"
            }
            data-send-history-record={record}
          >
            {record === "current" ? "In effect" : "Replaced"}
          </span>
        ) : null}
        {omitOutcomeBadge ? null : (
          <StatusBadge tone={tone}>
            {reopened ? "Reopened for checking" : OUTCOME_LABEL[receipt.outcome]}
          </StatusBadge>
        )}
        {timingLine ? (
          <span className="text-xs text-foreground-soft">{timingLine}</span>
        ) : null}
      </div>
      {!omitRequestLine && hasFinalSubmitRequest(receipt) ? (
        <p className="text-(length:--text-small) leading-5 text-foreground-soft">
          The browser recorded a submission request. Receipt is unconfirmed.
        </p>
      ) : null}
      {emailConfirmed && basis === "model" && evidenceList ? (
        <Disclosure summary="View AI receipt note" summaryClassName="-ml-2">
          {evidenceList}
        </Disclosure>
      ) : evidenceList}
    </div>
  );
}

function hasFinalSubmitRequest(
  receipt: NonNullable<ApplicationDetails["receipt"]>,
): boolean {
  return (
    receipt.outcome === "outcome_uncertain" &&
    Boolean(
      receipt.browserAction?.requestsAfterClick?.some(
        (request) => request.finalSubmit,
      ),
    )
  );
}

type SendHistoryRecord = NonNullable<ApplicationDetails["sendHistory"]>[number];

/**
 * The ledger's records grouped by send call (one idempotency key is one press
 * of the employer's submit), oldest first. Later records of a call revise
 * that one send; they are not further sends.
 */
export function groupSendHistory(
  history: readonly SendHistoryRecord[],
): SendHistoryRecord[][] {
  const groups = new Map<string, SendHistoryRecord[]>();
  for (const entry of history) {
    const group = groups.get(entry.idempotencyKey);
    if (group) group.push(entry);
    else groups.set(entry.idempotencyKey, [entry]);
  }
  return [...groups.values()];
}

/**
 * Each send's number: its place in the order the sends were made, 1 for the
 * first, whatever order they are listed in. The receipts are listed with the
 * one in effect first and the rest newest first, the send history oldest
 * first; one send has the same number in both.
 */
function sendNumbers(
  receipts: readonly Pick<SendHistoryRecord, "attemptedAt">[],
): number[] {
  const numbers = new Array<number>(receipts.length);
  receipts
    .map((entry, listed) => ({ at: Date.parse(entry.attemptedAt), listed }))
    // Sends recorded at the same moment keep their listed order, later first.
    .sort((a, b) => a.at - b.at || b.listed - a.listed)
    .forEach(({ listed }, made) => {
      numbers[listed] = made + 1;
    });
  return numbers;
}

function countLabel(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * Every ledger record of the application's sends, oldest first, grouped by
 * the send each one belongs to, so the original evidence stays readable after
 * a send is checked, reopened or settled again, and a revision of one send is
 * never read as another send.
 */
function SendHistory({ details }: { details: ApplicationDetails }) {
  const history = details.sendHistory ?? [];
  if (history.length === 0) return null;
  // The ledger names the record in effect for each send. Older payloads
  // without that list fall back to the receipts shown above.
  const current = new Set(
    details.sendHistoryInEffect ??
      [details.receipt, ...(details.otherSendReceipts ?? [])].flatMap(
        (entry) => (entry ? [entry.id] : []),
      ),
  );
  const groups = groupSendHistory(history);
  return (
    <Disclosure
      summary={`Send history (${countLabel(
        groups.length,
        "send attempt",
        "send attempts",
      )}, ${countLabel(history.length, "record", "records")})`}
      summaryClassName="-ml-2"
    >
      <ol className="grid gap-4" data-send-history>
        {groups.map((group, index) => {
          const first = group[0]!;
          // Only a send whose record in effect is known gets in effect and
          // replaced labels; the rest are shown as recorded.
          const known = group.some((entry) => current.has(entry.id));
          return (
            <li
              key={first.idempotencyKey}
              className="grid min-w-0 gap-2"
              data-send-history-attempt={index + 1}
            >
              <p className="text-xs font-medium text-foreground">
                {groups.length > 1
                  ? `Send attempt ${index + 1} of ${groups.length}`
                  : "Send attempt"}
                <span className="font-normal text-foreground-soft">
                  {` · tried ${formatReceiptMoment(first.attemptedAt)}`}
                  {group.length > 1
                    ? ` · ${group.length} revisions of one record`
                    : ""}
                </span>
              </p>
              <ol className="grid gap-2.5">
                {group.map((entry, revision) => {
                  const previous = group[revision - 1];
                  return (
                    <li key={entry.id} data-send-history-entry={entry.outcome}>
                      <SendReceipt
                        inHistory
                        receipt={entry}
                        {...(group.length > 1
                          ? {
                              position: {
                                index: revision + 1,
                                count: group.length,
                              },
                            }
                          : {})}
                        omitTried={entry.attemptedAt === first.attemptedAt}
                        omitRequestLine={
                          previous !== undefined &&
                          hasFinalSubmitRequest(previous)
                        }
                        {...(known
                          ? {
                              record: current.has(entry.id)
                                ? ("current" as const)
                                : ("replaced" as const),
                            }
                          : {})}
                      />
                    </li>
                  );
                })}
              </ol>
            </li>
          );
        })}
      </ol>
    </Disclosure>
  );
}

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
  if (mode === "no_file_input") return "No upload field observed";
  if (mode === "file_uploaded") return "Upload recorded · file unverified";
  return "Upload not observed";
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
  const verifiedAttachment = verified || file?.provenance === "verified_sent_docx";
  const deliveryHint = uncertain
    ? "Apply couldn’t confirm delivery. Check the site or your email before sending again."
    : delivery === "Send recorded by AI"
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
      variant="outline"
      size={jumps ? "xs" : "compact"}
      onClick={() => setOpen(true)}
    >
      {jumps ? "Compare" : "Review side by side"}
    </Button>
  );
  return (
    <div className="grid min-w-0 gap-3" data-send-evidence>
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
        <HintTip content={deliveryHint}>
          <span className="inline-flex max-w-full rounded-(--radius-badge) focus-ring" tabIndex={deliveryHint ? 0 : undefined}>
            <StatusBadge tone={uncertain ? "warning" : confirmed ? "positive" : "neutral"}>
              {delivery}
            </StatusBadge>
          </span>
        </HintTip>
        <HintTip content={verifiedAttachment
          ? "The archived file matches the résumé selected for this submission. Delivery is tracked separately."
          : null}>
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
              <p className="text-foreground-soft">
                No form answers were recorded.
              </p>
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

export function SentReview(props: { details: ApplicationDetails }) {
  const record = describeRecord(props.details);
  if (!record) return null;
  const { sent, card, profileDetails, hasFormContent } = record;
  const { receipt, mailboxReceipt } = props.details;
  const files = card?.attachments ?? [];
  const resume = props.details.sentResume;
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
  const others = props.details.otherSendReceipts ?? [];
  const receipts = receipt ? [receipt, ...others] : [];
  const numbers = sendNumbers(receipts);
  const unresolved = receipts.filter(
    (entry) =>
      entry.outcome === "outcome_uncertain" &&
      entry.browserAction?.reason !== "awaiting_email_verification",
  );
  const decision = props.details.eligibilityChoice;
  const choiceNote = decision ? (
    <p className="text-xs text-foreground-soft" data-eligibility-choice={decision}>
      {decision === "this_job"
        ? "You chose to apply despite the eligibility conflict for this job only."
        : decision === "always_for_picks"
          ? "You chose Always apply for this job and future jobs you pick."
          : decision === "saved_setting"
            ? "Eligibility setting at the time · Always apply to jobs I pick."
            : "You confirmed applying to this job despite the eligibility conflict."}
    </p>
  ) : null;
  const receiptBlock = receipt ? (
    <div className="grid gap-3">
      {unresolved.length > 1 ? (
        <p
          className="text-sm font-medium"
          data-unconfirmed-send-count={unresolved.length}
        >
          {unresolved.length} unconfirmed sends for this application. Your
          answer applies to all of them.
        </p>
      ) : null}
      {receipts.map((entry, index) => (
        <div key={entry.id ?? index} className="grid gap-1">
          {others.length > 0 ? (
            <span
              className="text-xs text-foreground-soft"
              data-send-attempted-at={entry.attemptedAt}
              data-send-number={numbers[index]}
            >
              Send {numbers[index]} of {receipts.length}
            </span>
          ) : null}
          <SendReceipt
            emailConfirmed={sent && mailboxReceipt?.result === "receipt_observed"}
            omitOutcomeBadge={
              sent &&
              others.length === 0 &&
              !isReopenedForCheck(entry) &&
              entry.outcome === "submitted"
            }
            originalSentAt={originalSentAtForReceipt(props.details, entry)}
            receipt={entry}
          />
        </div>
      ))}
    </div>
  ) : null;

  // The job the fields were recorded for, and the host of the page the run
  // recorded them on. The card's site label names the employer, which need
  // not be the site that showed the form (a job board, say).
  const { title, company } = props.details.application;
  const recordedHost = card ? pageHost(card.pageUrl) : null;
  const filledLine =
    card && hasFormContent ? (
      <p className="text-(length:--text-small) leading-5 text-foreground-soft" data-fields-recorded-for>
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

  const waiting =
    card &&
    props.details.application.state !== "blocked" &&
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

  const visibleAnswers = card?.answers ?? [];
  if (!sent)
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
        {props.details.application.state === "ready" &&
        card?.intermediateSaved ? (
          <p className="text-foreground-soft">
            Earlier answers or attachments were saved on the employer’s site.
            Review the form before you send.
          </p>
        ) : null}
        {receiptBlock}
        {choiceNote}
        <SendHistory details={props.details} />
        <PostSendPageEvidence details={props.details} />
        {filledLine}
        {resume && resume.provenance !== "unavailable" ? (
          <ResumeFile
            key={`${props.details.application.id}:${resume.provenance}:${resume.fileName ?? ""}`}
            attachmentReceipt={card?.attachmentReceipt}
            attachment={resumeAttachment}
            reportedWithoutSnapshot={false}
            id={props.details.application.id}
            resume={resume}
            earlierPdfUpload={props.details.earlierPdfUpload}
            host={recordedHost}
            sent={false}
          />
        ) : null}
        {otherFilesList}
        {(!resume || resume.provenance === "unavailable") &&
        profileDetails.length &&
        props.details.resumeFileName ? (
          <p className="wrap-anywhere text-foreground-soft" data-selected-resume>
            Selected resume · {props.details.resumeFileName}
          </p>
        ) : null}
        {profileDetails.length ||
        card?.attachmentReceipt?.mode !== "no_file_input" ? (
          <AttachmentNote receipt={card?.attachmentReceipt} />
        ) : null}
        {waiting}
        {card?.letter || props.details.letterEdit ? (
          <CoverLetter
            details={props.details}
            editable={
              props.details.application.state !== "running" &&
              props.details.application.state !== "submitting"
            }
            files={card?.attachments ?? []}
            letter={card?.letter ?? null}
            sent={false}
          />
        ) : null}
        {visibleAnswers.length ? (
          <RecordedAnswers
            answers={visibleAnswers}
            details={props.details}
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
                  details={props.details}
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

  return (
    <section
      aria-labelledby={`sent-record-${props.details.application.id}`}
      className="grid min-w-0 gap-5 text-sm"
      data-sent-record
      data-record-section="sent"
    >
      <div className="grid min-w-0 gap-2">
        <h3
          className="font-display text-(length:--text-heading-3) font-semibold text-(--text-headline) outline-none"
          id={`sent-record-${props.details.application.id}`}
          tabIndex={-1}
        >
          Submission record
        </h3>
        {mailboxReceipt?.result === "receipt_observed" ? (
          <p className="flex items-baseline gap-2 text-sm text-foreground" data-mailbox-receipt={mailboxReceipt.result}>
            <span aria-hidden className="inline-flex h-lh items-center self-start">
              <span className="size-1.5 rounded-full bg-(--success-text)" />
            </span>
            <span>
              {mailboxReceipt.receivedAt
                ? <>Email confirmed receipt on <time dateTime={mailboxReceipt.receivedAt}>{formatWhen(mailboxReceipt.receivedAt)}</time>.</>
                : <>Email confirmed receipt. Checked <time dateTime={mailboxReceipt.checkedAt}>{formatWhen(mailboxReceipt.checkedAt)}</time>.</>}
            </span>
          </p>
        ) : null}
        {receiptBlock}
        {choiceNote}
        <SendHistory details={props.details} />
        <PostSendPageEvidence details={props.details} />
        {mailboxReceipt && mailboxReceipt.result !== "receipt_observed" ? (
          <p className="text-sm text-foreground-muted" data-mailbox-receipt={mailboxReceipt.result}>
            No confirmation email found as of <time dateTime={mailboxReceipt.checkedAt}>{formatWhen(mailboxReceipt.checkedAt)}</time>. Some employers don’t send one.
          </p>
        ) : null}
        {!receipt && mailboxReceipt?.result !== "receipt_observed" ? (
          <p className="text-xs text-foreground-soft">
            Marked as submitted. No submission receipt was recorded.
          </p>
        ) : null}
        {filledLine}
        {card?.intendedEmail ? (
          <p className="min-w-0 wrap-anywhere text-xs text-foreground-soft">
            Intended email for this application · {card.intendedEmail}
          </p>
        ) : null}
      </div>
      <ResumeFile
        key={`${props.details.application.id}:${resume?.provenance ?? "none"}:${resume?.fileName ?? ""}`}
        attachmentReceipt={card?.attachmentReceipt}
        attachment={resumeAttachment}
        reportedWithoutSnapshot={!card && !!receipt && receiptBasis(receipt) === "person"}
        id={props.details.application.id}
        resume={resume}
        earlierPdfUpload={props.details.earlierPdfUpload}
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
      {waiting}
      {card?.letter ? (
        <CoverLetter
          details={props.details}
          files={card.attachments}
          letter={card.letter}
          sent
        />
      ) : null}
      {visibleAnswers.length ? (
        <RecordedAnswers
          answers={visibleAnswers}
          details={props.details}
          sent
        />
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
    </section>
  );
}
