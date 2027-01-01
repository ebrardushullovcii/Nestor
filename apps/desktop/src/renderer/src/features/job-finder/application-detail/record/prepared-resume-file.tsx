import type {
  ApplicationAttachmentReceipt,
  SentResume,
} from "@nestor/contracts";
import { ExternalLink, FileText, FolderOpen } from "lucide-react";
import { Badge } from "@renderer/components/ui/badge";
import { Button } from "@renderer/components/ui/button";
import { StatusBadge } from "../../shared/notices/status-badge";
import { LEVEL_HINT, LEVEL_LABEL } from "../../shared/resume/resume-format";
import { cn } from "@renderer/lib/cn";
import { formatWhen } from "../timeline/tracker-format";
import {
  isDocxFileName,
  AttachmentNote,
  resumeProvenanceLabel,
  AttachmentEvidence,
} from "./resume-attachment-evidence";
import type { RecordedResumeProps } from "./recorded-resume-props";

export const SHOW_FILE_LABEL =
  typeof navigator !== "undefined" && /^Mac/u.test(navigator.platform)
    ? "Show in Finder"
    : "Show in folder";

export function PreparedResumeFile({
  resume,
  props,
  siteCopy,
  attachmentReceipt,
  preparedCopy,
  available,
  isVerified,
  displayProvenance,
  isWordFile,
  sharedProfile,
  act,
  busy,
}: {
  resume: SentResume | null | undefined;
  props: RecordedResumeProps;
  siteCopy: boolean;
  attachmentReceipt: ApplicationAttachmentReceipt | undefined;
  preparedCopy: boolean;
  available: boolean;
  isVerified: boolean;
  displayProvenance: SentResume["provenance"];
  isWordFile: boolean;
  sharedProfile: boolean;
  act: (action: "open" | "reveal") => Promise<void>;
  busy: "open" | "reveal" | null;
}) {
  const matchesSelectedFile = matchesSelectedResume(resume);
  const hasFileNotes = Boolean(
    props.attachment ||
    (!siteCopy && attachmentReceipt) ||
    preparedCopy ||
    (siteCopy && available) ||
    matchesSelectedFile ||
    props.earlierPdfUpload,
  );
  return (
    <div className="grid min-w-0 gap-3 rounded-(--radius-field) bg-(--surface-well) p-3">
      <div
        className={cn(
          "flex min-w-0 gap-3",
          resume?.fileName || resume?.level || hasFileNotes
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
          <PreparedResumeName resume={resume} />
          <PreparedResumeStatus
            isVerified={isVerified}
            preparedCopy={preparedCopy}
            siteCopy={siteCopy}
            available={available}
            displayProvenance={displayProvenance}
            isWordFile={isWordFile}
          />
          {props.attachment ? (
            <AttachmentEvidence file={props.attachment} />
          ) : null}
          {!siteCopy ? <AttachmentNote receipt={attachmentReceipt} /> : null}
          <PreparedResumeExplanation
            preparedCopy={preparedCopy}
            siteCopy={siteCopy}
            available={available}
            sharedProfile={sharedProfile}
            resume={resume}
            isWordFile={isWordFile}
          />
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
            variant="soft"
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
  );
}

function PreparedResumeName({
  resume,
}: {
  resume: SentResume | null | undefined;
}) {
  return resume?.fileName || resume?.level ? (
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
  ) : null;
}

function PreparedResumeStatus({
  isVerified,
  preparedCopy,
  siteCopy,
  available,
  displayProvenance,
  isWordFile,
}: {
  isVerified: boolean;
  preparedCopy: boolean;
  siteCopy: boolean;
  available: boolean;
  displayProvenance: SentResume["provenance"];
  isWordFile: boolean;
}) {
  return (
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
  );
}

function PreparedResumeExplanation({
  preparedCopy,
  siteCopy,
  available,
  sharedProfile,
  resume,
  isWordFile,
}: {
  preparedCopy: boolean;
  siteCopy: boolean;
  available: boolean;
  sharedProfile: boolean;
  resume: SentResume | null | undefined;
  isWordFile: boolean;
}) {
  return preparedCopy ? (
    <p className="text-xs text-foreground-soft">
      You confirmed the application was sent. Nestor can’t verify which résumé
      you used.
    </p>
  ) : siteCopy && available ? (
    <p className="text-xs text-foreground-soft">
      {sharedProfile
        ? "For reference only, not uploaded. The site sent your profile résumé; the two files may differ."
        : "The site used its saved résumé. The two files may differ."}
    </p>
  ) : matchesSelectedResume(resume) ? (
    <p className="text-xs text-foreground-soft">
      {isWordFile
        ? "This Word file matches the resume selected before submission."
        : "This PDF matches the resume selected before submission."}
    </p>
  ) : null;
}

function matchesSelectedResume(resume: SentResume | null | undefined): boolean {
  return Boolean(
    resume && "matchesPreflightHash" in resume && resume.matchesPreflightHash,
  );
}
