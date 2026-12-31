import {
  normalizeProofEntityName,
  type CandidateExperience,
} from "@nestor/contracts";

import { isObject, toStringArray } from "./resume-import-text-values";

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

export function sortedExactIdList(value: unknown): string[] {
  return [
    ...new Set(
      toStringArray(value)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ].sort();
}

export function experienceMatchesUniqueEmployerRole(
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

export function resolveEffectiveProofOwner(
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

export function proofProvenanceConflicts(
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
  if (leftExperienceScopeConflicts(leftOwner, rightOwner, experiences))
    return true;
  if (rightExperienceScopeConflicts(leftOwner, rightOwner, experiences))
    return true;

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

  return proofProjectScopeConflicts(left, right, leftOwner, rightOwner);
}

function proofProjectScopeConflicts(
  left: unknown,
  right: unknown,
  leftOwner: ReturnType<typeof resolveEffectiveProofOwner>,
  rightOwner: ReturnType<typeof resolveEffectiveProofOwner>,
): boolean {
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

function leftExperienceScopeConflicts(
  leftOwner: ReturnType<typeof resolveEffectiveProofOwner>,
  rightOwner: ReturnType<typeof resolveEffectiveProofOwner>,
  experiences: readonly CandidateExperience[] | undefined,
): boolean {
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
  return false;
}

function rightExperienceScopeConflicts(
  leftOwner: ReturnType<typeof resolveEffectiveProofOwner>,
  rightOwner: ReturnType<typeof resolveEffectiveProofOwner>,
  experiences: readonly CandidateExperience[] | undefined,
): boolean {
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

  return false;
}
