import type {
  ResumeImportBenchmarkCase,
  ResumeImportFieldCandidate,
  CandidateProfile,
  ResumeImportErrorTaxonomy,
  JobSearchPreferences,
  ResumeImportBenchmarkMetrics,
} from "@nestor/contracts";
import {
  normalizeLooseString,
  normalizeString,
  normalizeBenchmarkRecordString,
} from "./resume-benchmark-normalization";
import { safeDivide } from "./resume-benchmark-metric-math";

export function buildTaxonomy(input: {
  benchmarkCase: ResumeImportBenchmarkCase;
  workflowCandidates: readonly ResumeImportFieldCandidate[];
  profile: CandidateProfile;
}): ResumeImportErrorTaxonomy[] {
  const taxonomy = new Set<ResumeImportErrorTaxonomy>();
  const expectedFields = input.benchmarkCase.expected.literalFields;
  const normalizedExpectedName = normalizeLooseString(expectedFields.fullName);
  const normalizedActualName = normalizeLooseString(input.profile.fullName);
  const normalizedExpectedLocation = normalizeLooseString(
    expectedFields.currentLocation,
  );
  const normalizedActualLocation = normalizeLooseString(
    input.profile.currentLocation,
  );

  if (
    normalizedExpectedName &&
    normalizedActualName &&
    normalizedExpectedName !== normalizedActualName
  ) {
    taxonomy.add("FIELD_MISATTRIBUTION");
  }

  if (
    normalizedExpectedLocation &&
    normalizedActualLocation &&
    normalizedExpectedLocation !== normalizedActualLocation
  ) {
    taxonomy.add("SECTION_BOUNDARY");
  }

  if (
    input.workflowCandidates.some(
      (candidate) =>
        candidate.resolution === "auto_applied" &&
        candidate.sourceBlockIds.length === 0 &&
        !normalizeString(candidate.evidenceText),
    )
  ) {
    taxonomy.add("MISSING_EVIDENCE");
  }

  if (
    input.workflowCandidates.some(
      (candidate) =>
        candidate.resolution === "auto_applied" &&
        candidate.target.key === "fullName" &&
        normalizedExpectedName !== null &&
        normalizeLooseString(candidate.value) !== normalizedExpectedName,
    )
  ) {
    taxonomy.add("OVERCONFIDENT_AUTO_APPLY");
  }

  const safeLiteralKeys = [
    "fullName",
    "currentLocation",
    "email",
    "phone",
  ] as const;

  for (const key of safeLiteralKeys) {
    const expectedValue = normalizeLooseString(
      input.benchmarkCase.expected.literalFields[key],
    );

    if (!expectedValue) {
      continue;
    }

    const autoAppliedMatchingCandidate = input.workflowCandidates.find(
      (candidate) =>
        candidate.target.key === key &&
        candidate.resolution === "auto_applied" &&
        normalizeLooseString(candidate.value) === expectedValue,
    );

    const unresolvedMatchingCandidate = input.workflowCandidates.find(
      (candidate) =>
        candidate.target.key === key &&
        normalizeLooseString(candidate.value) === expectedValue &&
        (candidate.resolution === "needs_review" ||
          candidate.resolution === "abstained"),
    );

    if (unresolvedMatchingCandidate && !autoAppliedMatchingCandidate) {
      taxonomy.add("UNRESOLVED_SHOULD_HAVE_RESOLVED");
      break;
    }
  }

  return [...taxonomy];
}

export function scoreLiteralFields(input: {
  expected: Record<string, unknown>;
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
}): Pick<
  ResumeImportBenchmarkMetrics,
  "literalFieldPrecision" | "literalFieldRecall"
> {
  const actualByKey: Record<string, unknown> = {
    fullName: input.profile.fullName,
    currentLocation: input.profile.currentLocation,
    email: input.profile.email,
    phone: input.profile.phone,
    linkedinUrl: input.profile.linkedinUrl,
    githubUrl: input.profile.githubUrl,
    portfolioUrl: input.profile.portfolioUrl,
    personalWebsiteUrl: input.profile.personalWebsiteUrl,
    salaryCurrency: input.searchPreferences.salaryCurrency,
  };

  const expectedEntries = Object.entries(input.expected);
  if (expectedEntries.length === 0) {
    return {
      literalFieldPrecision: 1,
      literalFieldRecall: 1,
    };
  }

  let matches = 0;
  let comparableActual = 0;

  for (const [key, expectedValue] of expectedEntries) {
    const expectedNormalized = normalizeLooseString(expectedValue);
    const actualNormalized = normalizeLooseString(actualByKey[key]);

    if (actualNormalized !== null) {
      comparableActual += 1;
    }

    if (
      expectedNormalized !== null &&
      actualNormalized === expectedNormalized
    ) {
      matches += 1;
    }
  }

  return {
    literalFieldPrecision: safeDivide(
      matches,
      comparableActual || expectedEntries.length,
    ),
    literalFieldRecall: safeDivide(matches, expectedEntries.length),
  };
}

export function scoreContradictionFreeRate(input: {
  profile: CandidateProfile;
  forbiddenProfileText: readonly string[];
}): number {
  if (input.forbiddenProfileText.length === 0) {
    return 1;
  }

  const { baseResume, ...savedFields } = input.profile;
  void baseResume;
  const serializedProfile = normalizeBenchmarkRecordString(
    JSON.stringify(savedFields),
  );
  const contradictionCount = input.forbiddenProfileText.filter((value) => {
    const normalized = normalizeBenchmarkRecordString(value);
    if (!normalized || !serializedProfile) return false;
    const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const startBoundary = /^[\p{L}\p{N}]/u.test(normalized)
      ? "(?<![\\p{L}\\p{N}])"
      : "";
    const endBoundary = /[\p{L}\p{N}]$/u.test(normalized)
      ? "(?![\\p{L}\\p{N}])"
      : "";
    return new RegExp(`${startBoundary}${escaped}${endBoundary}`, "u").test(
      serializedProfile,
    );
  }).length;

  return 1 - safeDivide(contradictionCount, input.forbiddenProfileText.length);
}

export function scoreEvidenceCoverage(
  candidates: readonly ResumeImportFieldCandidate[],
): number {
  const autoApplied = candidates.filter(
    (candidate) => candidate.resolution === "auto_applied",
  );

  if (autoApplied.length === 0) {
    return 1;
  }

  const grounded = autoApplied.filter(
    (candidate) =>
      candidate.sourceBlockIds.length > 0 ||
      Boolean(normalizeString(candidate.evidenceText)),
  );

  return safeDivide(grounded.length, autoApplied.length);
}

export function scoreAutoApplyPrecision(input: {
  expected: Record<string, unknown>;
  candidates: readonly ResumeImportFieldCandidate[];
}): number {
  const expectedKeys = new Set(Object.keys(input.expected));
  const comparableAutoApplied = input.candidates.filter(
    (candidate) =>
      candidate.resolution === "auto_applied" &&
      expectedKeys.has(candidate.target.key),
  );

  if (comparableAutoApplied.length === 0) {
    return 1;
  }

  let correct = 0;

  for (const candidate of comparableAutoApplied) {
    const expectedValue = input.expected[candidate.target.key];

    if (
      normalizeLooseString(candidate.value) ===
      normalizeLooseString(expectedValue)
    ) {
      correct += 1;
    }
  }

  return safeDivide(correct, comparableAutoApplied.length);
}

export function scoreUnresolvedRate(
  candidates: readonly ResumeImportFieldCandidate[],
): number {
  if (candidates.length === 0) {
    return 0;
  }

  const unresolved = candidates.filter(
    (candidate) =>
      candidate.resolution === "needs_review" ||
      candidate.resolution === "abstained",
  );

  return safeDivide(unresolved.length, candidates.length);
}
