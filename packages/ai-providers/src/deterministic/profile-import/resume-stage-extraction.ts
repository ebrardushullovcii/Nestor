import type { ResumeImportFieldCandidateDraft } from "@nestor/contracts";
import type { ExtractResumeImportStageTransportInput } from "../../shared";
import {
  ResumeImportStageExtractionResultSchema,
  sanitizeStageCandidates,
  type ResumeImportStageExtractionResult,
} from "../../model-resume-import/resume-import";
import { buildDeterministicResumeProfileExtraction } from "./resume-profile-extraction";
import {
  createCandidate,
  getRecordStringValue,
  toResumeText,
} from "./resume-stage-candidates";
import {
  type AddResumeCandidate,
  addResumeIdentityCandidates,
  addResumeBackgroundCandidates,
} from "./resume-stage-sections";

export function buildDeterministicResumeImportStageExtraction(
  input: ExtractResumeImportStageTransportInput,
  providerLabel: string,
): ResumeImportStageExtractionResult {
  const extraction = buildDeterministicResumeProfileExtraction(
    {
      existingProfile: input.existingProfile,
      existingSearchPreferences: input.existingSearchPreferences,
      resumeText: toResumeText(input.documentBundle),
    },
    "deterministic",
    providerLabel,
    { preserveExistingValues: false },
  );
  const candidates: ResumeImportFieldCandidateDraft[] = [];
  const existingProfileValues = input.existingProfile as Record<
    string,
    unknown
  >;
  const existingSearchPreferenceValues =
    input.existingSearchPreferences as Record<string, unknown>;

  const add: AddResumeCandidate = (
    target,
    label,
    value,
    confidence,
    evidenceCandidates,
    options,
  ) => {
    if (
      value === null ||
      value === undefined ||
      (typeof value === "string" && value.trim().length === 0) ||
      (Array.isArray(value) && value.length === 0)
    ) {
      return;
    }

    // Skip no-op literals so deterministic extraction emits resume-backed changes
    // rather than echoing the current workspace values.
    if (typeof value === "string") {
      const key = target.key;

      if (
        target.section === "identity" ||
        target.section === "location" ||
        target.section === "contact" ||
        target.section === "narrative"
      ) {
        const existing = getRecordStringValue(existingProfileValues, key);
        if (existing && existing === value) {
          return;
        }
      }

      if (target.section === "search_preferences") {
        const existing = getRecordStringValue(
          existingSearchPreferenceValues,
          key,
        );
        if (existing && existing === value) {
          return;
        }
      }
    }

    candidates.push(
      createCandidate(options?.evidenceBundle ?? input.documentBundle, {
        target,
        label,
        value,
        confidence,
        evidenceCandidates,
        ...(options?.collectAllEvidence ? { collectAllEvidence: true } : {}),
        normalizedValue: options?.normalizedValue,
        notes: options?.notes ?? [],
      }),
    );
  };

  if (input.stage === "identity_summary") {
    addResumeIdentityCandidates(input, existingProfileValues, extraction, add);
  }

  if (input.stage === "experience") {
    extraction.experiences.forEach((entry, index) => {
      add(
        {
          section: "experience",
          key: "record",
          recordId: `experience_${index + 1}`,
        },
        entry.title && entry.companyName
          ? `${entry.title} at ${entry.companyName}`
          : `Experience ${index + 1}`,
        entry,
        entry.companyName && entry.title ? 0.84 : 0.62,
        [
          entry.companyName ?? "",
          entry.title ?? "",
          ...(entry.achievements ?? []),
          entry.summary ?? "",
        ],
      );
    });
  }

  if (input.stage === "background") {
    addResumeBackgroundCandidates(extraction, add);
  }

  if (input.stage === "shared_memory") {
    add(
      { section: "narrative", key: "professionalStory", recordId: null },
      "Professional story",
      extraction.summary,
      0.46,
      [extraction.summary ?? ""],
    );
    add(
      { section: "answer_bank", key: "selfIntroduction", recordId: null },
      "Self introduction",
      extraction.summary,
      0.44,
      [extraction.summary ?? ""],
    );

    extraction.experiences.slice(0, 3).forEach((entry, index) => {
      const strongestAchievement = entry.achievements[0] ?? entry.summary;
      if (!strongestAchievement) {
        return;
      }

      add(
        {
          section: "proof_point",
          key: "record",
          recordId: `proof_${index + 1}`,
        },
        entry.title && entry.companyName
          ? `${entry.title} proof at ${entry.companyName}`
          : `Proof point ${index + 1}`,
        {
          title: entry.title ?? entry.companyName ?? `Proof point ${index + 1}`,
          claim: strongestAchievement,
          heroMetric: null,
          supportingContext: entry.summary,
          employerName: entry.companyName ?? null,
          roleTitle: entry.title ?? null,
          roleFamilies: [],
          projectIds: [],
          linkIds: [],
        },
        0.42,
        [strongestAchievement, entry.summary ?? "", entry.companyName ?? ""],
      );
    });
  }

  return sanitizeStageCandidates(
    input,
    ResumeImportStageExtractionResultSchema.parse({
      stage: input.stage,
      analysisProviderKind: "deterministic",
      analysisProviderLabel: providerLabel,
      candidates,
      notes: extraction.notes,
    }),
  );
}
