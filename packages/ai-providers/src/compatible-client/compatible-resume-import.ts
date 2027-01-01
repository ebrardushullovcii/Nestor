import type {
  ExtractProfileFromResumeInput,
  ExtractResumeImportStageTransportInput,
} from "../shared";
import type { AdjudicateResumeImportCandidatesInput } from "../model-resume-import/resume-import";
import { ResumeProfileExtractionSchema } from "../shared";
import { buildDeterministicResumeProfileExtraction } from "../deterministic/profile-import/resume-profile-extraction";
import { completeResumeExtraction } from "../deterministic/merge";
import { uniqueStrings } from "../deterministic/utils";
import { adjudicateOpenAiCompatibleResumeImportCandidates } from "../model-resume-import/resume-import-adjudication";
import { extractOpenAiCompatibleResumeImportStage } from "../model-resume-import/resume-import-stage-reader";
import { modelConversationKeys } from "../model-requests/model-request-identity";
import type { CompatibleClientState } from "./compatible-client-state";

export async function extractProfileFromResume(
  state: CompatibleClientState,
  input: ExtractProfileFromResumeInput,
) {
  const { fetchModelJson, validatedOptions, status } = state;
  const payload = await fetchModelJson(
    "extractProfileFromResume",
    [
      "You extract structured candidate details from resume text.",
      "Return JSON only.",
      "The resume text may come from PDF, DOCX, TXT, or Markdown extraction and can contain broken lines, repeated headings, metadata, or messy spacing.",
      "Normalize the output into a clean candidate profile.",
      "Use the resume text as the primary source of truth and only fall back to the provided existing profile when the resume does not contain the field.",
      "Do not invent employers, dates, locations, links, or achievements that are not grounded in the input.",
      "Prefer null instead of guessing for missing contact details.",
      "Keep summary focused on the professional bio, not contact metadata.",
      "Return a concise headline without dates or employment ranges.",
      "Split names into firstName, middleName, lastName when possible.",
      "Return preferredLocations as a clean list of likely target locations, not raw address metadata.",
      "If timezone is not explicitly written but location contains a city or region (not just a country), infer the most likely IANA timezone from the city or region.",
      "If salary currency or regional defaults are not explicitly written but the resume location makes them obvious, infer the most likely value with high confidence.",
      "Return atomic list items only: one skill, one role, one school, one language, or one company per entry.",
      "Return experience achievements, experience skills, project skills, and grouped skills as clean arrays with one item per entry, not one large paragraph or combined newline blob.",
      "Keep single-word or short technical skills split into separate array items instead of grouping many of them into one sentence.",
      "Do not repeat exact duplicates across skills, grouped skills, links, languages, projects, or experience item arrays.",
      "Populate skillGroups with coreSkills, tools, languagesAndFrameworks, softSkills, and highlightedSkills instead of dumping everything into skills.",
      "Populate experiences, education, certifications, links, projects, and spokenLanguages as structured arrays with one record per item whenever the resume contains enough evidence.",
      "For each experience, return workMode as an array such as ['remote'], ['hybrid'], or ['onsite']; do not return a nested object.",
      "Use professionalSummary for narrative rollups such as shortValueProposition, fullSummary, careerThemes, and strengths.",
      "Return notes only when the extraction is uncertain, incomplete, or needs user review; otherwise return an empty array.",
    ].join(" "),
    {
      existingProfile: input.existingProfile,
      existingSearchPreferences: input.existingSearchPreferences,
      resumeText: input.resumeText,
    },
    {
      timeoutMs:
        validatedOptions?.resumeExtractionTimeoutMs ??
        validatedOptions?.requestTimeoutMs,
      conversationKey: modelConversationKeys.resumeImport(input.resumeText),
    },
  );
  const deterministicSupplement = buildDeterministicResumeProfileExtraction(
    input,
    "deterministic",
    "Built-in deterministic parser supplement",
  );

  // `parseModelJsonResponse` only rejects malformed JSON, so a valid
  // non-object payload (`[]`, `"..."`, `null`) used to normalize to `{}`
  // and ship a purely deterministic extraction stamped as model output
  // with no note. A payload the model cannot be read from is a provider
  // failure, and is reported exactly like the caught one below.
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return ResumeProfileExtractionSchema.parse({
      ...deterministicSupplement,
      notes: uniqueStrings([
        ...deterministicSupplement.notes,
        "Fell back to the deterministic resume parser after the model call failed.",
        "Primary AI extraction failed: the model returned a response that was not a resume extraction object.",
      ]),
    });
  }

  const parsedPrimaryExtraction = ResumeProfileExtractionSchema.parse({
    ...(payload as Record<string, unknown>),
    analysisProviderKind: "openai_compatible",
    analysisProviderLabel: status.label,
  });

  return ResumeProfileExtractionSchema.parse({
    ...completeResumeExtraction(
      parsedPrimaryExtraction,
      deterministicSupplement,
    ),
    analysisProviderKind: "openai_compatible",
    analysisProviderLabel: status.label,
  });
}

export async function extractResumeImportStage(
  state: CompatibleClientState,
  input: ExtractResumeImportStageTransportInput,
) {
  const { status, fetchModelJson, reasoningEffortFor, validatedOptions } =
    state;
  const startedAtMs = performance.now();
  const result = await extractOpenAiCompatibleResumeImportStage({
    stageInput: input,
    status,
    fetchModelJson,
    reasoningEffort: reasoningEffortFor("resume_import"),
    timeoutMs:
      validatedOptions?.resumeExtractionTimeoutMs ??
      validatedOptions?.requestTimeoutMs,
  });
  const durationMs = Math.max(0, Math.round(performance.now() - startedAtMs));
  return {
    ...result,
    timing: {
      durationMs,
      primaryProviderMs: durationMs,
      deterministicFallbackMs: null,
    },
  };
}

export async function adjudicateResumeImportCandidates(
  state: CompatibleClientState,
  input: AdjudicateResumeImportCandidatesInput,
) {
  const { status, fetchModelJson, validatedOptions } = state;
  return adjudicateOpenAiCompatibleResumeImportCandidates({
    adjudicationInput: input,
    status,
    fetchModelJson,
    timeoutMs:
      validatedOptions?.resumeExtractionTimeoutMs ??
      validatedOptions?.requestTimeoutMs,
  });
}
