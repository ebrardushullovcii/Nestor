import type { PatchWorkspace } from "./profile-copilot-dependencies";
import {
  type ProfileCopilotPatchGroup,
  JobSearchPreferencesSchema,
  applyCompensationPreferenceChange,
} from "@nestor/contracts";
import { normalizeSearchPreferences } from "../../shared/search-preferences";
import { applyProfileHistoryOperation } from "./profile-copilot-record-operations";

export function applyProfilePreferenceOperation(
  next: PatchWorkspace,
  operation: ProfileCopilotPatchGroup["operations"][number],
): void {
  switch (operation.operation) {
    case "replace_search_preferences_fields": {
      replaceSearchPreferences(next, operation);
      break;
    }
    case "replace_compensation_preferences_fields":
      next.searchPreferences = normalizeSearchPreferences(
        JobSearchPreferencesSchema.parse({
          ...next.searchPreferences,
          // A change that names a currency sets it. Merging the raw patch
          // kept the stored "awaiting clarification" status, so the first
          // pay change a person asked for could never be saved.
          compensation: applyCompensationPreferenceChange(
            next.searchPreferences.compensation,
            operation.value,
          ),
        }),
      );
      break;
    case "set_resume_approach":
      // The strength half lives with the preferences; the Original half
      // is Settings and is written after this commit.
      if (operation.value !== "original_resume") {
        next.searchPreferences = normalizeSearchPreferences(
          JobSearchPreferencesSchema.parse({
            ...next.searchPreferences,
            tailoringMode: operation.value,
          }),
        );
      }
      break;
    default:
      applyProfileHistoryOperation(next, operation);
  }
}

function replaceSearchPreferences(
  next: PatchWorkspace,
  operation: Extract<
    ProfileCopilotPatchGroup["operations"][number],
    { operation: "replace_search_preferences_fields" }
  >,
) {
  if (operation.value.discovery !== undefined)
    throw new Error(
      "Job sites are managed in Profile › Job sites, separately from Profile goals.",
    );
  const hasLegacyCompensationAmount =
    operation.value.minimumSalaryUsd !== undefined ||
    operation.value.targetSalaryUsd !== undefined;
  // Only a stated USD amount implies USD. Clearing an amount (null)
  // names no currency, so the saved currency and its status stay.
  const statesUsdAmount =
    (operation.value.minimumSalaryUsd ?? null) !== null ||
    (operation.value.targetSalaryUsd ?? null) !== null;
  const hasLegacyCurrency = operation.value.salaryCurrency !== undefined;
  const requestedCurrency = hasLegacyCurrency
    ? (operation.value.salaryCurrency?.trim().toUpperCase() ?? null)
    : statesUsdAmount
      ? "USD"
      : next.searchPreferences.compensation.currency;

  next.searchPreferences = normalizeSearchPreferences(
    JobSearchPreferencesSchema.parse({
      ...next.searchPreferences,
      ...operation.value,
      compensation:
        hasLegacyCompensationAmount || hasLegacyCurrency
          ? {
              ...next.searchPreferences.compensation,
              ...(operation.value.minimumSalaryUsd !== undefined
                ? { minimum: operation.value.minimumSalaryUsd }
                : {}),
              ...(operation.value.targetSalaryUsd !== undefined
                ? { maximum: operation.value.targetSalaryUsd }
                : {}),
              ...(statesUsdAmount ? { interval: "year" } : {}),
              currency: requestedCurrency,
              currencyStatus:
                !hasLegacyCurrency && !statesUsdAmount
                  ? next.searchPreferences.compensation.currencyStatus
                  : requestedCurrency === null
                    ? "needs_clarification"
                    : hasLegacyCurrency
                      ? "explicit"
                      : "inherited",
            }
          : next.searchPreferences.compensation,
    }),
  );
}
