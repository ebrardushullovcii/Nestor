import type {
  CreateResumeDraftInput,
  TailoredResumeDraft,
} from "@nestor/ai-providers";
import type { ResumeDraft } from "@nestor/contracts";
import type { RecordWriterCitation } from "./resume-writer-review-citation";

export function describeHeadlineReview(request: CreateResumeDraftInput) {
  const fallbackHeadlineRole =
    request.profile.experiences.find(
      (entry) => !entry.isDraft && entry.isCurrent,
    ) ?? request.profile.experiences.find((entry) => !entry.isDraft);
  const profileHeadline =
    request.profile.headline?.trim() ||
    fallbackHeadlineRole?.title?.trim() ||
    "";
  const fallbackHeadlineEvidenceRefs = request.profile.headline?.trim()
    ? ["profile:headline"]
    : fallbackHeadlineRole
      ? [`experience:${fallbackHeadlineRole.id}:role`]
      : [];
  const titleEvidence = new Map<string, string[]>([
    [profileHeadline.toLowerCase(), fallbackHeadlineEvidenceRefs],
  ]);
  for (const entry of request.profile.experiences) {
    const key = entry.title?.trim().toLowerCase();
    if (!entry.isDraft && key && !titleEvidence.has(key)) {
      titleEvidence.set(key, [`experience:${entry.id}:role`]);
    }
  }
  const recordedRole = (headline: string) =>
    headline ? titleEvidence.get(headline.toLowerCase()) : undefined;
  const fallbackHeadlineAssumption = (headlineText: string) => {
    const targetContext = request.job.company?.trim()
      ? `the ${request.job.company.trim()} listing`
      : "the target listing";
    return profileHeadline
      ? `Target-role headline "${headlineText}" aligned to ${targetContext} (recorded Profile headline: "${profileHeadline}"); any role title or domain framing beyond your Profile is a draft-only alignment.`
      : `Target-role headline "${headlineText}" aligned to ${targetContext}; any role title or domain framing beyond your Profile is a draft-only alignment.`;
  };

  return {
    request,
    recordedRole,
    fallbackHeadlineAssumption,
    fallbackHeadlineEvidenceRefs,
  };
}

export function recordGeneratedHeadline(
  written: TailoredResumeDraft,
  draft: ResumeDraft,
  {
    request,
    recordedRole,
    fallbackHeadlineAssumption,
    fallbackHeadlineEvidenceRefs,
  }: ReturnType<typeof describeHeadlineReview>,
  record: RecordWriterCitation,
) {
  const writtenHeadline = draft.identity?.headline?.trim() ?? "";
  const recorded = recordedRole(writtenHeadline);
  const headlineChanged = Boolean(writtenHeadline) && !recorded;
  const writerHeadline = written.headlineSource;
  if (matchesWriterHeadline(writtenHeadline, writerHeadline)) {
    const inferred =
      writerHeadline.inferred ||
      (request.searchPreferences.tailoringMode === "aggressive" &&
        headlineChanged);
    record("headline", writtenHeadline, {
      ...writerHeadline,
      inferred,
      assumption: inferred
        ? writerHeadline.assumption?.trim() ||
          fallbackHeadlineAssumption(writtenHeadline)
        : null,
      evidenceRefs:
        writerHeadline.evidenceRefs.length > 0
          ? writerHeadline.evidenceRefs
          : (recorded ?? fallbackHeadlineEvidenceRefs),
      jobRef: writerHeadline.jobRef ?? (headlineChanged ? "description" : null),
    });
  } else if (
    headlineChanged &&
    (request.searchPreferences.tailoringMode === "aggressive" ||
      Boolean(written.headline) ||
      Boolean(
        written.languagePresentation?.translations.some(
          (entry) => entry.id === "headline",
        ),
      ))
  ) {
    record("headline", writtenHeadline, {
      text: writtenHeadline,
      inferred: true,
      assumption: fallbackHeadlineAssumption(writtenHeadline),
      evidenceRefs: fallbackHeadlineEvidenceRefs,
      jobRef: "description",
    });
  }
}

function matchesWriterHeadline(
  writtenHeadline: string,
  writerHeadline: TailoredResumeDraft["headlineSource"],
): writerHeadline is NonNullable<TailoredResumeDraft["headlineSource"]> {
  return Boolean(
    writtenHeadline &&
    writerHeadline &&
    writerHeadline.text.trim().toLowerCase() === writtenHeadline.toLowerCase(),
  );
}
