import type { ResumeDocumentBundle } from "@nestor/contracts";
import type {
  ResumeImportWorkflowInput,
  ResumeVisionBranchResult,
} from "../workflow/resume-import-workflow-types";
import {
  messageFromUnknownError,
  observePromise,
} from "../workflow/resume-import-branch-waits";
import type { ProfileContext } from "../../shared/profile-context";

const CLEAN_TEXT_VISION_MIN_CHARS = 400;
const CLEAN_TEXT_VISION_MIN_TOKENS = 60;
const CLEAN_TEXT_VISION_MIN_QUALITY_SCORE = 0.75;
const CLEAN_TEXT_VISION_MIN_NATIVE_COVERAGE = 0.7;
const CLEAN_TEXT_VISION_MIN_READING_ORDER = 0.75;
const CLEAN_TEXT_VISION_MAX_INVALID_UNICODE = 0.05;
const CLEAN_TEXT_VISION_MAX_IMAGE_COVERAGE = 0.4;

export const VISION_IMAGE_GENERATION_WARNING_PATTERN =
  /@napi-rs\/canvas|local resume image generation failed|pdf page image|vision branch could start/i;

/**
 * Visual resume analysis recovers text and layout from scanned, sparse, OCR'd,
 * or reading-order-uncertain documents. Skip it when local text extraction
 * already produced complete, high-confidence text across every page.
 */
export function shouldRunResumeVisionAnalysis(
  bundle: ResumeDocumentBundle,
): boolean {
  const fullText = bundle.fullText?.trim() ?? "";
  if (fullText.length < CLEAN_TEXT_VISION_MIN_CHARS) {
    return true;
  }

  const tokenCount = fullText.split(/\s+/u).filter(Boolean).length;
  if (tokenCount < CLEAN_TEXT_VISION_MIN_TOKENS) {
    return true;
  }

  if (
    bundle.primaryParserKind === "macos_vision_ocr" ||
    bundle.primaryParserKind === "local_sidecar_fallback" ||
    bundle.parserKinds.includes("macos_vision_ocr")
  ) {
    return true;
  }

  if (
    bundle.route &&
    bundle.route.routeKind !== "native_first" &&
    bundle.route.routeKind !== "docx_native" &&
    bundle.route.routeKind !== "plain_text_native"
  ) {
    return true;
  }

  if ((bundle.qualityWarnings?.length ?? 0) > 0) {
    return true;
  }

  if (bundleQualityNeedsVision(bundle)) return true;

  if (bundle.pages.length === 0) {
    return true;
  }

  for (const page of bundle.pages) {
    if (pageNeedsVision(page)) {
      return true;
    }
  }

  return false;
}

function pageNeedsVision(page: ResumeDocumentBundle["pages"][number]): boolean {
  const pageChars = page.text?.trim().length ?? page.charCount;
  return (
    page.usedOcr ||
    pageChars === 0 ||
    (page.qualityWarnings?.length ?? 0) > 0 ||
    (page.quality?.nativeTextCoverage ?? 1) <
      CLEAN_TEXT_VISION_MIN_NATIVE_COVERAGE ||
    (page.quality?.readingOrderConfidence ?? 1) <
      CLEAN_TEXT_VISION_MIN_READING_ORDER ||
    (page.quality?.invalidUnicodeRatio ?? 0) >
      CLEAN_TEXT_VISION_MAX_INVALID_UNICODE ||
    (page.quality?.imageCoverageRatio ?? 0) >
      CLEAN_TEXT_VISION_MAX_IMAGE_COVERAGE
  );
}

export function startVisionBranch(
  input: ResumeImportWorkflowInput,
  bundle: ResumeDocumentBundle,
  vision: ReturnType<typeof prepareVisionReading>,
) {
  const { canRunVision, visionArtifact, visionProvider, visionSkipMessage } =
    vision;
  const visionBranchPromise: Promise<ResumeVisionBranchResult> =
    canRunVision && visionArtifact && visionProvider
      ? visionProvider
          .extractResumeVision({
            ...(input.signal ? { signal: input.signal } : {}),
            existingProfile: input.profile,
            existingSearchPreferences: input.searchPreferences,
            documentBundle: bundle,
            visionArtifact,
          })
          .then((result) => ({ ok: true as const, result }))
          .catch((error: unknown) => ({
            ok: false as const,
            message: messageFromUnknownError(
              error,
              "Vision resume import branch failed.",
            ),
          }))
      : Promise.resolve({
          ok: false as const,
          skipped: true as const,
          message: visionSkipMessage,
        });
  const observedVisionBranch = observePromise(visionBranchPromise);
  return observedVisionBranch;
}

export function prepareVisionReading(
  ctx: ProfileContext,
  input: ResumeImportWorkflowInput,
  visionNeeded: boolean,
  textStartedAt: string,
) {
  const visionArtifact = visionNeeded ? input.visionArtifact : null;
  const visionProvider = ctx.visionProvider;
  const visionSkipMessage = !visionNeeded
    ? "Skipped visual scan because local text extraction already produced complete, high-confidence text."
    : !visionArtifact || visionArtifact.pages.length === 0
      ? "No local resume page images were available for the vision branch."
      : "Resume vision provider is not configured; text import continued.";
  const canRunVision = Boolean(
    visionNeeded &&
    visionArtifact &&
    visionArtifact.pages.length > 0 &&
    visionProvider,
  );
  const visionStartedAt = canRunVision ? textStartedAt : null;
  const visionTimeoutMs = canRunVision
    ? (ctx.visionProvider?.getStatus().requestTimeoutMs ?? null)
    : null;
  return {
    visionArtifact,
    visionProvider,
    visionSkipMessage,
    canRunVision,
    visionStartedAt,
    visionTimeoutMs,
  };
}

function bundleQualityNeedsVision(bundle: ResumeDocumentBundle): boolean {
  const quality = bundle.quality;
  return (
    !quality ||
    quality.score < CLEAN_TEXT_VISION_MIN_QUALITY_SCORE ||
    (quality.nativeTextCoverage ?? 1) < CLEAN_TEXT_VISION_MIN_NATIVE_COVERAGE ||
    (quality.readingOrderConfidence ?? 1) <
      CLEAN_TEXT_VISION_MIN_READING_ORDER ||
    (quality.invalidUnicodeRatio ?? 0) >
      CLEAN_TEXT_VISION_MAX_INVALID_UNICODE ||
    (quality.imageCoverageRatio ?? 0) > CLEAN_TEXT_VISION_MAX_IMAGE_COVERAGE
  );
}
