import type { AgentTaskValidationIssue } from "@nestor/contracts";
import { isDeepStrictEqual } from "node:util";
import { withoutLegacyApprovalSettings } from "@nestor/contracts";
import type { CreateResumeDraftInput } from "../shared";
import { buildResumeTemplateLayoutFacts } from "../resume-writer-layout";
import { buildGroundedResumeRewriteModelPayload } from "../resume-generation-grounding";
import { compactOpenAiCompatibleUserPayload } from "../openai-compatible-request-compaction";
import {
  jsonSafe,
  canonicalizeStableJson,
  clientContextWindowTokens,
} from "./assistant-model-adapter";
import {
  buildWriterProfileOutline,
  resumeLengthBudget,
  referenceLanguageFields,
  referenceLanguageFieldChanges,
} from "./resume-writer-outline";
import type {
  ResumeWriterInput,
  ResumeWriterRenderState,
} from "./resume-writer-rendering";

export function createResumeWriterModelContext(
  input: ResumeWriterInput,
  renderState: ResumeWriterRenderState,
) {
  const { baseResumeText, ...groundedResumePayload } =
    buildGroundedResumeRewriteModelPayload(input.request);
  const profileResumeText = input.request.profile.baseResume.textContent;
  // Keep the complete selected source once, under its canonical evidence ID.
  // The request used by completion and grounding stays unchanged. A different
  // profile base is separate evidence and must keep its own complete text.
  const candidateProfile = buildWriterProfileOutline(
    input.request.profile,
    baseResumeText !== undefined && baseResumeText === profileResumeText
      ? { textContentEvidenceRef: "baseResume:text" }
      : { textContent: profileResumeText },
  );
  const searchPreferences = input.request.searchPreferences;
  // Send the current listing once. Browser navigation/fetch diagnostics and
  // the search source catalog are operational state, not resume evidence.
  // Candidate facts and listing prose are kept intact, including long fields.
  const job = input.request.job;
  const {
    groundingEvidence: groundedEvidence,
    careerTimeline,
    targetJob: groundedTargetJob,
    targetLanguage,
    languageFields,
    ...jobSpecificPayload
  } = groundedResumePayload;
  // What is the same for every job comes first: the candidate's evidence,
  // profile, goals and settings. Canonicalizing nested object keys keeps the
  // opening prefix byte-identical across jobs regardless of caller key order.
  const sharedResumeContext = canonicalizeStableJson(
    jsonSafe({
      groundingEvidence: {
        ...groundedEvidence,
        items: groundedEvidence.items.map((item) =>
          item.id === "baseResume:text" && baseResumeText !== undefined
            ? { ...item, text: baseResumeText }
            : item,
        ),
      },
      careerTimeline,
      ...(baseResumeText === undefined
        ? {}
        : { baseResumeEvidenceRef: "baseResume:text" }),
      candidateProfile,
      searchPreferences: withoutLegacyApprovalSettings(searchPreferences),
      settings: {
        resumeFormat: input.request.settings.resumeFormat,
        fontPreset: input.request.settings.fontPreset,
      },
    }),
  ) as Record<string, unknown>;
  const jobResumeContext = {
    resumeHeadline:
      input.request.resumeHeadline ?? input.request.profile.headline,
    ...jobSpecificPayload,
    targetJob: {
      ...groundedTargetJob,
      source: job.source,
      sourceJobId: job.sourceJobId,
      canonicalUrl: job.canonicalUrl,
      applicationUrl: job.applicationUrl,
      location: job.location,
      workMode: job.workMode,
      postedAt: job.postedAt,
      postedAtText: job.postedAtText,
      salaryText: job.salaryText,
      normalizedCompensation: job.normalizedCompensation,
      detailQuality: job.detailQuality,
      description: job.description,
      seniority: job.seniority,
      employmentType: job.employmentType,
      department: job.department,
      team: job.team,
      employerWebsiteUrl: job.employerWebsiteUrl,
      employerDomain: job.employerDomain,
      screeningHints: job.screeningHints,
      benefits: job.benefits,
    },
  };
  const templateOptions = (input.request.availableTemplates ?? [])
    .filter((template) => template.applyEligible !== false)
    .map((template) => ({ id: template.id, label: template.label }));
  const resumePresentation = () =>
    canonicalizeStableJson({
      ...(targetLanguage === undefined ? {} : { targetLanguage }),
      targetPageCount: input.request.targetPageCount ?? 2,
      lengthBudget: resumeLengthBudget({
        targetPageCount: input.request.targetPageCount ?? 2,
        density: input.request.availableTemplates?.find(
          (template) => template.id === renderState.selectedTemplateId,
        )?.density,
      }),
      templateSelection: {
        personTemplateId: renderState.personTemplateId,
        selectedTemplateId: renderState.selectedTemplateId,
        selectionLocked: input.request.templateSelectionLocked === true,
        availableTemplates: templateOptions,
      },
    }) as Record<string, unknown>;
  const openingEvidence = (
    sharedResumeContext.groundingEvidence as {
      items: readonly { id: string; text: string }[];
    }
  ).items;
  const profileLanguageFields = (
    input.request.profileLanguageFields ?? languageFields
  )?.filter((field) => field.id !== "headline");
  const openingLanguageFields = referenceLanguageFields(
    profileLanguageFields,
    openingEvidence,
  );
  const jobLanguageFieldChanges = referenceLanguageFieldChanges(
    profileLanguageFields,
    languageFields,
    openingEvidence,
  );
  // Callers without a profile snapshot may supply job-specific literals.
  const openingReferences = openingLanguageFields?.filter(
    (field) => "evidenceRef" in field,
  );
  const stableLanguageSuffix = input.request.profileLanguageFields
    ? JSON.stringify(openingLanguageFields)
    : openingReferences?.length
      ? JSON.stringify(openingReferences).slice(0, -1)
      : null;
  const stableLeadEnd =
    `,${JSON.stringify(resumePresentation()).slice(1, -1)}` +
    (stableLanguageSuffix ? `,"languageFields":${stableLanguageSuffix}` : "");
  const buildContext = ({
    draft,
    validationIssues,
  }: {
    draft: Record<string, unknown>;
    validationIssues: readonly AgentTaskValidationIssue[];
  }) => {
    const fieldChanges = referenceLanguageFieldChanges(
      languageFields,
      renderState.currentLanguageFields,
      openingEvidence,
    );
    const sourceProposal = renderState.lastComposedProposal?.proposal;
    const proposalChanges =
      sourceProposal && draft !== sourceProposal
        ? {
            set: Object.fromEntries(
              Object.entries(draft).filter(
                ([key, value]) =>
                  !Object.hasOwn(sourceProposal, key) ||
                  !isDeepStrictEqual(value, sourceProposal[key]),
              ),
            ),
            removedKeys: Object.keys(sourceProposal).filter(
              (key) => !Object.hasOwn(draft, key),
            ),
          }
        : undefined;
    return compactOpenAiCompatibleUserPayload({
      operation: "createResumeDraft",
      modelContextWindowTokens: clientContextWindowTokens(input.client),
      systemPrompt: input.substantivePrompt,
      preserveFullPayload: true,
      userPayload: jsonSafe({
        ...sharedResumeContext,
        ...resumePresentation(),
        ...(openingLanguageFields
          ? { languageFields: openingLanguageFields }
          : {}),
        ...jobResumeContext,
        ...(jobLanguageFieldChanges && { jobLanguageFieldChanges }),
        templateLayout: buildResumeTemplateLayoutFacts(
          renderState.selectedTemplateId,
          input.request.layoutSource,
        ),
        ...(renderState.lastComposedProposal && {
          workingProposalRef: renderState.lastComposedProposal.toolCallId,
        }),
        ...(proposalChanges &&
        (Object.keys(proposalChanges.set).length ||
          proposalChanges.removedKeys.length)
          ? { workingProposalChanges: proposalChanges }
          : {}),
        ...(fieldChanges && { languageFieldChanges: fieldChanges }),
        ...(renderState.hasComposedProposal
          ? {
              lastCheck: {
                renderedCleanly: renderState.hasRenderedPreview,
                warnings: renderState.lastRenderedPreview?.warnings ?? [],
                pageCount: renderState.lastRenderedPreview?.pageCount ?? null,
                lastPageFillRatio:
                  renderState.lastRenderedPreview?.lastPageFillRatio ?? null,
                lastPageLineCount:
                  renderState.lastRenderedPreview?.lastPageLineCount ?? null,
                validationIssues,
              },
            }
          : {}),
      }),
    });
  };
  return { sharedResumeContext, stableLeadEnd, buildContext };
}
