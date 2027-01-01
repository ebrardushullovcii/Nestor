import type {
  ResumeImportBenchmarkCase,
  CandidateProfile,
  JobSearchPreferences,
  ResumeImportFieldCandidate,
  ResumeImportBenchmarkCaseResult,
  ResumeImportBenchmarkMetrics,
} from "@nestor/contracts";
import {
  scoreLiteralFields,
  scoreContradictionFreeRate,
  scoreEvidenceCoverage,
  scoreAutoApplyPrecision,
  scoreUnresolvedRate,
  buildTaxonomy,
} from "./resume-benchmark-field-scoring";
import {
  scoreRecordF1,
  scoreRecordDetailAccuracy,
  scoreOptionalRecordF1,
  summarizeRecordIdentities,
} from "./resume-benchmark-record-scoring";
import { normalizeString } from "./resume-benchmark-normalization";

function average(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }

  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function buildCaseResult(input: {
  benchmarkCase: ResumeImportBenchmarkCase;
  parserStrategy: string;
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  candidates: readonly ResumeImportFieldCandidate[];
}): ResumeImportBenchmarkCaseResult {
  const literalScores = scoreLiteralFields({
    expected: input.benchmarkCase.expected.literalFields,
    profile: input.profile,
    searchPreferences: input.searchPreferences,
  });
  // Score what later fit, tailoring and application steps can actually read.
  // A needs-review candidate is not a saved profile record.
  const scoredExperienceRecords = input.profile.experiences;
  const scoredEducationRecords = input.profile.education;
  const scoredProjectRecords = input.profile.projects;
  const scoredCertificationRecords = input.profile.certifications;
  const scoredLanguageRecords = input.profile.spokenLanguages;
  const expectedProjectRecords = input.benchmarkCase.expected.projectRecords;
  const metrics: ResumeImportBenchmarkMetrics = {
    literalFieldPrecision: literalScores.literalFieldPrecision,
    literalFieldRecall: literalScores.literalFieldRecall,
    experienceRecordF1: scoreRecordF1({
      expected: input.benchmarkCase.expected.experienceRecords,
      actual: scoredExperienceRecords,
      keys: ["title", "companyName"],
    }),
    experienceDetailAccuracy: scoreRecordDetailAccuracy({
      expected: input.benchmarkCase.expected.experienceRecords,
      actual: scoredExperienceRecords,
      identityKeys: ["title", "companyName"],
      detailKeys: [
        "startDate",
        "endDate",
        "isCurrent",
        "location",
        "summary",
        "achievements",
      ],
    }),
    educationRecordF1: scoreRecordF1({
      expected: input.benchmarkCase.expected.educationRecords,
      actual: scoredEducationRecords,
      keys: ["schoolName", "degree"],
    }),
    projectRecordF1: scoreOptionalRecordF1({
      expected: expectedProjectRecords,
      actual: scoredProjectRecords,
      keys: ["name"],
    }),
    certificationRecordF1: scoreOptionalRecordF1({
      expected: input.benchmarkCase.expected.certificationRecords,
      actual: scoredCertificationRecords,
      keys: ["name", "issuer"],
    }),
    languageRecordF1: scoreOptionalRecordF1({
      expected: input.benchmarkCase.expected.languageRecords,
      actual: scoredLanguageRecords,
      keys: ["language"],
    }),
    contradictionFreeRate: scoreContradictionFreeRate({
      profile: input.profile,
      forbiddenProfileText:
        input.benchmarkCase.expected.forbiddenProfileText ?? [],
    }),
    evidenceCoverage: scoreEvidenceCoverage(input.candidates),
    autoApplyPrecision: scoreAutoApplyPrecision({
      expected: input.benchmarkCase.expected.literalFields,
      candidates: input.candidates,
    }),
    unresolvedRate: scoreUnresolvedRate(input.candidates),
  };
  const taxonomy = buildTaxonomy({
    benchmarkCase: input.benchmarkCase,
    workflowCandidates: input.candidates,
    profile: input.profile,
  });

  const passed =
    metrics.literalFieldRecall >= 0.75 &&
    metrics.experienceRecordF1 >= 0.5 &&
    metrics.experienceDetailAccuracy >= 0.75 &&
    metrics.educationRecordF1 >= 0.5 &&
    metrics.projectRecordF1 >= 0.5 &&
    metrics.certificationRecordF1 >= 0.5 &&
    metrics.languageRecordF1 >= 0.5 &&
    metrics.contradictionFreeRate === 1 &&
    metrics.autoApplyPrecision >= 0.9 &&
    !taxonomy.includes("MISSING_EVIDENCE") &&
    !taxonomy.includes("OVERCONFIDENT_AUTO_APPLY") &&
    !taxonomy.includes("UNRESOLVED_SHOULD_HAVE_RESOLVED");
  const notes =
    metrics.experienceRecordF1 < 0.5
      ? [
          `Expected experience identities: ${summarizeRecordIdentities({ records: input.benchmarkCase.expected.experienceRecords, keys: ["title", "companyName"] }).join(", ")}`,
          `Actual experience identities: ${summarizeRecordIdentities({ records: scoredExperienceRecords, keys: ["title", "companyName"] }).join(", ")}`,
        ]
      : [];
  for (const candidate of input.candidates) {
    if (
      candidate.resolution === "auto_applied" &&
      candidate.sourceBlockIds.length === 0 &&
      !normalizeString(candidate.evidenceText)
    ) {
      notes.push(
        `Missing evidence: ${candidate.target.section}.${candidate.target.key} (${candidate.valuePreview ?? "empty"})`,
      );
    }
  }

  return {
    caseId: input.benchmarkCase.id,
    label: input.benchmarkCase.label,
    parserStrategy: input.parserStrategy,
    passed,
    metrics,
    taxonomy,
    notes,
  };
}

export function aggregateBenchmarkMetrics(
  results: readonly ResumeImportBenchmarkCaseResult[],
): ResumeImportBenchmarkMetrics {
  return {
    literalFieldPrecision: average(
      results.map((result) => result.metrics.literalFieldPrecision),
    ),
    literalFieldRecall: average(
      results.map((result) => result.metrics.literalFieldRecall),
    ),
    experienceRecordF1: average(
      results.map((result) => result.metrics.experienceRecordF1),
    ),
    experienceDetailAccuracy: average(
      results.map((result) => result.metrics.experienceDetailAccuracy),
    ),
    educationRecordF1: average(
      results.map((result) => result.metrics.educationRecordF1),
    ),
    projectRecordF1: average(
      results.map((result) => result.metrics.projectRecordF1),
    ),
    certificationRecordF1: average(
      results.map((result) => result.metrics.certificationRecordF1),
    ),
    languageRecordF1: average(
      results.map((result) => result.metrics.languageRecordF1),
    ),
    contradictionFreeRate: average(
      results.map((result) => result.metrics.contradictionFreeRate),
    ),
    evidenceCoverage: average(
      results.map((result) => result.metrics.evidenceCoverage),
    ),
    autoApplyPrecision: average(
      results.map((result) => result.metrics.autoApplyPrecision),
    ),
    unresolvedRate: average(
      results.map((result) => result.metrics.unresolvedRate),
    ),
  };
}
