import {
  completeTailoredResumeDraft,
  type JobFinderAiClient,
} from "@nestor/ai-providers";
import {
  isResumeTemplateApplyEligible,
  type CandidateProfile,
  type JobFinderSettings,
  type JobSearchPreferences,
  type SavedJob,
  type ResumeDraft,
} from "@nestor/contracts";
import type { JobFinderDocumentManager } from "../../shared/workspace-service-contracts";
import { buildResumeDraftFromTailoredDraft } from "../editing/resume-workspace-structure";
import { buildResumeRenderDocument } from "../documents/resume-render-document";
import { sanitizeResumeDraft } from "../editing/resume-workspace-helpers";
import { applyResumeLanguage } from "../editing/resume-workspace-language";
import {
  applyResumeFieldEdits,
  collectResumeLanguageFields,
  collectResumeRevisionFields,
} from "../content/resume-language-fields";
import { buildAllModesResumeCraftContext } from "./resume-writer-craft-context";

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

type WriterDocumentManager = Pick<
  JobFinderDocumentManager,
  "listResumeTemplates" | "renderResumeArtifact" | "discardResumeArtifact"
>;
type WriterRequest = Parameters<JobFinderAiClient["createResumeDraft"]>[0];

export function prepareResumeWriter({
  documentManager,
  profile,
  job,
  settings,
  searchPreferences,
  getHeadline,
  getOwnHeadline,
  getRevisionBase,
  input,
}: {
  documentManager: WriterDocumentManager;
  profile: CandidateProfile;
  job: SavedJob;
  settings: JobFinderSettings;
  searchPreferences: JobSearchPreferences;
  getHeadline: () => string | null | undefined;
  getOwnHeadline: () => string | null;
  getRevisionBase: () => ResumeDraft | null | undefined;
  input: {
    signal?: AbortSignal;
    bypassPrefixWarm?: boolean;
    rewriteNote?: string | null;
  };
}) {
  const { signal } = input;
  const resumeText = profile.baseResume.textContent;
  const templates = documentManager.listResumeTemplates();
  const now = () => new Date().toISOString();
  const headline = getHeadline();
  const revisionBase = getRevisionBase();
  const assemble = createDraftAssembly({
    job,
    profile,
    revisionBase,
    headline,
    now,
  });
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
    resumeHeadline: headline ?? getOwnHeadline(),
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
    renderPreview: createWriterPreview({
      documentManager,
      job,
      profile,
      settings,
      templates,
      signal,
      assemble,
      sanitize,
    }),
  };
  return { request, baseDraft, assemble, sanitize, revisionBase };
}

function createWriterPreview({
  documentManager,
  job,
  profile,
  settings,
  templates,
  signal,
  assemble,
  sanitize,
}: {
  documentManager: WriterDocumentManager;
  job: SavedJob;
  profile: CandidateProfile;
  settings: JobFinderSettings;
  templates: ReturnType<WriterDocumentManager["listResumeTemplates"]>;
  signal: AbortSignal | undefined;
  assemble: ReturnType<typeof prepareResumeWriter>["assemble"];
  sanitize: ReturnType<typeof prepareResumeWriter>["sanitize"];
}): NonNullable<WriterRequest["renderPreview"]> {
  return async ({ draft, templateId, signal: previewSignal }) => {
    const template = templates.find((entry) => entry.id === templateId);
    if (!template || !isResumeTemplateApplyEligible(template)) {
      throw new Error(`Resume template '${templateId}' is unavailable.`);
    }
    const checkSignal =
      previewSignal && signal
        ? AbortSignal.any([previewSignal, signal])
        : (previewSignal ?? signal);
    const preview = sanitize(assemble(draft, template.id), draft.coreSkills);
    const rendered = await documentManager.renderResumeArtifact({
      ...(checkSignal ? { signal: checkSignal } : {}),
      job,
      profile,
      renderDocument: buildResumeRenderDocument(profile, preview),
      templateId: template.id,
      settings,
    });
    await documentManager.discardResumeArtifact?.(rendered);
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
  };
}

function createDraftAssembly({
  job,
  profile,
  revisionBase,
  headline,
  now,
}: {
  job: SavedJob;
  profile: CandidateProfile;
  revisionBase: ResumeDraft | null | undefined;
  headline: string | null | undefined;
  now: () => string;
}) {
  return (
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
}
