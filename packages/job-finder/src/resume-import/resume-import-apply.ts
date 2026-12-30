import { selfLimitSlice } from "@nestor/core";
import {
  applyCompensationPreferenceChange,
  CandidateProfileSchema,
  CandidateWorkEligibilitySchema,
  isFreshStartCandidateProfile,
  CompensationPreferenceSchema,
  JobSearchPreferencesSchema,
  resolveProofEntryProvenance,
  type CandidateProfile,
  savedCurrencyForResumeImport,
  type JobSearchPreferences,
  type ResumeImportFieldCandidate,
  type ResumeImportRun,
  type WorkMode,
  workModeValues,
} from "@nestor/contracts";

import {
  mergeCertificationRecords,
  mergeEducationRecords,
  mergeExperienceRecords,
  mergeLanguageRecords,
  mergeLinkRecords,
  mergeProjectRecords,
  parseLocationParts,
} from "./profile-merge";
import { partitionStrengthsAndSkills } from "./profile-setup-strengths-partition";
import {
  buildEffectiveExperiencesForProofReconciliation,
  deriveBaseResumeSourceIdentity,
  isObject,
  normalizeImportCurrency,
  proofHasExplicitProvenance,
  sameProofPoint,
  sameProofProvenance,
  toCandidateListValues,
  toStringArray,
} from "./resume-import-common";
import {
  candidateScore,
  isListTarget,
  isRecordTarget,
  shouldPreferCandidateOverExistingValue,
} from "./resume-import-reconciliation";
import { normalizeText, uniqueStrings } from "../shared/shared";
import { deriveResumeNameParts } from "./resume-identity";

type ResolvedResumeImportSelection = {
  scalarFields: Partial<
    Pick<
      CandidateProfile,
      | "firstName"
      | "lastName"
      | "middleName"
      | "fullName"
      | "headline"
      | "summary"
      | "currentCity"
      | "currentRegion"
      | "currentCountry"
      | "currentLocation"
      | "streetAddress"
      | "postalCode"
      | "dateOfBirth"
      | "citizenshipCountries"
      | "timeZone"
      | "yearsExperience"
      | "email"
      | "secondaryEmail"
      | "phone"
      | "backupPhone"
      | "portfolioUrl"
      | "linkedinUrl"
      | "githubUrl"
      | "personalWebsiteUrl"
    >
  > & {
    salaryCurrency?: { value: string | null; explicit: boolean };
    employmentTypes?: { values: string[]; explicit: boolean };
    compensation?: {
      value: JobSearchPreferences["compensation"];
      explicit: boolean;
    };
    targetRoles?: string[];
    locations?: string[];
    workModes?: string[];
    skills?: string[];
    skillGroups?: CandidateProfile["skillGroups"];
    narrative?: Partial<CandidateProfile["narrative"]>;
    /**
     * Work-eligibility facts the resume states outright. `explicit` marks a
     * value the person is confirming from review right now; an imported value
     * only fills an empty answer and never replaces one the person saved.
     */
    workEligibility?: {
      limitedWorkPermissions?: {
        values: NonNullable<
          CandidateProfile["workEligibility"]["limitedWorkPermissions"]
        >;
        explicit: boolean;
      };
      authorizedWorkCountries?: { values: string[]; explicit: boolean };
      requiresVisaSponsorship?: { value: boolean; explicit: boolean };
      noticePeriodDays?: { value: number; explicit: boolean };
      availableStartDate?: { value: string; explicit: boolean };
    };
    applicationIdentity?: {
      preferredEmail?: string | null;
      preferredPhone?: string | null;
      preferredLinkUrls?: string[];
    };
  };
  experiences: CandidateProfile["experiences"];
  education: CandidateProfile["education"];
  certifications: CandidateProfile["certifications"];
  links: CandidateProfile["links"];
  projects: CandidateProfile["projects"];
  spokenLanguages: CandidateProfile["spokenLanguages"];
  confirmedInterviewPreference?: { language: string; value: boolean };
  proofBank: CandidateProfile["proofBank"];
};

function isProofPointValue(value: object): value is {
  title?: unknown;
  claim?: unknown;
  heroMetric?: unknown;
  supportingContext?: unknown;
  experienceId?: unknown;
  employerName?: unknown;
  roleTitle?: unknown;
  roleFamilies?: unknown;
  projectIds?: unknown;
  linkIds?: unknown;
} {
  if (value === null || Array.isArray(value)) {
    return false;
  }

  return "title" in value || "claim" in value || "heroMetric" in value;
}

function buildResolvedSelection(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  candidates: readonly ResumeImportFieldCandidate[],
  confirmedCandidateId: string | null = null,
): ResolvedResumeImportSelection {
  const autoApplied = candidates.filter(
    (candidate) => candidate.resolution === "auto_applied",
  );
  const selection: ResolvedResumeImportSelection = {
    scalarFields: {},
    experiences: [],
    education: [],
    certifications: [],
    links: [],
    projects: [],
    spokenLanguages: [],
    proofBank: [],
  };

  const scalarCandidates = new Map<string, ResumeImportFieldCandidate>();

  for (const candidate of autoApplied) {
    const key = `${candidate.target.section}.${candidate.target.key}`;

    if (isRecordTarget(candidate)) {
      const value = candidate.value;
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        continue;
      }

      switch (candidate.target.section) {
        case "experience":
          selection.experiences.push({
            ...value,
            ...(profile.experiences.some(
              (record) => record.id === candidate.target.recordId,
            )
              ? { id: candidate.target.recordId }
              : {}),
          } as CandidateProfile["experiences"][number]);
          break;
        case "education":
          if (candidate.target.key === "record") {
            selection.education.push(
              value as CandidateProfile["education"][number],
            );
          }
          break;
        case "certification":
          selection.certifications.push(
            value as CandidateProfile["certifications"][number],
          );
          break;
        case "link":
          selection.links.push(value as CandidateProfile["links"][number]);
          break;
        case "project":
          selection.projects.push(
            value as CandidateProfile["projects"][number],
          );
          break;
        case "language":
          selection.spokenLanguages.push(
            value as CandidateProfile["spokenLanguages"][number],
          );
          if (
            candidate.id === confirmedCandidateId &&
            typeof value.language === "string" &&
            typeof value.interviewPreference === "boolean"
          ) {
            selection.confirmedInterviewPreference = {
              language: value.language,
              value: value.interviewPreference,
            };
          }
          break;
        case "proof_point":
          if (!isProofPointValue(value)) {
            break;
          }

          if (
            typeof value.title === "string" &&
            value.title.trim().length > 0 &&
            typeof value.claim === "string" &&
            value.claim.trim().length > 0
          ) {
            selection.proofBank.push({
              title: value.title,
              claim: value.claim,
              heroMetric:
                typeof value.heroMetric === "string" ? value.heroMetric : null,
              supportingContext:
                typeof value.supportingContext === "string"
                  ? value.supportingContext
                  : null,
              experienceId:
                typeof value.experienceId === "string"
                  ? value.experienceId
                  : null,
              employerName:
                typeof value.employerName === "string"
                  ? value.employerName
                  : null,
              roleTitle:
                typeof value.roleTitle === "string" ? value.roleTitle : null,
              roleFamilies: toStringArray(value.roleFamilies),
              projectIds: toStringArray(value.projectIds),
              linkIds: toStringArray(value.linkIds),
            } as CandidateProfile["proofBank"][number]);
          }
          break;
      }
      continue;
    }

    if (isListTarget(candidate)) {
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
        default: {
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
      }
      continue;
    }

    const existing = scalarCandidates.get(key);
    if (
      key === "search_preferences.compensation" ||
      key === "search_preferences.salaryCurrency"
    ) {
      if (candidate.id === confirmedCandidateId) {
        scalarCandidates.set(key, candidate);
        continue;
      }
      if (existing?.id === confirmedCandidateId) continue;
    }

    if (!existing) {
      scalarCandidates.set(key, candidate);
      continue;
    }

    const preferNext = shouldPreferCandidateOverExistingValue(
      profile,
      searchPreferences,
      candidate,
    );
    const preferExisting = shouldPreferCandidateOverExistingValue(
      profile,
      searchPreferences,
      existing,
    );

    if (preferNext && !preferExisting) {
      scalarCandidates.set(key, candidate);
      continue;
    }

    if (
      preferNext === preferExisting &&
      candidateScore(candidate) > candidateScore(existing)
    ) {
      scalarCandidates.set(key, candidate);
    }
  }

  for (const [key, candidate] of scalarCandidates) {
    const value = candidate.value;
    switch (key) {
      // Resume headers are often set in capitals; that is styling, not a
      // spelling, and it followed people onto every form and generated PDF.
      case "identity.firstName":
        if (typeof value === "string") {
          selection.scalarFields.firstName = normalizeShoutedName(value);
        }
        break;
      case "identity.lastName":
        if (typeof value === "string") {
          selection.scalarFields.lastName = normalizeShoutedName(value);
        }
        break;
      case "identity.middleName":
        selection.scalarFields.middleName =
          typeof value === "string" ? normalizeShoutedName(value) : null;
        break;
      case "identity.fullName":
        if (typeof value === "string") {
          selection.scalarFields.fullName = normalizeShoutedName(value);
        }
        break;
      case "identity.headline":
        if (typeof value === "string") {
          selection.scalarFields.headline = value;
        }
        break;
      case "identity.summary":
        if (typeof value === "string") {
          selection.scalarFields.summary = value;
        }
        break;
      case "identity.yearsExperience": {
        // Models regularly answer "8" or "8+" for a numeric field; dropping
        // the string silently left Years empty after an otherwise good read.
        const years =
          typeof value === "number"
            ? value
            : typeof value === "string"
              ? Number.parseFloat(value.replace(/[^0-9.]/g, ""))
              : Number.NaN;
        if (Number.isFinite(years) && years > 0) {
          selection.scalarFields.yearsExperience = years;
        }
        break;
      }
      case "location.currentLocation":
        if (typeof value === "string") {
          selection.scalarFields.currentLocation = value;
        }
        break;
      case "location.currentCity":
      case "location.currentRegion":
      case "location.currentCountry":
        selection.scalarFields[
          candidate.target.key as
            | "currentCity"
            | "currentRegion"
            | "currentCountry"
        ] = typeof value === "string" ? value : null;
        break;
      case "location.timeZone":
      case "identity.timeZone":
        if (typeof value === "string" && value.trim()) {
          selection.scalarFields.timeZone = value.trim();
        }
        break;
      case "location.streetAddress":
      case "location.postalCode":
      case "identity.dateOfBirth":
        if (typeof value === "string" && value.trim())
          selection.scalarFields[
            candidate.target.key as
              | "streetAddress"
              | "postalCode"
              | "dateOfBirth"
          ] = value.trim();
        break;
      case "identity.citizenshipCountries": {
        const countries = uniqueStrings(toStringArray(value));
        if (countries.length > 0)
          selection.scalarFields.citizenshipCountries = countries;
        break;
      }
      case "contact.email":
        if (typeof value === "string" && value.trim()) {
          selection.scalarFields.email = value.trim();
        }
        break;
      case "contact.secondaryEmail":
        if (typeof value === "string" && value.trim()) {
          selection.scalarFields.secondaryEmail = value.trim();
        }
        break;
      case "contact.phone":
        if (typeof value === "string" && value.trim()) {
          selection.scalarFields.phone = value.trim();
        }
        break;
      case "contact.backupPhone":
        if (typeof value === "string" && value.trim()) {
          selection.scalarFields.backupPhone = value.trim();
        }
        break;
      case "contact.portfolioUrl":
        selection.scalarFields.portfolioUrl =
          typeof value === "string" ? value : null;
        break;
      case "contact.linkedinUrl":
        selection.scalarFields.linkedinUrl =
          typeof value === "string" ? value : null;
        break;
      case "contact.githubUrl":
        selection.scalarFields.githubUrl =
          typeof value === "string" ? value : null;
        break;
      case "contact.personalWebsiteUrl":
        selection.scalarFields.personalWebsiteUrl =
          typeof value === "string" ? value : null;
        break;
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
      case "application_identity.preferredEmail":
        selection.scalarFields.applicationIdentity = {
          ...(selection.scalarFields.applicationIdentity ?? {}),
          preferredEmail: typeof value === "string" ? value : null,
        };
        break;
      case "application_identity.preferredPhone":
        selection.scalarFields.applicationIdentity = {
          ...(selection.scalarFields.applicationIdentity ?? {}),
          preferredPhone: typeof value === "string" ? value : null,
        };
        break;
      case "application_identity.preferredLinkUrls":
        selection.scalarFields.applicationIdentity = {
          ...(selection.scalarFields.applicationIdentity ?? {}),
          preferredLinkUrls: toStringArray(value),
        };
        break;
      case "narrative.professionalStory":
        selection.scalarFields.narrative = {
          ...(selection.scalarFields.narrative ?? {}),
          professionalStory: typeof value === "string" ? value : null,
        };
        break;
      case "narrative.nextChapterSummary":
        selection.scalarFields.narrative = {
          ...(selection.scalarFields.narrative ?? {}),
          nextChapterSummary: typeof value === "string" ? value : null,
        };
        break;
      case "narrative.careerTransitionSummary":
        selection.scalarFields.narrative = {
          ...(selection.scalarFields.narrative ?? {}),
          careerTransitionSummary: typeof value === "string" ? value : null,
        };
        break;
      case "work_eligibility.authorizedWorkCountries": {
        const values = uniqueStrings(toStringArray(value));
        if (values.length > 0) {
          selection.scalarFields.workEligibility = {
            ...(selection.scalarFields.workEligibility ?? {}),
            authorizedWorkCountries: {
              values,
              explicit: candidate.id === confirmedCandidateId,
            },
          };
        }
        break;
      }
      case "work_eligibility.limitedWorkPermissions": {
        const parsed =
          CandidateWorkEligibilitySchema.shape.limitedWorkPermissions.safeParse(
            value,
          );
        if (parsed.success && parsed.data?.length) {
          selection.scalarFields.workEligibility = {
            ...selection.scalarFields.workEligibility,
            limitedWorkPermissions: {
              values: parsed.data,
              explicit: candidate.id === confirmedCandidateId,
            },
          };
        }
        break;
      }
      case "work_eligibility.noticePeriodDays": {
        const days =
          typeof value === "number"
            ? value
            : typeof value === "string" && /^\d+$/u.test(value.trim())
              ? Number(value.trim())
              : null;
        if (days !== null && Number.isInteger(days) && days >= 0)
          selection.scalarFields.workEligibility = {
            ...(selection.scalarFields.workEligibility ?? {}),
            noticePeriodDays: {
              value: days,
              explicit: candidate.id === confirmedCandidateId,
            },
          };
        break;
      }
      case "work_eligibility.availableStartDate":
        if (typeof value === "string" && value.trim())
          selection.scalarFields.workEligibility = {
            ...(selection.scalarFields.workEligibility ?? {}),
            availableStartDate: {
              value: value.trim(),
              explicit: candidate.id === confirmedCandidateId,
            },
          };
        break;
      case "work_eligibility.requiresVisaSponsorship":
        if (typeof value === "boolean") {
          selection.scalarFields.workEligibility = {
            ...(selection.scalarFields.workEligibility ?? {}),
            requiresVisaSponsorship: {
              value,
              explicit: candidate.id === confirmedCandidateId,
            },
          };
        }
        break;
    }
  }

  return selection;
}

function mergeImportedWorkEligibility(
  current: CandidateProfile["workEligibility"],
  imported: ResolvedResumeImportSelection["scalarFields"]["workEligibility"],
): CandidateProfile["workEligibility"] {
  if (!imported) {
    return current;
  }
  const countries = imported.authorizedWorkCountries;
  const sponsorship = imported.requiresVisaSponsorship;
  return {
    ...current,
    limitedWorkPermissions:
      imported.limitedWorkPermissions &&
      (imported.limitedWorkPermissions.explicit ||
        !current.limitedWorkPermissions?.length)
        ? imported.limitedWorkPermissions.values
        : current.limitedWorkPermissions,
    authorizedWorkCountries:
      countries &&
      (countries.explicit || current.authorizedWorkCountries.length === 0)
        ? countries.values
        : current.authorizedWorkCountries,
    requiresVisaSponsorship:
      sponsorship &&
      (sponsorship.explicit || current.requiresVisaSponsorship === null)
        ? sponsorship.value
        : current.requiresVisaSponsorship,
    // Stated availability only fills an empty answer, as the others do.
    noticePeriodDays:
      imported.noticePeriodDays &&
      (imported.noticePeriodDays.explicit || current.noticePeriodDays === null)
        ? imported.noticePeriodDays.value
        : current.noticePeriodDays,
    availableStartDate:
      imported.availableStartDate &&
      (imported.availableStartDate.explicit ||
        current.availableStartDate === null)
        ? imported.availableStartDate.value
        : current.availableStartDate,
  };
}

function findMatchingProofBankEntry(
  entries: readonly CandidateProfile["proofBank"][number][],
  incoming: CandidateProfile["proofBank"][number],
  experiences: readonly CandidateProfile["experiences"][number][],
): CandidateProfile["proofBank"][number] | undefined {
  const matches = entries.filter((saved) =>
    sameProofPoint(saved, incoming, experiences),
  );
  if (matches.length === 0) return undefined;
  if (matches.length === 1) return matches[0];

  // Multiple existing records share the same text/metric across different
  // employers or projects: only merge when provenance matches uniquely.
  const exactProvenanceMatches = matches.filter((saved) =>
    sameProofProvenance(saved, incoming, experiences),
  );
  if (exactProvenanceMatches.length === 1) return exactProvenanceMatches[0];

  if (proofHasExplicitProvenance(incoming)) {
    const legacyUnlinked = matches.filter(
      (saved) => !proofHasExplicitProvenance(saved),
    );
    if (legacyUnlinked.length === 1) return legacyUnlinked[0];
  }
  return undefined;
}

function uniqueExactIds(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function mergeProofBankEntries(
  existing: CandidateProfile["proofBank"],
  extracted: CandidateProfile["proofBank"],
  experiences: CandidateProfile["experiences"],
  projects: CandidateProfile["projects"],
  matchExperiences: CandidateProfile["experiences"] = experiences,
): CandidateProfile["proofBank"] {
  if (extracted.length === 0) {
    return existing;
  }

  const merged = [...existing];
  const usedIds = new Set(existing.map((entry) => entry.id));
  extracted.forEach((entry, index) => {
    const match = findMatchingProofBankEntry(merged, entry, matchExperiences);
    const baseId = `proof_${index}_${normalizeText(entry.title).replaceAll(" ", "_")}`;
    let id = match?.id ?? baseId;
    for (let suffix = 1; !match && usedIds.has(id); suffix += 1)
      id = `${baseId}_${suffix}`;
    usedIds.add(id);
    const baseRecord: CandidateProfile["proofBank"][number] = {
      id,
      title: match?.title ?? entry.title,
      claim: match?.claim ?? entry.claim,
      heroMetric: match?.heroMetric ?? entry.heroMetric,
      supportingContext: match?.supportingContext ?? entry.supportingContext,
      experienceId: match?.experienceId ?? entry.experienceId ?? null,
      employerName: match?.employerName ?? entry.employerName ?? null,
      roleTitle: match?.roleTitle ?? entry.roleTitle ?? null,
      roleFamilies: uniqueStrings([
        ...(match?.roleFamilies ?? []),
        ...entry.roleFamilies,
      ]),
      projectIds: uniqueExactIds([
        ...(match?.projectIds ?? []),
        ...entry.projectIds,
      ]),
      linkIds: uniqueExactIds([...(match?.linkIds ?? []), ...entry.linkIds]),
    };
    // Only link an experienceId from explicitly supplied employer/role fields.
    // Never persist inferred provenance as saved fields on unattributed proofs,
    // and never persist an unaccepted/synthetic experience ID or collapse when
    // another stint for the same employer+role is arriving in the same import.
    const hasExplicitEmployerOrRole = Boolean(
      !baseRecord.experienceId &&
      (baseRecord.employerName?.trim() || baseRecord.roleTitle?.trim()),
    );
    const resolved = hasExplicitEmployerOrRole
      ? resolveProofEntryProvenance(baseRecord, {
          experiences: matchExperiences,
          projects,
        })
      : null;
    const resolvedExperienceSaved = Boolean(
      resolved?.experienceId &&
      experiences.some(
        (exp) => !exp.isDraft && exp.id === resolved.experienceId,
      ),
    );
    const record: CandidateProfile["proofBank"][number] =
      resolved &&
      resolved.source === "saved" &&
      resolved.attribution === "experience" &&
      resolved.experienceId &&
      resolvedExperienceSaved
        ? {
            ...baseRecord,
            experienceId: resolved.experienceId,
          }
        : baseRecord;
    if (match) merged.splice(merged.indexOf(match), 1, record);
    else merged.push(record);
  });
  return merged;
}

function mergeResolvedSelectionIntoWorkspace(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  selection: ResolvedResumeImportSelection,
  analysisProviderKind: ResumeImportRun["analysisProviderKind"],
  analysisProviderLabel: ResumeImportRun["analysisProviderLabel"],
  analysisWarnings: readonly string[],
  candidates: readonly ResumeImportFieldCandidate[],
  replaceExperienceAchievementsForCandidateId: string | null = null,
): {
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
} {
  const composedImportedLocation = [
    selection.scalarFields.currentCity,
    selection.scalarFields.currentRegion,
    selection.scalarFields.currentCountry,
  ]
    .filter((part): part is string => Boolean(part && part.trim().length > 0))
    .join(", ");
  const currentLocation =
    selection.scalarFields.currentLocation ??
    (composedImportedLocation || profile.currentLocation);
  const fullName = selection.scalarFields.fullName ?? profile.fullName;
  const name = deriveResumeNameParts(fullName, selection.scalarFields);
  // An unrelated later stage must not parse the old display line again.
  // A blank region can be the correct value, as in "Rotterdam, NL".
  const locationParts = parseLocationParts(
    selection.scalarFields.currentLocation,
  );
  const derivedCurrentRegion =
    selection.scalarFields.currentCountry &&
    locationParts.currentRegion &&
    normalizeText(locationParts.currentRegion) ===
      normalizeText(selection.scalarFields.currentCountry)
      ? null
      : locationParts.currentRegion;
  // Named technologies belong in Skills, not Strengths — the profile tells the
  // user exactly that, so an applied import must not contradict it.
  const partitionedSkills = partitionStrengthsAndSkills({
    skillGroupValues: [
      ...(selection.scalarFields.skillGroups?.coreSkills ?? []),
      ...(selection.scalarFields.skillGroups?.tools ?? []),
      ...(selection.scalarFields.skillGroups?.languagesAndFrameworks ?? []),
      ...(selection.scalarFields.skillGroups?.highlightedSkills ?? []),
      ...profile.skills,
    ],
    // Some readings supply only categories. When the model also gave
    // a flat skills list, keep that selection intact.
    skills:
      selection.scalarFields.skills ??
      Object.values(selection.scalarFields.skillGroups ?? {}).flat(),
    strengths: selection.scalarFields.skillGroups?.highlightedSkills ?? [],
  });
  const namedLinks = [
    ["Website", "website", selection.scalarFields.personalWebsiteUrl],
    ["Portfolio", "portfolio", selection.scalarFields.portfolioUrl],
  ] as const;
  const importedLinks = [...selection.links];
  for (const [label, kind, url] of namedLinks) {
    if (
      url &&
      ![...profile.links, ...importedLinks].some((link) => link.url === url)
    ) {
      importedLinks.push({
        id: `import_${kind}`,
        label,
        kind,
        url,
        isDraft: false,
      });
    }
  }
  const mergedLinks = mergeLinkRecords(profile.links, importedLinks);
  const preferredLinkUrls = uniqueStrings(
    selection.scalarFields.applicationIdentity?.preferredLinkUrls ?? [],
  );
  const nextLinkedinUrl =
    selection.scalarFields.linkedinUrl ?? profile.linkedinUrl;
  const rawPersonalWebsiteUrl =
    selection.scalarFields.personalWebsiteUrl ?? profile.personalWebsiteUrl;
  const nextPersonalWebsiteUrl =
    selection.scalarFields.personalWebsiteUrl &&
    nextLinkedinUrl &&
    rawPersonalWebsiteUrl &&
    nextLinkedinUrl === rawPersonalWebsiteUrl
      ? profile.personalWebsiteUrl
      : rawPersonalWebsiteUrl;
  const preferredLinkIds =
    preferredLinkUrls.length > 0
      ? mergedLinks
          .filter((entry) => entry.url && preferredLinkUrls.includes(entry.url))
          .map((entry) => entry.id)
      : profile.applicationIdentity.preferredLinkIds.length > 0
        ? profile.applicationIdentity.preferredLinkIds
        : selfLimitSlice(
            mergedLinks.filter((entry) => entry.kind && entry.kind !== "other"),
            0,
            3,
            "packages/job-finder/src/resume-import/resume-import-apply.ts:687",
          ).map((entry) => entry.id);

  const nextEmail = selection.scalarFields.email ?? profile.email;
  const nextPhone = selection.scalarFields.phone ?? profile.phone;
  const resolvePreferredContact = (input: {
    existingPreferred: string | null;
    existingPrimary: string | null;
    importedPreferred: string | null | undefined;
    importedPrimary: string | null | undefined;
    kind: "email" | "phone";
  }): string | null => {
    if (input.importedPreferred != null) {
      return input.importedPreferred;
    }

    if (input.importedPrimary != null) {
      const normalizeContact = (value: string | null): string =>
        input.kind === "phone"
          ? (value ?? "").replace(/\D/gu, "")
          : normalizeText(value ?? "");
      const normalizedPreferred = normalizeContact(input.existingPreferred);
      const normalizedPrimary = normalizeContact(input.existingPrimary);

      if (!normalizedPreferred || normalizedPreferred === normalizedPrimary) {
        return input.importedPrimary;
      }
    }

    return input.existingPreferred ?? input.existingPrimary;
  };

  // The shared merge retains saved dates for omitted fields. A role
  // explicitly marked current has an open end, not a missing date.
  const openRoles = new Set(
    selection.experiences
      .filter((entry) => entry.isCurrent)
      .map((entry) => entry.id),
  );
  const mergedExperiences = mergeExperienceRecords(
    profile.experiences.map((entry) =>
      openRoles.has(entry.id) ? { ...entry, endDate: null } : entry,
    ),
    selection.experiences,
    {
      replaceAchievementsForRecordIds: candidates
        .filter(
          (candidate) =>
            candidate.id === replaceExperienceAchievementsForCandidateId &&
            candidate.resolution === "auto_applied" &&
            candidate.sourceKind === "model_experience" &&
            candidate.target.section === "experience" &&
            candidate.target.key === "record",
        )
        .flatMap((candidate) =>
          candidate.target.recordId ? [candidate.target.recordId] : [],
        ),
    },
  );
  const mergedProjects = mergeProjectRecords(
    profile.projects,
    selection.projects,
  );
  const proofMatchExperiences = buildEffectiveExperiencesForProofReconciliation(
    mergedExperiences,
    candidates.filter(
      (candidate) =>
        candidate.resolution === "needs_review" ||
        candidate.resolution === "auto_applied",
    ),
  );

  const sourceIdentity = deriveBaseResumeSourceIdentity(candidates);
  return {
    profile: CandidateProfileSchema.parse({
      ...profile,
      firstName: selection.scalarFields.fullName
        ? name.firstName
        : (selection.scalarFields.firstName ?? profile.firstName),
      lastName: selection.scalarFields.fullName
        ? name.lastName
        : (selection.scalarFields.lastName ?? profile.lastName),
      middleName:
        selection.scalarFields.middleName !== undefined
          ? selection.scalarFields.middleName
          : selection.scalarFields.fullName
            ? name.middleName
            : profile.middleName,
      fullName,
      headline: selection.scalarFields.headline ?? profile.headline,
      summary: selection.scalarFields.summary ?? profile.summary,
      currentLocation,
      currentCity:
        selection.scalarFields.currentCity !== undefined
          ? selection.scalarFields.currentCity
          : (locationParts.currentCity ?? profile.currentCity),
      currentRegion:
        selection.scalarFields.currentRegion !== undefined
          ? selection.scalarFields.currentRegion
          : (derivedCurrentRegion ?? profile.currentRegion),
      currentCountry:
        selection.scalarFields.currentCountry !== undefined
          ? selection.scalarFields.currentCountry
          : (locationParts.currentCountry ?? profile.currentCountry),
      timeZone:
        selection.scalarFields.timeZone !== undefined
          ? selection.scalarFields.timeZone
          : profile.timeZone,
      // A differing saved value reaches here only once the person chose it.
      streetAddress:
        selection.scalarFields.streetAddress ?? profile.streetAddress,
      postalCode: selection.scalarFields.postalCode ?? profile.postalCode,
      dateOfBirth: selection.scalarFields.dateOfBirth ?? profile.dateOfBirth,
      citizenshipCountries:
        selection.scalarFields.citizenshipCountries ??
        profile.citizenshipCountries,
      yearsExperience:
        selection.scalarFields.yearsExperience ??
        (isFreshStartCandidateProfile(profile) && profile.yearsExperience === 0
          ? null
          : profile.yearsExperience),
      email: nextEmail,
      secondaryEmail:
        selection.scalarFields.secondaryEmail ?? profile.secondaryEmail,
      phone: nextPhone,
      backupPhone: selection.scalarFields.backupPhone ?? profile.backupPhone,
      portfolioUrl: selection.scalarFields.portfolioUrl ?? profile.portfolioUrl,
      linkedinUrl: nextLinkedinUrl,
      githubUrl: selection.scalarFields.githubUrl ?? profile.githubUrl,
      personalWebsiteUrl: nextPersonalWebsiteUrl,
      professionalSummary: {
        ...profile.professionalSummary,
        fullSummary:
          selection.scalarFields.summary ??
          profile.professionalSummary.fullSummary,
        // Partition new extraction only. Saved chips belong to the person,
        // even when a later read also lists one as a technology or skill.
        strengths: uniqueStrings([
          ...profile.professionalSummary.strengths,
          ...partitionedSkills.strengths,
        ]),
      },
      narrative: {
        ...profile.narrative,
        ...(selection.scalarFields.narrative ?? {}),
      },
      proofBank: mergeProofBankEntries(
        profile.proofBank,
        selection.proofBank,
        mergedExperiences,
        mergedProjects,
        proofMatchExperiences,
      ),
      // A resume that says "EU citizen, no sponsorship needed" answers the two
      // questions every application form asks; saved answers are never
      // replaced by an import.
      workEligibility: mergeImportedWorkEligibility(
        profile.workEligibility,
        selection.scalarFields.workEligibility,
      ),
      applicationIdentity: {
        ...profile.applicationIdentity,
        preferredEmail: resolvePreferredContact({
          existingPreferred: profile.applicationIdentity.preferredEmail,
          existingPrimary: profile.email,
          importedPreferred:
            selection.scalarFields.applicationIdentity?.preferredEmail,
          importedPrimary: selection.scalarFields.email,
          kind: "email",
        }),
        preferredPhone: resolvePreferredContact({
          existingPreferred: profile.applicationIdentity.preferredPhone,
          existingPrimary: profile.phone,
          importedPreferred:
            selection.scalarFields.applicationIdentity?.preferredPhone,
          importedPrimary: selection.scalarFields.phone,
          kind: "phone",
        }),
        preferredLinkIds,
      },
      skillGroups: {
        coreSkills: uniqueStrings([
          ...profile.skillGroups.coreSkills,
          ...(selection.scalarFields.skillGroups?.coreSkills ?? []),
        ]),
        tools: uniqueStrings([
          ...profile.skillGroups.tools,
          ...(selection.scalarFields.skillGroups?.tools ?? []),
        ]),
        languagesAndFrameworks: uniqueStrings([
          ...profile.skillGroups.languagesAndFrameworks,
          ...(selection.scalarFields.skillGroups?.languagesAndFrameworks ?? []),
        ]),
        softSkills: uniqueStrings([
          ...profile.skillGroups.softSkills,
          ...(selection.scalarFields.skillGroups?.softSkills ?? []),
        ]),
        highlightedSkills: uniqueStrings([
          ...profile.skillGroups.highlightedSkills,
          ...(selection.scalarFields.skillGroups?.highlightedSkills ?? []),
        ]),
      },
      targetRoles: selection.scalarFields.targetRoles?.length
        ? uniqueStrings(selection.scalarFields.targetRoles)
        : profile.targetRoles,
      locations: selection.scalarFields.locations?.length
        ? uniqueStrings(selection.scalarFields.locations)
        : profile.locations,
      skills: uniqueStrings([...profile.skills, ...partitionedSkills.skills]),
      experiences: mergedExperiences,
      education: mergeEducationRecords(profile.education, selection.education),
      certifications: mergeCertificationRecords(
        profile.certifications,
        selection.certifications,
      ),
      links: mergedLinks,
      projects: mergedProjects,
      spokenLanguages: mergeLanguageRecords(
        profile.spokenLanguages,
        selection.spokenLanguages,
        selection.confirmedInterviewPreference,
      ),
      baseResume: {
        ...profile.baseResume,
        ...(sourceIdentity ? { sourceIdentity } : {}),
        extractionStatus: "ready",
        lastAnalyzedAt: new Date().toISOString(),
        analysisProviderKind,
        analysisProviderLabel,
        analysisWarnings: [...analysisWarnings],
      },
    }),
    searchPreferences: (() => {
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
      // Explicit currency confirmation updates the saved compensation too so
      // compensation.currency, currencyStatus and salaryCurrency stay in sync
      // (including when an older desired salary awaits clarification).
      // Otherwise, a resume's stated currency only completes pay read from the
      // same resume or fills an empty compensation; saved pay stays untouched.
      const resolvedCompensation =
        importedCurrency && currencyExplicit
          ? applyCompensationPreferenceChange(selectedCompensation, {
              currency: importedCurrency,
              currencyStatus: "explicit",
            })
          : importedCurrency &&
              selectedCompensation ===
                selection.scalarFields.compensation?.value &&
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
      const resolvedSalaryCurrency =
        resolvedCompensation.currency !== null
          ? resolvedCompensation.currency
          : resolvedCompensation.currencyStatus === "needs_clarification" &&
              (resolvedCompensation.minimum !== null ||
                resolvedCompensation.maximum !== null)
            ? null
            : searchPreferences.salaryCurrency;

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
    })(),
  };
}

/**
 * "DANA KIM" → "Dana Kim". Only words that are entirely upper case change;
 * "McKay", "de la Cruz" and initials like "J." stay as written.
 */
export function normalizeShoutedName(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .map((word) =>
      word.length > 1 && word === word.toUpperCase() && /\p{L}/u.test(word)
        ? word
            .toLowerCase()
            .replace(
              /(^|[-'’])(\p{L})/gu,
              (_match: string, separator: string, letter: string) =>
                `${separator}${letter.toUpperCase()}`,
            )
        : word,
    )
    .join(" ");
}

export function applyResolvedResumeImportCandidatesToWorkspace(input: {
  profile: CandidateProfile;
  /** Roles as saved when the deferred reading started, before any renames. */
  proofSource?: Pick<CandidateProfile, "experiences" | "projects">;
  searchPreferences: JobSearchPreferences;
  candidates: readonly ResumeImportFieldCandidate[];
  analysisProviderKind: ResumeImportRun["analysisProviderKind"];
  analysisProviderLabel: ResumeImportRun["analysisProviderLabel"];
  analysisWarnings: readonly string[];
  /**
   * The review item the person is confirming right now. Only its value may
   * replace saved eligibility or search preferences. Other candidates only
   * fill empty answers, so confirming a later item never
   * undoes an edit the person made after an earlier one.
   */
  confirmedCandidateId?: string | null;
  /** A confirmed refresh replaces the matched role's imported accomplishment list. */
  replaceExperienceAchievements?: boolean;
}) {
  const resolvedSelection = buildResolvedSelection(
    input.profile,
    input.searchPreferences,
    input.candidates,
    input.confirmedCandidateId ?? null,
  );

  // A role can be renamed while the independent proof reading is in flight.
  // Resolve an explicit attribution against the original saved roles first,
  // then carry that identity through the edit just like an already linked
  // proof. Never promote an inference or attach a deleted role to a namesake.
  if (input.proofSource) {
    for (const proof of resolvedSelection.proofBank) {
      if (proof.experienceId || !proof.employerName) continue;
      const source = resolveProofEntryProvenance(proof, input.proofSource);
      if (source.source !== "saved" || !source.experienceId) continue;
      const current = input.profile.experiences.find(
        (role) => !role.isDraft && role.id === source.experienceId,
      );
      if (!current) continue;
      proof.experienceId = current.id;
      proof.employerName = current.companyName;
      proof.roleTitle = current.title;
    }
  }

  return mergeResolvedSelectionIntoWorkspace(
    input.profile,
    input.searchPreferences,
    resolvedSelection,
    input.analysisProviderKind,
    input.analysisProviderLabel,
    input.analysisWarnings,
    input.candidates,
    input.replaceExperienceAchievements ? input.confirmedCandidateId : null,
  );
}
