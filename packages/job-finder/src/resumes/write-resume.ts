import {
  completeTailoredResumeDraft,
  parseUsageSiteId,
  withModelUsageContext,
  type JobFinderAiClient,
} from "@nestor/ai-providers";
import {
  isResumeTemplateApplyEligible,
  JobPostingSchema,
  SavedJobSchema,
  type CandidateProfile,
  type JobDetail,
  type JobFinderSettings,
  type JobSearchPreferences,
  type ResumeDraft,
  type ResumeLevel,
  type SavedJob,
  type TailoringMode,
} from "@nestor/contracts";
import { withTraceScope } from "@nestor/core/run-trace";

import { buildResumeDraftFromTailoredDraft } from "./resume-workspace-structure";
import { buildResumeRenderDocument } from "./resume-render-document";
import { sanitizeResumeDraft } from "./resume-workspace-helpers";
import {
  applyResumeFieldEdits,
  applyResumeLanguage,
  collectResumeLanguageFields,
  collectResumeRevisionFields,
  hasUntranslatedResumeSourceProse,
  ResumeTighteningOutputError,
  tightenLocalizedResumeLanguage,
  writeResumeLanguage,
} from "./resume-workspace-language";
import { buildResumeWriterReview } from "./resume-writer-review";
import { extractCleanRoleTitle } from "./resume-target-headline";
import type { JobFinderDocumentManager } from "../shared/workspace-service-contracts";
import {
  annotateDraftWithChangeReasons,
  buildAllModesResumeCraftContext,
  recordAppliedRevision,
} from "./resume-change-diff";

/** What every resume is written from: the person's profile and settings. */
export interface ResumeWriterInputs {
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  settings: JobFinderSettings;
}

export interface ResumeWriterDeps {
  aiClient: JobFinderAiClient;
  documentManager: Pick<
    JobFinderDocumentManager,
    "listResumeTemplates" | "renderResumeArtifact" | "discardResumeArtifact"
  >;
}

const TAILORING_MODE_BY_LEVEL: Record<
  Exclude<ResumeLevel, "original">,
  TailoringMode
> = { light: "conservative", tailored: "balanced", aggressive: "aggressive" };

/**
 * Retires older drafts on Apply: 1 retired the skill-injecting/fallback
 * writer, 2 the writer that listed every saved skill and was cut to its page
 * target by our code instead of tightening its own text.
 */
export const RESUME_WRITER_VERSION = 2;

/** The profile's default level: Settings' resume mode and tailoring strength. */
export function resolveProfileResumeLevel(
  inputs: Pick<ResumeWriterInputs, "searchPreferences" | "settings">,
): ResumeLevel {
  if (inputs.settings.resumeApplicationMode === "original_resume") {
    return "original";
  }
  const mode = inputs.searchPreferences.tailoringMode;
  return mode === "conservative"
    ? "light"
    : mode === "aggressive"
      ? "aggressive"
      : "tailored";
}

/**
 * The store's job in the shape the resume code reads. Only listing facts are
 * filled in; the writer never looks at search or fit state.
 */
export function toResumeJob(job: JobDetail): SavedJob {
  const id = String(job.id);
  const posting = JobPostingSchema.parse({
    source: "target_site",
    sourceJobId: id,
    canonicalUrl: job.url,
    applicationUrl: job.applyUrl,
    title: job.title,
    company: job.company,
    location: job.location || "Unknown",
    workMode: job.workModes,
    applyPath: "unknown",
    easyApplyEligible: false,
    postedAt: job.postedAt,
    discoveredAt: job.foundAt,
    salaryText: job.salaryText,
    // A card whose posting could not be read is written from what was saved.
    detailQuality:
      job.facts.fullListingRead === false
        ? "partial_detail"
        : "detail_enriched",
    summary: job.summary,
    description: job.description || job.summary || job.title,
    keySkills: job.facts.keySkills,
    responsibilities: job.facts.responsibilities,
    minimumQualifications: job.facts.minimumQualifications,
    preferredQualifications: job.facts.preferredQualifications,
    seniority: job.seniority,
    employmentType: job.employmentType,
    department: job.facts.department,
    team: job.facts.team,
    employerDomain: job.facts.employerDomain,
    atsProvider: job.facts.atsProvider,
    benefits: job.facts.benefits,
  });
  return SavedJobSchema.parse({
    ...posting,
    id,
    status: "shortlisted",
    matchAssessment: {
      score: job.fitScore ?? 0,
      reasons: job.fit?.reasons ?? [],
      gaps: job.fit?.gaps ?? [],
    },
  });
}

/** Drafts the person has not finished in Profile are not evidence yet. */
function savedProfile(profile: CandidateProfile): CandidateProfile {
  return {
    ...profile,
    experiences: profile.experiences.filter((record) => !record.isDraft),
    education: profile.education.filter((record) => !record.isDraft),
    certifications: profile.certifications.filter((record) => !record.isDraft),
    links: profile.links.filter((record) => !record.isDraft),
  };
}

/** The person's own headline, or their current/most recent role title. */
function ownHeadline(profile: CandidateProfile): string | null {
  const headline = profile.headline?.trim();
  if (headline) return headline;
  const current =
    profile.experiences.find((experience) => experience.isCurrent) ??
    profile.experiences[0];
  return current?.title?.trim() || null;
}

/**
 * Aggressive leads with the clean role title being applied for; otherwise it
 * keeps the person's own headline. The other levels keep the person's own
 * headline. No keyword or rank table vetoes the target role title (ADR 0079).
 */
function headlineFor(
  level: ResumeLevel,
  job: SavedJob,
  profile: CandidateProfile,
): string | null | undefined {
  if (level !== "aggressive") return undefined;
  const title = extractCleanRoleTitle(job.title, job);
  if (title) {
    return title;
  }
  return ownHeadline(profile);
}

function extractDirectWriterHeadline(
  draft: Parameters<typeof buildResumeDraftFromTailoredDraft>[0]["draft"],
): string | undefined {
  const trimmed = draft.headline?.trim();
  return trimmed || undefined;
}

function extractTranslatedWriterHeadline(
  draft: Parameters<typeof buildResumeDraftFromTailoredDraft>[0]["draft"],
): string | undefined {
  const translated = draft.languagePresentation?.translations
    .find((entry) => entry.id === "headline")
    ?.text.trim();
  return translated || undefined;
}

type WriteResumeInput = ResumeWriterInputs & {
  job: JobDetail;
  level: ResumeLevel;
  signal?: AbortSignal;
  bypassPrefixWarm?: boolean;
  /** Optional direct instruction from the candidate ("Regenerate with note"). */
  rewriteNote?: string | null;
  currentDraft?: ResumeDraft | null | undefined;
};

/**
 * Writes one job's resume at `level`, retaining the model's output.
 * Returns null for `original`, which sends the imported file.
 */
export function writeResume(
  deps: ResumeWriterDeps,
  input: WriteResumeInput,
): Promise<ResumeDraft | null> {
  return withModelUsageContext(
    {
      jobId: input.job.id,
      siteId: parseUsageSiteId(input.job.sightings[0]?.sourceId),
      applicationId: null,
    },
    () =>
      withTraceScope(
        { jobId: input.job.id, runId: `resume_writer_job_${input.job.id}` },
        () => writeJobResume(deps, input),
      ),
  );
}

async function writeJobResume(
  deps: ResumeWriterDeps,
  input: WriteResumeInput,
): Promise<ResumeDraft | null> {
  if (input.level === "original") return null;
  const { settings, signal } = input;
  const tailoringMode = TAILORING_MODE_BY_LEVEL[input.level];
  const profile = savedProfile(input.profile);
  const job = toResumeJob(input.job);
  const searchPreferences = { ...input.searchPreferences, tailoringMode };
  const resumeText = profile.baseResume.textContent;
  const templates = deps.documentManager.listResumeTemplates();
  const now = () => new Date().toISOString();
  const headline = headlineFor(input.level, job, profile);
  const revisionBase = input.rewriteNote ? input.currentDraft : null;
  const assemble = (
    draft: Parameters<typeof buildResumeDraftFromTailoredDraft>[0]["draft"],
    templateId: ResumeDraft["templateId"],
  ) => {
    const at = now();
    if (draft.revision && revisionBase) {
      const revised = applyResumeFieldEdits(revisionBase, draft.revision.edits);
      return {
        ...revised,
        templateId,
        updatedAt: at,
        approvedAt: null,
        approvedExportId: null,
      };
    }
    const resolvedHeadline =
      extractDirectWriterHeadline(draft) ??
      extractTranslatedWriterHeadline(draft) ??
      headline;
    const assembled = buildResumeDraftFromTailoredDraft({
      job,
      profile,
      templateId,
      draft,
      createdAt: at,
      generationMethod: "ai",
      ...(resolvedHeadline !== undefined ? { headline: resolvedHeadline } : {}),
    });
    return draft.languagePresentation
      ? applyResumeLanguage(
          assembled,
          draft.languagePresentation,
          profile.projects.map((project) => project.id),
        )
      : assembled;
  };
  const sanitize = (draft: ResumeDraft, sourceSkills?: readonly string[]) =>
    sanitizeResumeDraft({
      draft,
      job,
      profile,
      ...(sourceSkills ? { sourceSkills } : {}),
    });

  const baseDraft = assemble(
    completeTailoredResumeDraft(
      {},
      { profile, job, settings, searchPreferences, resumeText },
    ),
    settings.resumeTemplateId,
  );
  // Source fields can also move between skill slots or use a shorter saved
  // role summary based on the posting. Build the shared translation snapshot
  // with the listing relevance inputs empty, then send this job's changes.
  const profileOnlyJob = {
    ...job,
    title: "",
    company: "",
    location: "",
    description: "",
    summary: null,
    keySkills: [],
    responsibilities: [],
    minimumQualifications: [],
    preferredQualifications: [],
  };
  const profileLanguageDraft = buildResumeDraftFromTailoredDraft({
    job,
    profile,
    templateId: settings.resumeTemplateId,
    draft: completeTailoredResumeDraft(
      {},
      {
        profile,
        job: profileOnlyJob,
        settings,
        searchPreferences,
        resumeText,
      },
    ),
    createdAt: baseDraft.createdAt,
    generationMethod: "ai",
    headline: null,
  });
  const previous = revisionBase
    ? buildResumeRenderDocument(profile, revisionBase)
    : null;
  const request: Parameters<JobFinderAiClient["createResumeDraft"]>[0] = {
    ...(signal ? { signal } : {}),
    ...(input.bypassPrefixWarm ? { bypassPrefixWarm: true } : {}),
    profile,
    searchPreferences,
    settings,
    job,
    resumeText,
    resumeHeadline: headline ?? ownHeadline(profile),
    availableTemplates: templates,
    selectedTemplateId: revisionBase?.templateId ?? settings.resumeTemplateId,
    templateSelectionLocked: false,
    language: null,
    languageFields: collectResumeLanguageFields(baseDraft),
    profileLanguageFields: collectResumeLanguageFields(profileLanguageDraft),
    targetPageCount: revisionBase?.targetPageCount ?? baseDraft.targetPageCount,
    layoutSource: previous ?? buildResumeRenderDocument(profile, baseDraft),
    ...(previous && revisionBase
      ? {
          currentResume: {
            headline: previous.headline,
            sections: previous.sections,
            editableFieldIds: collectResumeRevisionFields(revisionBase).map(
              ({ id }) => id,
            ),
          },
        }
      : {}),
    researchContext: buildAllModesResumeCraftContext(job, input.rewriteNote),
    renderPreview: async ({ draft, templateId, signal: previewSignal }) => {
      const template = templates.find((entry) => entry.id === templateId);
      if (!template || !isResumeTemplateApplyEligible(template)) {
        throw new Error(`Resume template '${templateId}' is unavailable.`);
      }
      const checkSignal =
        previewSignal && signal
          ? AbortSignal.any([previewSignal, signal])
          : (previewSignal ?? signal);
      const preview = sanitize(assemble(draft, template.id), draft.coreSkills);
      const rendered = await deps.documentManager.renderResumeArtifact({
        ...(checkSignal ? { signal: checkSignal } : {}),
        job,
        profile,
        renderDocument: buildResumeRenderDocument(profile, preview),
        templateId: template.id,
        settings,
      });
      await deps.documentManager.discardResumeArtifact?.(rendered);
      // Return render and layout facts to the writer.
      return {
        templateId: template.id,
        pageCount: rendered.pageCount ?? null,
        lastPageFillRatio: rendered.lastPageFillRatio ?? null,
        lastPageLineCount: rendered.lastPageLineCount ?? null,
        targetPageCount: preview.targetPageCount,
        warnings: rendered.warnings ?? [],
        fileName: rendered.fileName,
        languageFields: collectResumeLanguageFields(preview),
      };
    },
  };
  const written = await deps.aiClient.createResumeDraft(request);

  const sanitized = sanitize(
    assemble(
      written,
      written.recommendedTemplateId ??
        revisionBase?.templateId ??
        settings.resumeTemplateId,
    ),
    written.coreSkills,
  );
  // Every level keeps the model's written content; preview supplies layout facts
  // to the writer without an editorial pass over its claims or prose.
  const finalDraft = sanitized;
  // Translate any remaining source-language fields through the existing
  // whole-document translator. Same-language writes keep the one writer call.
  let localized = finalDraft;
  // A targeted edit already replaces the requested fields in their final
  // language. Whole-document translation would change unrelated wording.
  if (
    !written.revision &&
    hasUntranslatedResumeSourceProse(
      finalDraft,
      profile,
      written.languagePresentation?.savedLanguage,
    )
  ) {
    localized = await writeResumeLanguage({
      aiClient: deps.aiClient,
      draft: finalDraft,
      job,
      targetPageCount: finalDraft.targetPageCount,
      ...(signal ? { signal } : {}),
    });
    // Localization (for example English -> German) can expand text past
    // targetPageCount after createResumeDraft's earlier preview fit check.
    // Re-run the PDF preview fit check on the localized draft and let the
    // model tighten its own translated wording until it fits or stops shrinking.
    const measureLocalized = async (candidate: ResumeDraft) => {
      const rendered = await deps.documentManager.renderResumeArtifact({
        ...(signal ? { signal } : {}),
        job,
        profile,
        renderDocument: buildResumeRenderDocument(profile, candidate),
        templateId: candidate.templateId,
        settings,
      });
      await deps.documentManager.discardResumeArtifact?.(rendered);
      return rendered;
    };
    let rendered = await measureLocalized(localized);
    while (
      deps.aiClient.chatWithTools &&
      rendered.pageCount !== null &&
      rendered.pageCount !== undefined &&
      rendered.pageCount > localized.targetPageCount
    ) {
      signal?.throwIfAborted();
      const prevPages = rendered.pageCount;
      const prevLines = rendered.lastPageLineCount ?? null;
      const prevFill = rendered.lastPageFillRatio ?? null;
      let tightened: Awaited<ReturnType<typeof tightenLocalizedResumeLanguage>>;
      try {
        tightened = await tightenLocalizedResumeLanguage({
          aiClient: deps.aiClient,
          draft: localized,
          job,
          pageCount: prevPages,
          targetPageCount: localized.targetPageCount,
          lastPageFillRatio: prevFill,
          lastPageLineCount: prevLines,
          ...(signal ? { signal } : {}),
        });
      } catch (error) {
        if (error instanceof ResumeTighteningOutputError) {
          // localized is already a complete, valid translated draft; do not fail
          // resume generation if an optional tightening response is malformed.
          break;
        }
        throw error;
      }
      if (!tightened.changed) break;
      const nextRendered = await measureLocalized(tightened.draft);
      const nextPages = nextRendered.pageCount ?? null;
      const nextLines = nextRendered.lastPageLineCount ?? null;
      const nextFill = nextRendered.lastPageFillRatio ?? null;
      if (nextPages === null || nextPages <= localized.targetPageCount) {
        localized = tightened.draft;
        break;
      }
      const improved =
        nextPages < prevPages ||
        (nextPages === prevPages &&
          ((typeof nextLines === "number" &&
            typeof prevLines === "number" &&
            nextLines < prevLines) ||
            (typeof nextFill === "number" &&
              typeof prevFill === "number" &&
              nextFill < prevFill)));
      if (!improved) {
        if (nextPages <= prevPages) localized = tightened.draft;
        break;
      }
      localized = tightened.draft;
      rendered = nextRendered;
    }
  }
  const annotated =
    written.revision && revisionBase
      ? recordAppliedRevision(localized, input.rewriteNote ?? "")
      : annotateDraftWithChangeReasons({
          draft: localized,
          baseDraft,
          profile,
          job,
          rewriteNote: input.rewriteNote ?? null,
        });
  return {
    ...annotated,
    writerReview: buildResumeWriterReview(
      request,
      written,
      localized,
      revisionBase,
    ),
    status: "draft",
    writerVersion: RESUME_WRITER_VERSION,
  };
}
