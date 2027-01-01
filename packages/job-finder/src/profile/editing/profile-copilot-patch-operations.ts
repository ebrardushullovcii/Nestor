import type { PatchWorkspace } from "./profile-copilot-dependencies";
import {
  type ProfileCopilotPatchGroup,
  CandidateProfileSchema,
  JobSearchPreferencesSchema,
  followPrimaryContacts,
  ProfileSetupStateSchema,
} from "@nestor/contracts";
import {
  mirrorProfileListEdits,
  MIRRORED_PROFILE_LIST_FIELDS,
} from "./profile-copilot-mirrored-lists";
import { normalizeSearchPreferences } from "../../shared/search-preferences";
import { applyProfilePreferenceOperation } from "./profile-copilot-preference-operations";

export function applyPatchGroupOperationsToWorkspace(
  workspace: PatchWorkspace,
  patchGroup: ProfileCopilotPatchGroup,
  now: string,
): PatchWorkspace {
  const next: PatchWorkspace = {
    profile: workspace.profile,
    searchPreferences: workspace.searchPreferences,
    profileSetupState: workspace.profileSetupState,
  };

  for (const operation of patchGroup.operations) {
    applyProfileFieldOperation(next, operation, now);
  }
  // A card that changed one copy of target roles or locations carries the
  // same additions and removals to the other copy.
  const mirrored = mirrorProfileListEdits({
    before: {
      profile: workspace.profile,
      searchPreferences: workspace.searchPreferences,
    },
    after: { profile: next.profile, searchPreferences: next.searchPreferences },
  });

  return {
    profile:
      mirrored.profile === next.profile
        ? next.profile
        : CandidateProfileSchema.parse(mirrored.profile),
    searchPreferences:
      mirrored.searchPreferences === next.searchPreferences
        ? next.searchPreferences
        : normalizeSearchPreferences(
            JobSearchPreferencesSchema.parse(mirrored.searchPreferences),
          ),
    profileSetupState: next.profileSetupState,
  };
}

function applyProfileFieldOperation(
  next: PatchWorkspace,
  operation: ProfileCopilotPatchGroup["operations"][number],
  now: string,
): void {
  switch (operation.operation) {
    case "replace_answer_bank_fields":
    case "upsert_reusable_answer":
    case "remove_reusable_answer":
      throw new Error(
        "Profile's old answer bank is retired. Manage reusable application answers in Needs you.",
      );
    case "replace_identity_fields": {
      const previousProfile = next.profile;
      next.profile = followPrimaryContacts(
        previousProfile,
        CandidateProfileSchema.parse({
          ...previousProfile,
          ...operation.value,
          ...(Object.hasOwn(operation.value, "summary")
            ? {
                professionalSummary: {
                  ...previousProfile.professionalSummary,
                  fullSummary: operation.value.summary,
                },
              }
            : {}),
        }),
      );
      break;
    }
    case "replace_work_eligibility_fields":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        workEligibility: {
          ...next.profile.workEligibility,
          ...operation.value,
        },
      });
      break;
    case "replace_profile_list_fields":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        ...operation.value,
      });
      break;
    case "replace_professional_summary_fields":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        ...(Object.hasOwn(operation.value, "fullSummary")
          ? { summary: operation.value.fullSummary }
          : {}),
        professionalSummary: {
          ...next.profile.professionalSummary,
          ...operation.value,
        },
      });
      break;
    case "replace_narrative_fields":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        narrative: {
          ...next.profile.narrative,
          ...operation.value,
        },
      });
      break;
    case "replace_application_identity_fields":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        applicationIdentity: {
          ...next.profile.applicationIdentity,
          ...operation.value,
        },
      });
      break;
    case "replace_skill_group_fields":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        skillGroups: {
          ...next.profile.skillGroups,
          ...operation.value,
        },
      });
      break;
    case "remove_profile_list_entries": {
      // A removal names its entries, so nothing the person did not name
      // can disappear, and the whole change is one reversible revision
      // like any assistant edit.
      const removedValues = new Set(
        operation.values.map((value) => value.trim().toLowerCase()),
      );
      const keep = (value: string) =>
        !removedValues.has(value.trim().toLowerCase());
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        ...(operation.field === "locations"
          ? { locations: next.profile.locations.filter(keep) }
          : operation.field === "skills"
            ? { skills: next.profile.skills.filter(keep) }
            : { targetRoles: next.profile.targetRoles.filter(keep) }),
      });
      // Target roles and locations are one list to the person: a named
      // entry leaves the copy Preferences shows too, even when the
      // profile copy had already lost it.
      const mirroredField = MIRRORED_PROFILE_LIST_FIELDS.find(
        (field) => field === operation.field,
      );
      if (mirroredField) {
        next.searchPreferences = normalizeSearchPreferences(
          JobSearchPreferencesSchema.parse({
            ...next.searchPreferences,
            [mirroredField]: next.searchPreferences[mirroredField].filter(keep),
          }),
        );
      }
      break;
    }
    case "resolve_review_items":
      next.profileSetupState = ProfileSetupStateSchema.parse({
        ...next.profileSetupState,
        reviewItems: next.profileSetupState.reviewItems.map((item) =>
          operation.reviewItemIds.includes(item.id)
            ? {
                ...item,
                status: operation.resolutionStatus,
                resolvedAt: now,
              }
            : item,
        ),
      });
      break;
    default:
      applyProfilePreferenceOperation(next, operation);
  }
}
