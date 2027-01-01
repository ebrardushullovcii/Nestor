import { formatProofBankExperienceOptions } from "../../editing/profile-editor";
import type {
  ProfileEditorValues,
  ProofBankExperienceOption,
} from "../../editing/profile-editor";

export type ProofBankProjectOption = {
  value: string;
  label: string;
};

export function deriveExperienceOptionsFromForm(
  experiences: ProfileEditorValues["records"]["experiences"] | undefined,
): ProofBankExperienceOption[] {
  return formatProofBankExperienceOptions(
    (experiences ?? []).filter((exp) => !exp.sourceCandidateId),
  );
}

export function deriveProjectOptionsFromForm(
  projects: ProfileEditorValues["projects"] | undefined,
): ProofBankProjectOption[] {
  return (projects ?? []).map((project) => ({
    value: project.id,
    label: project.name.trim() || project.id,
  }));
}

function parseProofProjectIds(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(/[\n,]+/u)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function describeActiveProofProvenance(input: {
  experienceId: string | undefined;
  employerName: string | undefined;
  roleTitle: string | undefined;
  projectIds?: string | undefined;
  experienceOptions: readonly ProofBankExperienceOption[];
  projectOptions?: readonly ProofBankProjectOption[];
}): { summary: string | null; detail: string } {
  const experienceId = input.experienceId?.trim() ?? "";
  const employerName = input.employerName?.trim() ?? "";
  const roleTitle = input.roleTitle?.trim() ?? "";
  const parsedProjectIds = parseProofProjectIds(input.projectIds);
  const projectById = new Map(
    (input.projectOptions ?? []).map((project) => [project.value, project]),
  );
  const matchedProjectNames = parsedProjectIds
    .map((id) => projectById.get(id)?.label)
    .filter((label): label is string => Boolean(label));
  const projectLabel = describeProofProjects(matchedProjectNames);
  const projectSuffix = projectLabel ? ` (${projectLabel})` : "";

  if (experienceId) {
    const matched = input.experienceOptions.find(
      (option) => option.value === experienceId,
    );
    if (matched) {
      return {
        summary: `${matched.label}${projectSuffix}`,
        detail: `Active attribution: ${matched.label}${projectSuffix} (linked work experience overrides manual employer/role until set to None).`,
      };
    }
    const fallbackManual = [employerName, roleTitle]
      .filter(Boolean)
      .join(" — ");
    return {
      summary:
        fallbackManual ||
        projectLabel ||
        `Missing/draft link (${experienceId})`,
      detail: `Linked work experience (${experienceId}) is missing or still a draft. Choose a saved role or "None / independent or unattributed" to clear it.`,
    };
  }
  if (employerName) {
    const manual = [employerName, roleTitle].filter(Boolean).join(" — ");
    return {
      summary: `${manual}${projectSuffix}`,
      detail: `Active attribution: ${manual}${projectSuffix}.`,
    };
  }
  if (parsedProjectIds.length > 0) {
    if (projectLabel) {
      const base = projectLabel;
      const withRole = roleTitle ? `${base} — ${roleTitle}` : base;
      return {
        summary: withRole,
        detail: `Active attribution: ${withRole}.`,
      };
    }
    return {
      summary: `Missing project link (${parsedProjectIds.join(", ")})`,
      detail: `Linked project (${parsedProjectIds.join(", ")}) is missing. Update Related project IDs or link a saved work experience.`,
    };
  }
  if (roleTitle) {
    return {
      summary: `${roleTitle} (no employer named)`,
      detail: `Active attribution: ${roleTitle} (no employer named).`,
    };
  }
  return {
    summary: null,
    detail:
      "Active attribution: No explicit link saved (matches a saved role or project only if uniquely grounded in its achievements; otherwise shown as unattributed).",
  };
}

function describeProofProjects(names: readonly string[]): string {
  if (names.length === 0) return "";
  return (names.length === 1 ? "Project: " : "Projects: ") + names.join(", ");
}
