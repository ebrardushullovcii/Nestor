import {
  extractMetricTokens,
  type CandidateExperience,
} from "@nestor/contracts";

import { normalizeText } from "../../shared/job-finder-text-and-ids";
import {
  recordFieldText,
  isObject,
  toStringArray,
  sameRecordField,
} from "../field-evidence/resume-import-text-values";
import {
  resolveEffectiveProofOwner,
  sortedExactIdList,
  proofProvenanceConflicts,
  experienceMatchesUniqueEmployerRole,
} from "../field-evidence/resume-import-proof-identity";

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

  return proofScopeAddsUnverifiedDetails(left, right, experiences, {
    leftHero,
    rightHero,
    leftPrimaryMetrics,
    rightPrimaryMetrics,
    leftContextMetrics,
    rightContextMetrics,
  });
}

function proofScopeAddsUnverifiedDetails(
  left: unknown,
  right: unknown,
  experiences: readonly CandidateExperience[] | undefined,
  {
    leftHero,
    rightHero,
    leftPrimaryMetrics,
    rightPrimaryMetrics,
    leftContextMetrics,
    rightContextMetrics,
  }: {
    leftHero: string;
    rightHero: string;
    leftPrimaryMetrics: ReadonlySet<string>;
    rightPrimaryMetrics: ReadonlySet<string>;
    leftContextMetrics: ReadonlySet<string>;
    rightContextMetrics: ReadonlySet<string>;
  },
): boolean {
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
  const { leftAddsScope, rightAddsScope } = compareProofScope(
    leftOwner,
    rightOwner,
    experiences,
    { leftProjects, rightProjects },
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
    type ProofDetails = {
      metrics: ReadonlySet<string>;
      context: string;
      hero: string;
      links: ReadonlySet<string>;
      projects: ReadonlySet<string>;
      families: ReadonlySet<string>;
    };
    const hasExtraUnverifiedDetails = (
      donor: ProofDetails,
      recipient: ProofDetails,
    ): boolean =>
      [...donor.metrics].some((metric) => !recipient.metrics.has(metric)) ||
      (Boolean(donor.context) && donor.context !== recipient.context) ||
      (Boolean(donor.hero) && donor.hero !== recipient.hero) ||
      [...donor.links].some((id) => !recipient.links.has(id)) ||
      [...donor.projects].some((id) => !recipient.projects.has(id)) ||
      [...donor.families].some((family) => !recipient.families.has(family));

    if (
      leftAddsScope &&
      hasExtraUnverifiedDetails(
        {
          metrics: rightAllMetrics,
          context: rightContextText,
          hero: rightHero,
          links: rightLinks,
          projects: rightProjectSet,
          families: rightFamilies,
        },
        {
          metrics: leftAllMetrics,
          context: leftContextText,
          hero: leftHero,
          links: leftLinks,
          projects: leftProjectSet,
          families: leftFamilies,
        },
      )
    ) {
      return true;
    }
    if (
      rightAddsScope &&
      hasExtraUnverifiedDetails(
        {
          metrics: leftAllMetrics,
          context: leftContextText,
          hero: leftHero,
          links: leftLinks,
          projects: leftProjectSet,
          families: leftFamilies,
        },
        {
          metrics: rightAllMetrics,
          context: rightContextText,
          hero: rightHero,
          links: rightLinks,
          projects: rightProjectSet,
          families: rightFamilies,
        },
      )
    ) {
      return true;
    }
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

function compareProofScope(
  leftOwner: ReturnType<typeof resolveEffectiveProofOwner>,
  rightOwner: ReturnType<typeof resolveEffectiveProofOwner>,
  experiences: readonly CandidateExperience[] | undefined,
  {
    leftProjects,
    rightProjects,
  }: { leftProjects: string[]; rightProjects: string[] },
) {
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

  return { leftAddsScope, rightAddsScope };
}
