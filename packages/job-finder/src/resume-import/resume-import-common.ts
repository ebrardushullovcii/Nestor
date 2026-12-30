import { isDeepStrictEqual } from "node:util";
import {
  extractMetricTokens,
  normalizeProofEntityName,
  type CandidateExperience,
  type CandidateProfile,
  type ResumeImportFieldCandidate,
} from "@nestor/contracts";

import {
  areEquivalentEducationRecords,
  areEquivalentCertificationReadings,
  areEquivalentExperienceRecords,
} from "./resume-record-identity";
import { normalizeText } from "../shared/shared";

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A bare dollar sign does not identify which dollar the person means. */
export function normalizeImportCurrency(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const token = value.trim().toUpperCase();
  if (token === "€") return "EUR";
  if (token === "£") return "GBP";
  return token && token !== "$" ? token : null;
}

export function isClearlyResumeDateRange(value: unknown): boolean {
  if (typeof value !== "string") {
    return false;
  }

  const trimmed = value.trim();
  // The offline phone matcher may see the whole range or just one
  // dotted date when an en dash separates the dates.
  return (
    /^(?:19|20)\d{2}\s*[-–—]\s*(?:19|20)\d{2}$/u.test(trimmed) ||
    /^(?:\d{1,2}\.)?\d{1,2}\.(?:19|20)\d{2}(?:\s*[-–—]\s*(?:\d{1,2}\.)?\d{1,2}\.(?:19|20)\d{2})?$/u.test(
      trimmed,
    )
  );
}

/** The identity read from the document, independently of later profile edits. */
export function deriveBaseResumeSourceIdentity(
  candidates: readonly ResumeImportFieldCandidate[],
): CandidateProfile["baseResume"]["sourceIdentity"] | undefined {
  const source = candidates.filter(
    (candidate) => candidate.sourceKind === "model_identity_summary",
  );
  if (!source.length) return undefined;
  const field = (section: string, key: string) => {
    const value = source.find(
      (candidate) =>
        candidate.target.section === section &&
        candidate.target.key === key &&
        typeof candidate.value === "string",
    )?.value;
    return typeof value === "string" ? value : null;
  };
  return {
    fullName: field("identity", "fullName"),
    email: field("contact", "email"),
  };
}

export function stringifyCandidateTarget(
  candidate: ResumeImportFieldCandidate,
): string {
  return [
    candidate.target.section,
    candidate.target.key,
    candidate.target.recordId ?? "",
  ]
    .join("|")
    .trim();
}

export function areEquivalentRecordCandidates(
  left: ResumeImportFieldCandidate,
  right: ResumeImportFieldCandidate,
  experiences?: readonly CandidateExperience[],
): boolean {
  if (
    left.target.section !== right.target.section ||
    left.target.key !== right.target.key
  ) {
    return false;
  }

  switch (left.target.section) {
    case "experience":
      return (
        areEquivalentExperienceRecords(left.value, right.value) ||
        areEquivalentExperienceStubs(left.value, right.value)
      );
    case "education":
      return (
        areEquivalentEducationRecords(
          left.value,
          right.value,
          educationReadingsShareSource(left, right),
        ) || areEquivalentEducationStubs(left.value, right.value)
      );
    case "language":
      return sameRecordField(left.value, right.value, "language");
    case "proof_point":
      return sameProofPoint(left.value, right.value, experiences);
    case "link":
      return sameRecordField(left.value, right.value, "url");
    case "project":
      return sameRecordField(left.value, right.value, "name");
    case "certification":
      return (
        sameRecordField(left.value, right.value, "name") ||
        areEquivalentCertificationReadings(left.value, right.value)
      );
    default:
      return false;
  }
}

function educationReadingsShareSource(
  left: ResumeImportFieldCandidate,
  right: ResumeImportFieldCandidate,
): boolean {
  if (left.sourceBlockIds.some((id) => right.sourceBlockIds.includes(id)))
    return true;

  const schools = [left.value, right.value].flatMap((value) =>
    isObject(value) && typeof value.schoolName === "string"
      ? [normalizeText(value.schoolName)]
      : [],
  );
  const evidenceParts = (candidate: ResumeImportFieldCandidate) =>
    [
      candidate.evidenceText ?? "",
      ...(candidate.evidenceText?.split(/\r?\n/) ?? []),
    ]
      .map(normalizeText)
      .filter((text) => {
        const beyondSchool = schools.reduce(
          (remaining, school) =>
            school ? remaining.replaceAll(school, "").trim() : remaining,
          text,
        );
        return /[a-z]/.test(beyondSchool);
      });
  const leftEvidence = evidenceParts(left);
  return evidenceParts(right).some((rightText) =>
    leftEvidence.some(
      (leftText) =>
        ` ${leftText} `.includes(` ${rightText} `) ||
        ` ${rightText} `.includes(` ${leftText} `),
    ),
  );
}

function recordFieldText(value: unknown, key: string): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return "";
  }
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "string"
    ? field.trim().toLowerCase().replace(/\s+/g, " ").replace(/\/+$/, "")
    : "";
}

/**
 * The model read a role without its employer and with a shortened title;
 * the text reader found the employer line. Same start month plus a title
 * that shares its main words is the same job, not a second one.
 */
function areEquivalentExperienceStubs(left: unknown, right: unknown): boolean {
  const leftCompany = recordFieldText(left, "companyName");
  const rightCompany = recordFieldText(right, "companyName");
  if (leftCompany && rightCompany) {
    // Text and page images can give exactly the same undated role different
    // candidate IDs. Company and title alone cannot identify a stint.
    return (
      Boolean(recordFieldText(left, "title")) && isDeepStrictEqual(left, right)
    );
  }
  const leftStart = recordFieldText(left, "startDate");
  const rightStart = recordFieldText(right, "startDate");
  if (!leftStart || leftStart !== rightStart) {
    return false;
  }
  const leftTitle = recordFieldText(left, "title");
  const rightTitle = recordFieldText(right, "title");
  if (!leftTitle || !rightTitle) {
    return false;
  }
  const tokens = (text: string) =>
    new Set(text.split(/[^a-z0-9]+/).filter((token) => token.length >= 3));
  const leftTokens = tokens(leftTitle);
  const rightTokens = tokens(rightTitle);
  const shared = [...leftTokens].filter((token) => rightTokens.has(token));
  return shared.length >= Math.min(leftTokens.size, rightTokens.size, 2);
}

function exactIdField(value: unknown, key: string): string {
  if (!isObject(value)) return "";
  const field = value[key];
  return typeof field === "string" ? field.trim() : "";
}

export function proofHasExplicitProvenance(value: unknown): boolean {
  if (!isObject(value)) return false;
  return Boolean(
    exactIdField(value, "experienceId") ||
    normalizeProofEntityName(
      typeof value.employerName === "string" ? value.employerName : "",
    ) ||
    normalizeProofEntityName(
      typeof value.roleTitle === "string" ? value.roleTitle : "",
    ) ||
    toStringArray(value.projectIds).length > 0,
  );
}

function sortedExactIdList(value: unknown): string[] {
  return [
    ...new Set(
      toStringArray(value)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ].sort();
}

function metricSetsEqual(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  if (left.size !== right.size) return false;
  for (const metric of left) {
    if (!right.has(metric)) return false;
  }
  return true;
}

function experienceMatchesUniqueEmployerRole(
  owner: ReturnType<typeof resolveEffectiveProofOwner>,
  other: ReturnType<typeof resolveEffectiveProofOwner>,
  experiences?: readonly CandidateExperience[],
): boolean {
  if (
    owner.unresolvedExperienceId ||
    !owner.employer ||
    owner.employer !== other.employer ||
    (owner.role && owner.role !== other.role) ||
    !experiences
  ) {
    return false;
  }
  const matchingNonDraft = experiences.filter(
    (exp) =>
      !exp.isDraft &&
      normalizeProofEntityName(exp.companyName) === owner.employer &&
      (!owner.role || normalizeProofEntityName(exp.title) === owner.role),
  );
  return (
    matchingNonDraft.length === 1 &&
    matchingNonDraft[0]?.id.trim() === owner.experienceId
  );
}

function proofResultsConflict(
  left: unknown,
  right: unknown,
  experiences?: readonly CandidateExperience[],
): boolean {
  const leftHero = recordFieldText(left, "heroMetric");
  const rightHero = recordFieldText(right, "heroMetric");
  if (leftHero && rightHero && leftHero !== rightHero) {
    return true;
  }

  const primaryText = (value: unknown) =>
    isObject(value)
      ? [value.title, value.claim, value.heroMetric]
          .filter(
            (part): part is string =>
              typeof part === "string" && part.trim().length > 0,
          )
          .join(" ")
      : "";
  const leftPrimaryMetrics = extractMetricTokens(primaryText(left));
  const rightPrimaryMetrics = extractMetricTokens(primaryText(right));

  // If both sides carry metrics, they must agree exactly (e.g. 50% vs 90% conflict).
  if (
    leftPrimaryMetrics.size > 0 &&
    rightPrimaryMetrics.size > 0 &&
    !metricSetsEqual(leftPrimaryMetrics, rightPrimaryMetrics)
  ) {
    return true;
  }

  const leftContext =
    isObject(left) && typeof left.supportingContext === "string"
      ? left.supportingContext.trim()
      : "";
  const rightContext =
    isObject(right) && typeof right.supportingContext === "string"
      ? right.supportingContext.trim()
      : "";
  const leftContextMetrics = extractMetricTokens(leftContext);
  const rightContextMetrics = extractMetricTokens(rightContext);
  if (
    leftContextMetrics.size > 0 &&
    rightContextMetrics.size > 0 &&
    !metricSetsEqual(leftContextMetrics, rightContextMetrics)
  ) {
    return true;
  }

  // Whenever one side adds or narrows provenance scope (experienceId,
  // employerName, roleTitle, or projectIds) that the other side lacks, never
  // let the less-scoped side's unverified metrics, supportingContext, or
  // heroMetric get absorbed into the newly scoped employer/role/project.
  const leftOwner = resolveEffectiveProofOwner(left, experiences);
  const rightOwner = resolveEffectiveProofOwner(right, experiences);
  const leftProjects = sortedExactIdList(isObject(left) ? left.projectIds : []);
  const rightProjects = sortedExactIdList(
    isObject(right) ? right.projectIds : [],
  );
  const leftAddsExperienceOnly = Boolean(
    leftOwner.experienceId &&
    !rightOwner.experienceId &&
    !experienceMatchesUniqueEmployerRole(leftOwner, rightOwner, experiences),
  );
  const rightAddsExperienceOnly = Boolean(
    rightOwner.experienceId &&
    !leftOwner.experienceId &&
    !experienceMatchesUniqueEmployerRole(rightOwner, leftOwner, experiences),
  );
  const leftAddsScope = Boolean(
    leftAddsExperienceOnly ||
    (leftOwner.employer && !rightOwner.employer) ||
    (leftOwner.role && !rightOwner.role) ||
    (leftProjects.length > 0 && rightProjects.length === 0),
  );
  const rightAddsScope = Boolean(
    rightAddsExperienceOnly ||
    (rightOwner.employer && !leftOwner.employer) ||
    (rightOwner.role && !leftOwner.role) ||
    (rightProjects.length > 0 && leftProjects.length === 0),
  );

  if (leftAddsScope || rightAddsScope) {
    const leftAllMetrics = new Set([
      ...leftPrimaryMetrics,
      ...leftContextMetrics,
    ]);
    const rightAllMetrics = new Set([
      ...rightPrimaryMetrics,
      ...rightContextMetrics,
    ]);
    const leftContextText = recordFieldText(left, "supportingContext");
    const rightContextText = recordFieldText(right, "supportingContext");
    const leftLinks = new Set(
      sortedExactIdList(isObject(left) ? left.linkIds : []),
    );
    const rightLinks = new Set(
      sortedExactIdList(isObject(right) ? right.linkIds : []),
    );
    const leftProjectSet = new Set(leftProjects);
    const rightProjectSet = new Set(rightProjects);
    const leftFamilies = new Set(
      toStringArray(isObject(left) ? left.roleFamilies : []).map(normalizeText),
    );
    const rightFamilies = new Set(
      toStringArray(isObject(right) ? right.roleFamilies : []).map(
        normalizeText,
      ),
    );
    const hasExtraUnverifiedDetails = (
      donorMetrics: ReadonlySet<string>,
      recipientMetrics: ReadonlySet<string>,
      donorContext: string,
      recipientContext: string,
      donorHero: string,
      recipientHero: string,
      donorLinks: ReadonlySet<string>,
      recipientLinks: ReadonlySet<string>,
      donorProjects: ReadonlySet<string>,
      recipientProjects: ReadonlySet<string>,
      donorFamilies: ReadonlySet<string>,
      recipientFamilies: ReadonlySet<string>,
    ): boolean =>
      [...donorMetrics].some((metric) => !recipientMetrics.has(metric)) ||
      (Boolean(donorContext) && donorContext !== recipientContext) ||
      (Boolean(donorHero) && donorHero !== recipientHero) ||
      [...donorLinks].some((id) => !recipientLinks.has(id)) ||
      [...donorProjects].some((id) => !recipientProjects.has(id)) ||
      [...donorFamilies].some((family) => !recipientFamilies.has(family));

    if (
      leftAddsScope &&
      hasExtraUnverifiedDetails(
        rightAllMetrics,
        leftAllMetrics,
        rightContextText,
        leftContextText,
        rightHero,
        leftHero,
        rightLinks,
        leftLinks,
        rightProjectSet,
        leftProjectSet,
        rightFamilies,
        leftFamilies,
      )
    ) {
      return true;
    }
    if (
      rightAddsScope &&
      hasExtraUnverifiedDetails(
        leftAllMetrics,
        rightAllMetrics,
        leftContextText,
        rightContextText,
        leftHero,
        rightHero,
        leftLinks,
        rightLinks,
        leftProjectSet,
        rightProjectSet,
        leftFamilies,
        rightFamilies,
      )
    ) {
      return true;
    }
  }

  return false;
}

function resolveEffectiveProofOwner(
  value: unknown,
  experiences?: readonly CandidateExperience[],
): {
  experienceId: string;
  employer: string;
  role: string;
  unresolvedExperienceId: boolean;
} {
  // Preserve case sensitivity on experienceId so case-distinct IDs never collide.
  const experienceId = exactIdField(value, "experienceId");
  const explicitEmployer = normalizeProofEntityName(
    isObject(value) && typeof value.employerName === "string"
      ? value.employerName
      : "",
  );
  const explicitRole = normalizeProofEntityName(
    isObject(value) && typeof value.roleTitle === "string"
      ? value.roleTitle
      : "",
  );
  if (!experienceId) {
    return {
      experienceId: "",
      employer: explicitEmployer,
      role: explicitRole,
      unresolvedExperienceId: false,
    };
  }
  const confirmed = experiences?.find(
    (exp) => !exp.isDraft && exp.id.trim() === experienceId,
  );
  if (confirmed) {
    return {
      experienceId,
      employer:
        normalizeProofEntityName(confirmed.companyName) || explicitEmployer,
      role: normalizeProofEntityName(confirmed.title) || explicitRole,
      unresolvedExperienceId: false,
    };
  }
  return {
    experienceId,
    employer: explicitEmployer,
    role: explicitRole,
    unresolvedExperienceId: true,
  };
}

function proofProvenanceConflicts(
  left: unknown,
  right: unknown,
  experiences?: readonly CandidateExperience[],
): boolean {
  const leftOwner = resolveEffectiveProofOwner(left, experiences);
  const rightOwner = resolveEffectiveProofOwner(right, experiences);

  if (
    leftOwner.experienceId &&
    rightOwner.experienceId &&
    leftOwner.experienceId !== rightOwner.experienceId
  ) {
    return true;
  }

  // Never merge a record with an experienceId and a record naming an employer/role
  // without a matching experienceId unless the experienceId is confirmed to
  // belong to the exact same employer (and non-conflicting role).
  if (leftOwner.experienceId && !rightOwner.experienceId) {
    if (
      experiences &&
      leftOwner.unresolvedExperienceId &&
      (rightOwner.employer || rightOwner.role)
    ) {
      return true;
    }
    if (
      rightOwner.employer &&
      (!leftOwner.employer || leftOwner.employer !== rightOwner.employer)
    ) {
      return true;
    }
    if (
      rightOwner.role &&
      ((leftOwner.unresolvedExperienceId && !leftOwner.role) ||
        (leftOwner.role && leftOwner.role !== rightOwner.role))
    ) {
      return true;
    }
    if (
      (rightOwner.employer || rightOwner.role) &&
      !experienceMatchesUniqueEmployerRole(leftOwner, rightOwner, experiences)
    ) {
      return true;
    }
  }
  if (rightOwner.experienceId && !leftOwner.experienceId) {
    if (
      experiences &&
      rightOwner.unresolvedExperienceId &&
      (leftOwner.employer || leftOwner.role)
    ) {
      return true;
    }
    if (
      leftOwner.employer &&
      (!rightOwner.employer || rightOwner.employer !== leftOwner.employer)
    ) {
      return true;
    }
    if (
      leftOwner.role &&
      ((rightOwner.unresolvedExperienceId && !rightOwner.role) ||
        (rightOwner.role && rightOwner.role !== leftOwner.role))
    ) {
      return true;
    }
    if (
      (leftOwner.employer || leftOwner.role) &&
      !experienceMatchesUniqueEmployerRole(rightOwner, leftOwner, experiences)
    ) {
      return true;
    }
  }

  if (
    leftOwner.employer &&
    rightOwner.employer &&
    leftOwner.employer !== rightOwner.employer
  ) {
    return true;
  }

  if (leftOwner.role && rightOwner.role && leftOwner.role !== rightOwner.role) {
    return true;
  }

  const leftProjects = sortedExactIdList(isObject(left) ? left.projectIds : []);
  const rightProjects = sortedExactIdList(
    isObject(right) ? right.projectIds : [],
  );
  if (
    leftProjects.length > 0 &&
    rightProjects.length > 0 &&
    leftProjects.join("\u0000") !== rightProjects.join("\u0000")
  ) {
    return true;
  }

  const leftHasEmployerScope = Boolean(
    leftOwner.experienceId || leftOwner.employer,
  );
  const rightHasEmployerScope = Boolean(
    rightOwner.experienceId || rightOwner.employer,
  );
  if (
    (leftHasEmployerScope &&
      leftProjects.length === 0 &&
      !rightHasEmployerScope &&
      rightProjects.length > 0) ||
    (rightHasEmployerScope &&
      rightProjects.length === 0 &&
      !leftHasEmployerScope &&
      leftProjects.length > 0)
  ) {
    return true;
  }

  return false;
}

export function sameProofPoint(
  left: unknown,
  right: unknown,
  experiences?: readonly CandidateExperience[],
): boolean {
  if (
    !sameRecordField(left, right, "title") ||
    !sameRecordField(left, right, "claim")
  ) {
    return false;
  }
  if (proofResultsConflict(left, right, experiences)) {
    return false;
  }
  if (proofProvenanceConflicts(left, right, experiences)) {
    return false;
  }
  return true;
}

export function sameProofProvenance(
  left: unknown,
  right: unknown,
  experiences?: readonly CandidateExperience[],
): boolean {
  if (!isObject(left) || !isObject(right)) return false;
  const leftOwner = resolveEffectiveProofOwner(left, experiences);
  const rightOwner = resolveEffectiveProofOwner(right, experiences);
  return (
    leftOwner.experienceId === rightOwner.experienceId &&
    leftOwner.employer === rightOwner.employer &&
    leftOwner.role === rightOwner.role &&
    sortedExactIdList(left.projectIds).join("\u0000") ===
      sortedExactIdList(right.projectIds).join("\u0000")
  );
}

/**
 * Combines saved experiences with distinct incoming experience candidates from
 * the current import run so proof reconciliation and merging never treat an
 * employer+role as unique when a second stint is arriving in the same import.
 */
export function buildEffectiveExperiencesForProofReconciliation(
  savedExperiences: readonly CandidateExperience[],
  candidates: readonly ResumeImportFieldCandidate[],
): CandidateExperience[] {
  const effective: CandidateExperience[] = [...savedExperiences];

  for (const candidate of candidates) {
    if (
      candidate.target.section !== "experience" ||
      candidate.target.key !== "record" ||
      !isObject(candidate.value)
    ) {
      continue;
    }

    const companyName =
      typeof candidate.value.companyName === "string"
        ? candidate.value.companyName.trim()
        : "";
    if (!companyName) {
      continue;
    }

    const title =
      typeof candidate.value.title === "string"
        ? candidate.value.title.trim()
        : "";
    const requestedId =
      (typeof candidate.value.id === "string" && candidate.value.id.trim()) ||
      candidate.target.recordId?.trim() ||
      `incoming_${candidate.id}`;
    const id = effective.some((existing) => existing.id.trim() === requestedId)
      ? `incoming_${candidate.id}`
      : requestedId;
    const incomingRecord: CandidateExperience = {
      id,
      companyName,
      companyUrl: null,
      title: title || null,
      employmentType: null,
      location:
        typeof candidate.value.location === "string"
          ? candidate.value.location.trim() || null
          : null,
      workMode: [],
      startDate:
        typeof candidate.value.startDate === "string"
          ? candidate.value.startDate.trim() || null
          : null,
      endDate:
        typeof candidate.value.endDate === "string"
          ? candidate.value.endDate.trim() || null
          : null,
      isCurrent: Boolean(candidate.value.isCurrent),
      isDraft: Boolean(candidate.value.isDraft),
      summary: null,
      achievements: [],
      skills: [],
      domainTags: [],
      peopleManagementScope: null,
      ownershipScope: null,
    };

    const alreadyTracked = effective.some(
      (existing) =>
        areEquivalentExperienceRecords(existing, incomingRecord) ||
        areEquivalentExperienceStubs(existing, incomingRecord),
    );
    if (!alreadyTracked) {
      effective.push(incomingRecord);
    }
  }

  return effective;
}

/** Two reads of the same language, link, project or certificate. */
function sameRecordField(left: unknown, right: unknown, key: string): boolean {
  const leftText = recordFieldText(left, key);
  const rightText = recordFieldText(right, key);
  return leftText.length > 0 && leftText === rightText;
}

/**
 * The model often names the degree but not the school, while the text reader
 * finds the school line: same qualification, read twice. When one side has no
 * school, matching degree and field is enough to treat them as one.
 */
function areEquivalentEducationStubs(left: unknown, right: unknown): boolean {
  const leftSchool = recordFieldText(left, "schoolName");
  const rightSchool = recordFieldText(right, "schoolName");
  if (leftSchool && rightSchool) {
    return false;
  }
  const leftDegree = recordFieldText(left, "degree");
  const rightDegree = recordFieldText(right, "degree");
  const leftField = recordFieldText(left, "fieldOfStudy");
  const rightField = recordFieldText(right, "fieldOfStudy");
  const degreeMatches =
    leftDegree.length > 0 &&
    rightDegree.length > 0 &&
    (leftDegree === rightDegree ||
      leftDegree.includes(rightDegree) ||
      rightDegree.includes(leftDegree));
  const fieldMatches =
    leftField.length > 0 &&
    rightField.length > 0 &&
    (leftField === rightField ||
      leftField.includes(rightField) ||
      rightField.includes(leftField));
  return degreeMatches && (!leftField || !rightField || fieldMatches);
}

export function toStringArray(value: unknown): string[] {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? splitListString(trimmed) : [];
  }

  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .flatMap((entry) =>
      typeof entry === "string" ? splitListString(entry.trim()) : [],
    )
    .filter(Boolean);
}

export function toCandidateListValues(
  candidate: Pick<ResumeImportFieldCandidate, "target" | "value">,
): string[] {
  if (
    candidate.target.key === "locations" ||
    candidate.target.key === "targetRoles"
  ) {
    const entries =
      typeof candidate.value === "string"
        ? [candidate.value]
        : Array.isArray(candidate.value)
          ? candidate.value.filter(
              (entry): entry is string => typeof entry === "string",
            )
          : [];

    return entries.map((entry) => entry.trim()).filter(Boolean);
  }

  return toStringArray(candidate.value);
}

export function toNarrativeStringArray(value: unknown): string[] {
  const entries =
    typeof value === "string"
      ? [value]
      : Array.isArray(value)
        ? value.filter((entry): entry is string => typeof entry === "string")
        : [];

  return (
    entries
      .flatMap((entry) => entry.split(/\r?\n\s*(?=(?:[-*•·▪◦‣]|\d+[.)])\s+)/u))
      // Split only explicit bullet boundaries. Sentences within one source
      // accomplishment carry its context and result together.
      .flatMap((entry) => entry.split(/\s+[•·▪◦‣]\s+/u))
      .map((entry) => entry.trim().replace(/^(?:[-*•·▪◦‣]\s+|\d+[.)]\s+)/u, ""))
      .map((entry) => entry.replace(/\s*\r?\n\s*/gu, " "))
      .filter(Boolean)
  );
}

export function stripImportFormatting(value: string): string {
  return value
    .replace(/(\*\*|__|~~)(.+?)\1/g, "$2")
    .replace(/(?<!\w)([*_])([^\n]+?)\1(?!\w)/g, "$2")
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/`([^`]+)`/g, "$1")
    .trim();
}

export function cleanImportedValue(value: unknown): unknown {
  if (typeof value === "string") return stripImportFormatting(value);
  if (Array.isArray(value)) return value.map(cleanImportedValue);
  if (isObject(value))
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        cleanImportedValue(entry),
      ]),
    );
  return value;
}

export function splitImportedSkills(value: string): string[] {
  return splitListString(value)
    .flatMap((entry) => {
      const match = entry.match(/^([^()]+)\(([^()]*)\)$/);
      return match
        ? [match[1]?.trim() ?? "", ...splitListString(match[2] ?? "")]
        : [entry];
    })
    .filter(Boolean);
}

function splitListString(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char === "(") depth += 1;
    if (char === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && /[,;|•]/.test(char ?? "")) {
      parts.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(value.slice(start).trim());
  return parts.filter(Boolean);
}
