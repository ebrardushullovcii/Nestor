function pickLevelValue(level: number, values: readonly number[]): number {
  const index = Math.max(0, Math.min(values.length - 1, level - 1));
  return values[index] ?? values[values.length - 1] ?? Number.MAX_SAFE_INTEGER;
}

export function truncateMiddle(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value;
  }

  const omittedCount = value.length - maxChars;
  const marker = ` ...[truncated ${omittedCount} chars for model fit]... `;

  if (maxChars <= marker.length + 2) {
    return value.slice(0, maxChars);
  }

  const available = maxChars - marker.length;
  const headLength = Math.max(1, Math.ceil(available * 0.65));
  const tailLength = Math.max(1, available - headLength);

  return `${value.slice(0, headLength)}${marker}${value.slice(value.length - tailLength)}`;
}

export function matchesPathSuffix(
  path: readonly string[],
  suffix: readonly string[],
): boolean {
  if (suffix.length > path.length) {
    return false;
  }

  return suffix.every(
    (segment, index) => path[path.length - suffix.length + index] === segment,
  );
}

export function stringLimitForPath(
  path: readonly string[],
  level: number,
): number {
  const key = path[path.length - 1] ?? "";

  if (!Number.isFinite(level) || level < 1) {
    return Number.MAX_SAFE_INTEGER;
  }

  if (
    key === "id" ||
    key === "jobId" ||
    key === "draftId" ||
    key === "runId" ||
    key === "recordId" ||
    key.endsWith("Id") ||
    key === "email" ||
    key === "phone" ||
    key === "pageUrl" ||
    key.endsWith("Url")
  ) {
    return 512;
  }

  if (key === "request") {
    return pickLevelValue(level, [16_000, 10_000, 6_000]);
  }

  if (
    key === "resumeText" ||
    key === "baseResumeText" ||
    key === "textContent" ||
    key === "fullText" ||
    key === "pageText"
  ) {
    return pickLevelValue(level, [28_000, 16_000, 9_000]);
  }

  if (matchesPathSuffix(path, ["documentBundle", "blocks", "text"])) {
    return pickLevelValue(level, [2_400, 1_400, 800]);
  }

  if (key === "description") {
    return pickLevelValue(level, [12_000, 7_000, 4_000]);
  }

  if (key === "content") {
    return pickLevelValue(level, [6_000, 3_000, 1_600]);
  }

  if (key === "summary" || key.endsWith("Summary")) {
    return pickLevelValue(level, [2_400, 1_200, 700]);
  }

  if (key === "text" || key === "evidenceText") {
    return pickLevelValue(level, [1_400, 800, 500]);
  }

  if (
    key === "valuePreview" ||
    key === "reason" ||
    key === "supportingContext"
  ) {
    return pickLevelValue(level, [800, 500, 300]);
  }

  return pickLevelValue(level, [600, 360, 220]);
}

export function arrayLimitForPath(
  path: readonly string[],
  level: number,
  value: readonly unknown[],
): number {
  const key = path[path.length - 1] ?? "";
  const containsObjects = value.some(
    (entry) =>
      Boolean(entry) && typeof entry === "object" && !Array.isArray(entry),
  );

  if (!Number.isFinite(level) || level < 1) {
    return Number.MAX_SAFE_INTEGER;
  }

  if (matchesPathSuffix(path, ["documentBundle", "blocks"])) {
    return pickLevelValue(level, [32, 24, 20]);
  }

  if (matchesPathSuffix(path, ["groundingEvidence", "items"])) {
    return pickLevelValue(level, [64, 48, 32]);
  }

  if (key === "sections") {
    return pickLevelValue(level, [8, 7, 6]);
  }

  if (key === "entries") {
    return pickLevelValue(level, [8, 6, 4]);
  }

  if (key === "bullets") {
    return pickLevelValue(level, [8, 6, 4]);
  }

  if (key === "experiences") {
    return pickLevelValue(level, [8, 6, 4]);
  }

  if (key === "projects") {
    return pickLevelValue(level, [6, 4, 3]);
  }

  if (key === "education") {
    return pickLevelValue(level, [4, 4, 3]);
  }

  if (key === "certifications") {
    return pickLevelValue(level, [6, 4, 3]);
  }

  if (key === "links" || key === "targets") {
    return pickLevelValue(level, [10, 8, 6]);
  }

  if (key === "spokenLanguages" || key === "proofBank") {
    return pickLevelValue(level, [8, 6, 4]);
  }

  if (
    key === "validationIssues" ||
    key === "evidenceRefs" ||
    key === "summaryEvidenceRefs" ||
    key === "outcomeEvidenceRefs" ||
    key === "bulletEvidenceRefs" ||
    key === "conversationFacts" ||
    key === "relevantReviewItems" ||
    key === "companyNotes" ||
    key === "domainVocabulary" ||
    key === "priorityThemes" ||
    key === "responsibilities" ||
    key === "minimumQualifications" ||
    key === "preferredQualifications" ||
    key === "benefits" ||
    key === "skills" ||
    key === "targetRoles" ||
    key === "locations" ||
    key === "excludedLocations" ||
    key === "jobFamilies" ||
    key === "targetIndustries" ||
    key === "targetCompanyStages" ||
    key === "employmentTypes" ||
    key === "companyBlacklist" ||
    key === "companyWhitelist" ||
    key === "experienceHighlights" ||
    key === "coreSkills" ||
    key === "listingRequestedSkills" ||
    key === "targetedKeywords" ||
    key === "additionalSkills" ||
    key === "languages" ||
    key === "customAnswers" ||
    key === "notes" ||
    key === "warnings"
  ) {
    return pickLevelValue(level, [20, 12, 8]);
  }

  return containsObjects
    ? pickLevelValue(level, [12, 8, 6])
    : pickLevelValue(level, [20, 12, 8]);
}

export function shouldDropKey(path: readonly string[], level: number): boolean {
  const key = path[path.length - 1] ?? "";

  if (level < 1) {
    return false;
  }

  if (
    key === "sourceRefs" ||
    key === "alternatives" ||
    key === "confidenceBreakdown"
  ) {
    return true;
  }

  if (level >= 2 && key === "analysisWarnings") {
    return true;
  }

  return false;
}
