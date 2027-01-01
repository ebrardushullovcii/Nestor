import { JobSearchPreferencesSchema } from "@nestor/contracts";
import type { JobSearchPreferences } from "@nestor/contracts";
import {
  joinListInput,
  parseListInput,
  parseRequiredNonNegativeInteger,
} from "../../shared/job-finder-utils";
import type { SearchPreferencesEditorValues } from "../editing/fields/profile-editor-types";

export function createSearchPreferencesEditorValues(
  searchPreferences: JobSearchPreferences,
): SearchPreferencesEditorValues {
  return {
    companyBlacklist: joinListInput(searchPreferences.companyBlacklist),
    companyWhitelist: joinListInput(searchPreferences.companyWhitelist),
    employmentTypes: joinListInput(searchPreferences.employmentTypes),
    shiftPreference: searchPreferences.shiftPreference ?? "any",
    minimumWeeklyHours:
      searchPreferences.weeklyHours?.minimum?.toString() ?? "",
    maximumWeeklyHours:
      searchPreferences.weeklyHours?.maximum?.toString() ?? "",
    excludedLocations: joinListInput(searchPreferences.excludedLocations),
    jobFamilies: joinListInput(searchPreferences.jobFamilies),
    locations: joinListInput(searchPreferences.locations),
    minimumSalaryUsd: searchPreferences.compensation.minimum?.toString() ?? "",
    compensationBasis: searchPreferences.compensation.basis ?? "base",
    compensationTaxBasis: searchPreferences.compensation.taxBasis ?? "",
    compensationInterval: searchPreferences.compensation.interval,
    salaryCurrency: searchPreferences.compensation.currency ?? "",
    seniorityLevels: joinListInput(searchPreferences.seniorityLevels),
    tailoringMode: searchPreferences.tailoringMode,
    targetCompanyStages: joinListInput(searchPreferences.targetCompanyStages),
    targetIndustries: joinListInput(searchPreferences.targetIndustries),
    targetRoles: joinListInput(searchPreferences.targetRoles),
    targetSalaryUsd: searchPreferences.compensation.maximum?.toString() ?? "",
    workModes: searchPreferences.workModes,
  };
}

/** Sets the saved pay's tax basis, or leaves it unset when none is chosen. */
function withCompensationTaxBasis<
  Compensation extends Partial<JobSearchPreferences["compensation"]>,
>(
  compensation: Compensation,
  taxBasis: SearchPreferencesEditorValues["compensationTaxBasis"],
): Omit<Compensation, "taxBasis"> & {
  taxBasis?: JobSearchPreferences["compensation"]["taxBasis"];
} {
  const { taxBasis: _previous, ...rest } = compensation;
  void _previous;
  return taxBasis ? { ...rest, taxBasis } : rest;
}

export function buildSearchPreferencesPayload(
  searchPreferences: JobSearchPreferences,
  values: SearchPreferencesEditorValues,
): { payload?: JobSearchPreferences; validationMessage?: string } {
  const parsedMinimumSalaryUsd = parseRequiredNonNegativeInteger(
    values.minimumSalaryUsd,
  );
  if (values.minimumSalaryUsd.trim() && parsedMinimumSalaryUsd === null) {
    return {
      validationMessage:
        "Minimum salary must be a whole number greater than or equal to 0.",
    };
  }

  const parsedTargetSalaryUsd = parseRequiredNonNegativeInteger(
    values.targetSalaryUsd,
  );
  if (values.targetSalaryUsd.trim() && parsedTargetSalaryUsd === null) {
    return {
      validationMessage:
        "Target salary must be a whole number greater than or equal to 0.",
    };
  }

  if (
    parsedMinimumSalaryUsd !== null &&
    parsedTargetSalaryUsd !== null &&
    parsedTargetSalaryUsd < parsedMinimumSalaryUsd
  ) {
    return {
      validationMessage:
        "Maximum compensation must be greater than or equal to minimum compensation.",
    };
  }

  const enteredCurrency = values.salaryCurrency.trim().toUpperCase();
  if (enteredCurrency && !/^[A-Z]{3}$/.test(enteredCurrency)) {
    return {
      validationMessage:
        "Compensation currency must be a three-letter code such as USD or EUR.",
    };
  }
  const pay = buildSearchPreferencesPay(searchPreferences, values, {
    enteredCurrency,
    parsedMinimumSalaryUsd,
    parsedTargetSalaryUsd,
  });

  const payload: JobSearchPreferences = {
    ...searchPreferences,
    targetRoles: parseListInput(values.targetRoles),
    jobFamilies: parseListInput(values.jobFamilies),
    locations: parseListInput(values.locations),
    excludedLocations: parseListInput(values.excludedLocations),
    workModes: values.workModes,
    seniorityLevels: parseListInput(values.seniorityLevels),
    targetIndustries: parseListInput(values.targetIndustries),
    targetCompanyStages: parseListInput(values.targetCompanyStages),
    employmentTypes: parseListInput(values.employmentTypes),
    ...buildSearchPreferencesHours(searchPreferences, values),
    ...pay,
    // The resume approach and the strict collection filter are saved from
    // Settings (AI behavior), not from this form. A profile save carries the
    // saved values through unchanged so it can never write back a stale copy
    // over a choice made in Settings while this form was open.
    tailoringMode: searchPreferences.tailoringMode,
    companyBlacklist: parseListInput(values.companyBlacklist),
    companyWhitelist: parseListInput(values.companyWhitelist),
  };

  const parsedPayload = JobSearchPreferencesSchema.safeParse(payload);
  if (!parsedPayload.success) {
    return {
      validationMessage:
        parsedPayload.error.issues[0]?.message ??
        "Search preferences are invalid.",
    };
  }

  return { payload: parsedPayload.data };
}

function buildSearchPreferencesPay(
  searchPreferences: JobSearchPreferences,
  values: SearchPreferencesEditorValues,
  input: {
    enteredCurrency: string;
    parsedMinimumSalaryUsd: number | null;
    parsedTargetSalaryUsd: number | null;
  },
) {
  const { enteredCurrency, parsedMinimumSalaryUsd, parsedTargetSalaryUsd } =
    input;
  // With nothing entered in the compensation section, the user has not
  // expressed any compensation intent, so carry the canonical baseline
  // forward instead of erasing its inherited display currency (for example
  // the first-run USD default that pairs with an unset compensation currency).
  const preserveBaselineCompensation =
    !enteredCurrency &&
    searchPreferences.compensation.currency === null &&
    parsedMinimumSalaryUsd === null &&
    parsedTargetSalaryUsd === null &&
    searchPreferences.compensation.minimum === null &&
    searchPreferences.compensation.maximum === null;
  const compensationCurrency = preserveBaselineCompensation
    ? searchPreferences.salaryCurrency
    : enteredCurrency || null;
  const currencyStatus = preserveBaselineCompensation
    ? searchPreferences.compensation.currencyStatus
    : compensationCurrency === searchPreferences.compensation.currency
      ? searchPreferences.compensation.currencyStatus
      : compensationCurrency
        ? ("explicit" as const)
        : ("needs_clarification" as const);

  const includeCompensationBasis =
    values.compensationBasis !== "base" || searchPreferences.compensation.basis;
  return {
    minimumSalaryUsd: parsedMinimumSalaryUsd,
    targetSalaryUsd: parsedTargetSalaryUsd,
    salaryCurrency: compensationCurrency,
    compensation: preserveBaselineCompensation
      ? values.compensationInterval ===
          searchPreferences.compensation.interval &&
        values.compensationBasis ===
          (searchPreferences.compensation.basis ?? "base") &&
        values.compensationTaxBasis ===
          (searchPreferences.compensation.taxBasis ?? "")
        ? searchPreferences.compensation
        : withCompensationTaxBasis(
            {
              ...searchPreferences.compensation,
              ...(includeCompensationBasis
                ? { basis: values.compensationBasis }
                : {}),
              interval: values.compensationInterval,
            },
            values.compensationTaxBasis,
          )
      : withCompensationTaxBasis(
          {
            ...(includeCompensationBasis
              ? { basis: values.compensationBasis }
              : {}),
            minimum: parsedMinimumSalaryUsd,
            maximum: parsedTargetSalaryUsd,
            interval: values.compensationInterval,
            currency: compensationCurrency,
            currencyStatus,
          },
          values.compensationTaxBasis,
        ),
  };
}

function buildSearchPreferencesHours(
  searchPreferences: JobSearchPreferences,
  values: SearchPreferencesEditorValues,
) {
  return {
    ...(values.shiftPreference !== "any" || searchPreferences.shiftPreference
      ? { shiftPreference: values.shiftPreference }
      : {}),
    ...(values.minimumWeeklyHours.trim() ||
    values.maximumWeeklyHours.trim() ||
    searchPreferences.weeklyHours
      ? {
          weeklyHours: {
            minimum: values.minimumWeeklyHours.trim()
              ? Number(values.minimumWeeklyHours)
              : null,
            maximum: values.maximumWeeklyHours.trim()
              ? Number(values.maximumWeeklyHours)
              : null,
          },
        }
      : {}),
  };
}
