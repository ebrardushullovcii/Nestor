import type { ResolvedResumeImportSelection } from "./resume-import-apply-input";
import {
  type ResumeImportFieldCandidate,
  type WorkMode,
  workModeValues,
} from "@nestor/contracts";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";
import {
  toStringArray,
  toCandidateListValues,
} from "../workflow/resume-import-common";

export function selectList(
  selection: ResolvedResumeImportSelection,
  candidate: ResumeImportFieldCandidate,
  confirmedCandidateId: string | null,
) {
  switch (candidate.target.key) {
    case "record":
      if (candidate.target.section === "skill") {
        selection.scalarFields.skills = uniqueStrings([
          ...(selection.scalarFields.skills ?? []),
          ...toStringArray(candidate.value),
        ]);
      }
      break;
    case "targetRoles":
      selection.scalarFields.targetRoles = uniqueStrings([
        ...(selection.scalarFields.targetRoles ?? []),
        ...toCandidateListValues(candidate),
      ]);
      break;
    case "locations":
      selection.scalarFields.locations = uniqueStrings([
        ...(selection.scalarFields.locations ?? []),
        ...toCandidateListValues(candidate),
      ]);
      break;
    case "employmentTypes": {
      const existing = selection.scalarFields.employmentTypes;
      const explicit = candidate.id === confirmedCandidateId;
      if (!existing?.explicit || explicit) {
        selection.scalarFields.employmentTypes = {
          values: explicit
            ? toStringArray(candidate.value)
            : uniqueStrings([
                ...(existing?.values ?? []),
                ...toStringArray(candidate.value),
              ]),
          explicit,
        };
      }
      break;
    }
    case "workModes":
      selection.scalarFields.workModes = uniqueStrings([
        ...(selection.scalarFields.workModes ?? []),
        ...toCandidateListValues(candidate)
          .map((entry) => entry.trim().toLowerCase())
          .filter((entry): entry is WorkMode =>
            (workModeValues as readonly string[]).includes(entry),
          ),
      ]);
      break;
    case "skills":
      selection.scalarFields.skills = uniqueStrings([
        ...(selection.scalarFields.skills ?? []),
        ...toStringArray(candidate.value),
      ]);
      break;
    default:
      selectSkillGroup(selection, candidate);
  }
}

function selectSkillGroup(
  selection: ResolvedResumeImportSelection,
  candidate: ResumeImportFieldCandidate,
) {
  const existingSkillGroups = selection.scalarFields.skillGroups ?? {
    coreSkills: [],
    tools: [],
    languagesAndFrameworks: [],
    softSkills: [],
    highlightedSkills: [],
  };
  const nextValues = toStringArray(candidate.value);
  if (candidate.target.key === "skillGroups.coreSkills") {
    existingSkillGroups.coreSkills = uniqueStrings([
      ...existingSkillGroups.coreSkills,
      ...nextValues,
    ]);
  }
  if (candidate.target.key === "skillGroups.tools") {
    existingSkillGroups.tools = uniqueStrings([
      ...existingSkillGroups.tools,
      ...nextValues,
    ]);
  }
  if (candidate.target.key === "skillGroups.languagesAndFrameworks") {
    existingSkillGroups.languagesAndFrameworks = uniqueStrings([
      ...existingSkillGroups.languagesAndFrameworks,
      ...nextValues,
    ]);
  }
  if (candidate.target.key === "skillGroups.softSkills") {
    existingSkillGroups.softSkills = uniqueStrings([
      ...existingSkillGroups.softSkills,
      ...nextValues,
    ]);
  }
  if (candidate.target.key === "skillGroups.highlightedSkills") {
    existingSkillGroups.highlightedSkills = uniqueStrings([
      ...existingSkillGroups.highlightedSkills,
      ...nextValues,
    ]);
  }
  selection.scalarFields.skillGroups = existingSkillGroups;
}
