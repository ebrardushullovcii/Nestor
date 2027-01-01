import {
  type ResumeImportFieldCandidate,
  CompensationPreferenceSchema,
  type JobSearchPreferences,
  savedCurrencyForResumeImport,
  applyCompensationPreferenceChange,
  JobSearchPreferencesSchema,
} from "@nestor/contracts";
import type { ResolvedResumeImportSelection } from "./resume-import-apply-input";
import {
  isObject,
  normalizeImportCurrency,
} from "../workflow/resume-import-common";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";

type ScalarSelectionContext = {
  scalarCandidates: Map<string, ResumeImportFieldCandidate>;
  candidate: ResumeImportFieldCandidate;
  confirmedCandidateId: string | null;
};

export function selectCompensation(
  key: string,
  value: ResumeImportFieldCandidate["value"],
  selection: ResolvedResumeImportSelection,
  context: ScalarSelectionContext,
) {
  const { scalarCandidates, candidate, confirmedCandidateId } = context;
  switch (key) {
    case "search_preferences.compensation": {
      // A model can supply the currency inside the pay record or as
      // salaryCurrency beside it. Only complete omitted fields, preserving
      // an explicit unknown currency and any stated clarification.
      if (!isObject(value)) break;
      const currency = normalizeImportCurrency(
        value.currency === undefined && value.currencyStatus === undefined
          ? scalarCandidates.get("search_preferences.salaryCurrency")?.value
          : value.currency,
      );
      const rawCurrencyStatus =
        typeof value.currencyStatus === "string"
          ? value.currencyStatus
          : undefined;
      const currencyStatus =
        currency === null
          ? value.minimum != null || value.maximum != null
            ? "needs_clarification"
            : rawCurrencyStatus === "needs_clarification"
              ? "needs_clarification"
              : "unset"
          : rawCurrencyStatus === "inherited"
            ? "inherited"
            : "explicit";
      const sanitized: Record<string, unknown> = {
        ...value,
        currency,
        currencyStatus,
      };
      if (sanitized.basis == null) delete sanitized.basis;
      if (sanitized.taxBasis == null) delete sanitized.taxBasis;
      if (sanitized.interval == null) delete sanitized.interval;
      const parsed = CompensationPreferenceSchema.safeParse(sanitized);
      if (parsed.success)
        selection.scalarFields.compensation = {
          value: parsed.data,
          explicit: candidate.id === confirmedCandidateId,
        };
      break;
    }
    case "search_preferences.salaryCurrency":
      selection.scalarFields.salaryCurrency = {
        value: normalizeImportCurrency(value),
        explicit: candidate.id === confirmedCandidateId,
      };
      break;
  }
}

export function mergeSearchPreferences(
  searchPreferences: JobSearchPreferences,
  selection: ResolvedResumeImportSelection,
) {
  const { resolvedCompensation, resolvedSalaryCurrency } = mergeCompensation(
    searchPreferences,
    selection,
  );
  return JobSearchPreferencesSchema.parse({
    ...searchPreferences,
    targetRoles: selection.scalarFields.targetRoles?.length
      ? uniqueStrings(selection.scalarFields.targetRoles)
      : searchPreferences.targetRoles,
    locations: selection.scalarFields.locations?.length
      ? uniqueStrings(selection.scalarFields.locations)
      : searchPreferences.locations,
    // A header that literally says "Remote" answers the work-mode question
    // the person would otherwise be asked; saved choices are never replaced.
    workModes:
      searchPreferences.workModes.length === 0 &&
      selection.scalarFields.workModes?.length
        ? uniqueStrings(selection.scalarFields.workModes)
        : searchPreferences.workModes,
    employmentTypes:
      selection.scalarFields.employmentTypes?.explicit ||
      searchPreferences.employmentTypes.length === 0
        ? (selection.scalarFields.employmentTypes?.values ??
          searchPreferences.employmentTypes)
        : searchPreferences.employmentTypes,
    compensation: resolvedCompensation,
    salaryCurrency: resolvedSalaryCurrency,
  });
}

function mergeCompensation(
  searchPreferences: JobSearchPreferences,
  selection: ResolvedResumeImportSelection,
) {
  const hasSavedCompensation =
    searchPreferences.compensation.minimum !== null ||
    searchPreferences.compensation.maximum !== null ||
    searchPreferences.compensation.currency !== null;
  const selectedCompensation =
    selection.scalarFields.compensation?.explicit || !hasSavedCompensation
      ? (selection.scalarFields.compensation?.value ??
        searchPreferences.compensation)
      : searchPreferences.compensation;
  const importedCurrency =
    selection.scalarFields.salaryCurrency?.value &&
    /^[A-Z]{3}$/.test(selection.scalarFields.salaryCurrency.value)
      ? selection.scalarFields.salaryCurrency.value
      : null;
  const currencyExplicit = Boolean(
    selection.scalarFields.salaryCurrency?.explicit,
  );
  const hasExplicitSavedCurrency =
    savedCurrencyForResumeImport(searchPreferences) !== null;
  const resolvedCompensation = resolveCompensation(
    selection,
    selectedCompensation,
    importedCurrency,
    { currencyExplicit, hasSavedCompensation, hasExplicitSavedCurrency },
  );
  const resolvedSalaryCurrency =
    resolvedCompensation.currency !== null
      ? resolvedCompensation.currency
      : resolvedCompensation.currencyStatus === "needs_clarification" &&
          (resolvedCompensation.minimum !== null ||
            resolvedCompensation.maximum !== null)
        ? null
        : searchPreferences.salaryCurrency;

  return { resolvedCompensation, resolvedSalaryCurrency };
}

function resolveCompensation(
  selection: ResolvedResumeImportSelection,
  selectedCompensation: JobSearchPreferences["compensation"],
  importedCurrency: string | null,
  {
    currencyExplicit,
    hasSavedCompensation,
    hasExplicitSavedCurrency,
  }: {
    currencyExplicit: boolean;
    hasSavedCompensation: boolean;
    hasExplicitSavedCurrency: boolean;
  },
) {
  // Explicit currency confirmation updates the saved compensation too so
  // compensation.currency, currencyStatus and salaryCurrency stay in sync
  // (including when an older desired salary awaits clarification).
  // Otherwise, a resume's stated currency only completes pay read from the
  // same resume or fills an empty compensation; saved pay stays untouched.
  return importedCurrency && currencyExplicit
    ? applyCompensationPreferenceChange(selectedCompensation, {
        currency: importedCurrency,
        currencyStatus: "explicit",
      })
    : importedCurrency &&
        selectedCompensation === selection.scalarFields.compensation?.value &&
        selectedCompensation.currency === null &&
        selection.scalarFields.compensation?.value.currencyStatus !==
          "needs_clarification"
      ? applyCompensationPreferenceChange(selectedCompensation, {
          currency: importedCurrency,
          currencyStatus: "explicit",
        })
      : importedCurrency &&
          !hasSavedCompensation &&
          !hasExplicitSavedCurrency &&
          !selection.scalarFields.compensation
        ? applyCompensationPreferenceChange(selectedCompensation, {
            currency: importedCurrency,
            currencyStatus: "explicit",
          })
        : selectedCompensation;
}
