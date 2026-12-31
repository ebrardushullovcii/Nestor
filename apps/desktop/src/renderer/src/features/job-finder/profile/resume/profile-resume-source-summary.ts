import {
  PROFILE_SETUP_PLACEHOLDER_HEADLINE,
  PROFILE_SETUP_PLACEHOLDER_SUMMARY,
  isInterruptedResumeImportRun,
  isResumeImportRunInProgress,
} from "@nestor/contracts";
import type {
  AssetStatus,
  CandidateProfile,
  ResumeExtractionStatus,
  ResumeImportFieldCandidateSummary,
  ResumeImportRun,
} from "@nestor/contracts";
import {
  formatDateOnly,
  formatResumeAnalysisSummary,
} from "../../shared/job-finder-utils";
import { getVisibleYearsExperience } from "./profile-resume-panel-utils";
import type { ProfileResumePanelProps } from "./profile-resume-panel-types";

const PROFILE_PLACEHOLDER_HEADLINE = PROFILE_SETUP_PLACEHOLDER_HEADLINE;

const PROFILE_PLACEHOLDER_SUMMARY = PROFILE_SETUP_PLACEHOLDER_SUMMARY;

const RESUME_PLACEHOLDER_FILE_NAME = "No resume imported yet";

function isPlaceholderValue(
  value: string | null | undefined,
  placeholder: string,
) {
  return value?.trim().toLowerCase() === placeholder.toLowerCase();
}

function getImportedIdentityStatus(input: {
  headline: string;
  latestResumeImportReviewCandidates: readonly ResumeImportFieldCandidateSummary[];
  summary: string;
}) {
  const reviewKeys = new Set(
    input.latestResumeImportReviewCandidates
      .filter((candidate) => candidate.target.section === "identity")
      .map((candidate) => candidate.target.key),
  );

  const headlinePending =
    isPlaceholderValue(input.headline, PROFILE_PLACEHOLDER_HEADLINE) ||
    reviewKeys.has("headline");
  const summaryPending =
    isPlaceholderValue(input.summary, PROFILE_PLACEHOLDER_SUMMARY) ||
    reviewKeys.has("summary");

  if (headlinePending && summaryPending) {
    return {
      headline: "Imported identity still needs review",
      headlinePending,
      description:
        "Headline and summary still need a quick confirmation before this imported profile reads as complete.",
    };
  }

  if (headlinePending) {
    return {
      headline: "Imported headline still needs review",
      headlinePending,
      description:
        "Confirm or edit the imported headline so your profile and tailored resumes describe your target clearly.",
    };
  }

  if (summaryPending) {
    return {
      headline: "Imported summary still needs review",
      headlinePending,
      description:
        "Confirm or tighten the imported summary so this profile is ready to reuse across discovery and resumes.",
    };
  }

  return null;
}

/**
 * The resume strip's label and tone come from one derivation so they can
 * never disagree. The profile's own extraction status is authoritative: a
 * resume whose fields were already extracted and applied reads as imported
 * even when a later import stage (for example the deferred visual scan)
 * recorded a warning. "Failed" is reserved for a genuinely failed
 * extraction on the profile itself.
 */
function resolveResumeStripStatus(input: {
  extractionStatus: ResumeExtractionStatus;
  hasImportedResume: boolean;
  isProfileReady: boolean;
  latestRun: Pick<ResumeImportRun, "status"> | null;
  pendingReviewCount: number;
}): { label: string; tone: AssetStatus } {
  if (!input.hasImportedResume) {
    return { label: "Not imported", tone: "not_started" };
  }

  if (input.pendingReviewCount > 0) {
    return input.isProfileReady
      ? { label: "Ready", tone: "ready" }
      : { label: "Needs review", tone: "queued" };
  }

  if (isResumeImportRunInProgress(input.latestRun)) {
    return { label: "Importing", tone: "queued" };
  }

  switch (input.extractionStatus) {
    case "ready":
      return { label: "Imported", tone: "ready" };
    case "failed":
      return { label: "Import failed", tone: "failed" };
    case "needs_text":
      return { label: "Needs better text", tone: "queued" };
    case "not_started":
      return input.latestRun?.status === "failed"
        ? { label: "Import failed", tone: "failed" }
        : { label: "Ready to refresh", tone: "not_started" };
    default:
      return { label: "Imported", tone: "ready" };
  }
}

function getResumePanelCopy(input: {
  extractionStatus: ResumeExtractionStatus;
  hasImportedResume: boolean;
  isProfileReady: boolean;
  pendingReviewCount: number;
  resumeTextReadyToAnalyze: boolean;
}): { headline: string; description: string } {
  const {
    extractionStatus,
    hasImportedResume,
    isProfileReady,
    pendingReviewCount,
    resumeTextReadyToAnalyze,
  } = input;

  if (resumeTextReadyToAnalyze && pendingReviewCount > 0) {
    if (isProfileReady) {
      return {
        headline: "Resume ready — optional suggestions available",
        description: `${pendingReviewCount} optional suggestion${pendingReviewCount === 1 ? " from your resume is" : "s from your resume are"} saved for later review across your profile. ${pendingReviewCount === 1 ? "It does" : "They do"} not stop a search or an application.`,
      };
    }

    return {
      headline: "Review imported suggestions",
      description: `${pendingReviewCount} imported suggestion${pendingReviewCount === 1 ? "" : "s"} still need${pendingReviewCount === 1 ? "s" : ""} your decision before this resume is ready to reuse everywhere.`,
    };
  }

  if (resumeTextReadyToAnalyze) {
    return {
      headline: "Your resume is ready to reuse",
      description:
        "Replace the file to import a newer resume, or refresh to read this one again.",
    };
  }

  if (hasImportedResume) {
    return extractionStatus === "failed"
      ? {
          headline:
            "This resume needs another import before it can help your profile",
          description:
            "The last import did not produce usable text. Replace the file, then refresh your profile suggestions once the text is ready.",
        }
      : {
          headline: "Job Finder could not read text from this file",
          description:
            "It may be a scan or an image. It still goes out unchanged as your Original resume. To fill your profile from it, replace it with a DOCX or a PDF saved from a document editor, or paste the text below.",
        };
  }

  return {
    headline: "Import your resume to fill in your profile faster",
    description:
      "Job Finder suggests profile details from the imported text. You choose what to keep.",
  };
}

export function buildResumeSourceSummary(
  {
    profile,
    sourceInfo,
    latestResumeImportRun,
  }: Pick<
    ProfileResumePanelProps,
    "profile" | "sourceInfo" | "latestResumeImportRun"
  >,
  isProfileReady: boolean,
  pendingReviewCount: number,
) {
  const resumeAnalysisSummary = formatResumeAnalysisSummary(profile);
  const resumeTextReadyToAnalyze =
    sourceInfo?.hasResumeText ??
    Boolean(profile.baseResume.textContent?.trim());
  const rawFileName = profile.baseResume.fileName.trim();
  // Older workspaces can retain extracted text without a file name.
  // The editor receives presence flags instead of the private source body.
  const hasFileName =
    rawFileName.length > 0 &&
    rawFileName.toLowerCase() !== RESUME_PLACEHOLDER_FILE_NAME.toLowerCase();
  const hasOriginalFile =
    sourceInfo?.hasSavedResumeFile ??
    Boolean(
      profile.baseResume.storagePath?.trim() && profile.baseResume.sha256,
    );
  const hasImportedResume =
    hasFileName || resumeTextReadyToAnalyze || hasOriginalFile;
  const showResumeTextRecovery = hasImportedResume && !resumeTextReadyToAnalyze;
  const resumeFileName = hasFileName
    ? rawFileName
    : hasOriginalFile
      ? "Saved resume file"
      : resumeTextReadyToAnalyze
        ? "Saved resume text"
        : RESUME_PLACEHOLDER_FILE_NAME;
  const originalFileNeedsReimport = hasImportedResume && !hasOriginalFile;
  const { headline: panelHeadline, description: panelDescription } =
    getResumePanelCopy({
      extractionStatus: profile.baseResume.extractionStatus,
      hasImportedResume,
      isProfileReady,
      pendingReviewCount: pendingReviewCount,
      resumeTextReadyToAnalyze,
    });
  const uploadedLabel =
    hasImportedResume && Date.parse(profile.baseResume.uploadedAt) > 0
      ? `Imported ${formatDateOnly(profile.baseResume.uploadedAt)}`
      : hasImportedResume
        ? null
        : "Import your resume to fill in this profile faster.";
  const resumeStripStatus = resolveResumeStripStatus({
    extractionStatus: profile.baseResume.extractionStatus,
    hasImportedResume,
    isProfileReady,
    latestRun: latestResumeImportRun,
    pendingReviewCount: pendingReviewCount,
  });
  const extractionStatusLabel = resumeStripStatus.label;

  const resumeStatusTone = resumeStripStatus.tone;
  return {
    resumeAnalysisSummary,
    resumeTextReadyToAnalyze,
    hasImportedResume,
    showResumeTextRecovery,
    resumeFileName,
    originalFileNeedsReimport,
    panelHeadline,
    panelDescription,
    uploadedLabel,
    extractionStatusLabel,
    resumeStatusTone,
  };
}

export function buildImportedIdentityDetails(
  profile: CandidateProfile,
  hasImportedResume: boolean,
  latestResumeImportReviewCandidates: readonly ResumeImportFieldCandidateSummary[],
) {
  const displayName =
    profile.preferredDisplayName?.trim() ||
    profile.fullName?.trim() ||
    "Name not set yet";
  const importedIdentityStatus = hasImportedResume
    ? getImportedIdentityStatus({
        headline: profile.headline ?? "",
        latestResumeImportReviewCandidates,
        summary: profile.summary ?? "",
      })
    : null;
  const headline = getImportedHeadline(
    profile.headline,
    hasImportedResume,
    importedIdentityStatus,
  );
  const location = profile.currentLocation?.trim() || "Location not set yet";
  const visibleYearsExperience = getVisibleYearsExperience({
    profileYearsExperience: profile.yearsExperience,
    reviewCandidates: latestResumeImportReviewCandidates,
  });
  const experienceLabel =
    visibleYearsExperience === null
      ? "Years of experience need review"
      : visibleYearsExperience === 1
        ? "1 year"
        : `${visibleYearsExperience} years`;

  return {
    displayName,
    importedIdentityStatus,
    headline,
    location,
    experienceLabel,
  };
}

export function buildResumePanelActivity({
  isImportResumePending,
  importError,
  latestResumeImportRun,
}: Pick<
  ProfileResumePanelProps,
  "isImportResumePending" | "importError" | "latestResumeImportRun"
>) {
  // An import cut off by the app closing: its file is kept, so importing it
  // again is one press instead of finding the file in a picker.
  const visibleImportError =
    !isImportResumePending && importError?.trim() ? importError.trim() : null;
  const interruptedImport =
    isInterruptedResumeImportRun(latestResumeImportRun ?? null) &&
    !isImportResumePending;

  return { visibleImportError, interruptedImport };
}

function getImportedHeadline(
  headline: CandidateProfile["headline"],
  hasImportedResume: boolean,
  importedIdentityStatus: ReturnType<typeof getImportedIdentityStatus>,
) {
  return !hasImportedResume &&
    isPlaceholderValue(headline, PROFILE_PLACEHOLDER_HEADLINE)
    ? "Headline not set yet"
    : importedIdentityStatus?.headline &&
        importedIdentityStatus?.headlinePending &&
        isPlaceholderValue(headline, PROFILE_PLACEHOLDER_HEADLINE)
      ? importedIdentityStatus.headline
      : headline?.trim() || "Headline not set yet";
}
