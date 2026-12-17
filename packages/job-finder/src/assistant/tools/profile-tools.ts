import { buildProfileSetupReviewItems } from "../../internal/profile-setup-review-items";
import { isFinishedResumeImportRunStatus } from "../../internal/profile-workspace-state";
import { guardResumeEditor } from "../resume-command-receipts";
import type { AssistantPersonalState } from "../store-reads";
import { findBulletsOnTwoCards } from "@nestor/ai-providers";
import {
  NonEmptyStringSchema,
  ProfileCopilotPatchOperationSchema,
  ProfileSetupReviewActionSchema,
  evaluateProfileSetupReadiness,
  formatProofBankForModel,
  getProfileSetupReadinessBlockers,
  isProfileSetupFinishBlockingReviewItem,
  isResumeImportRunInProgress,
  type AssistantChangeEntry,
  type AssistantChangeReceipt,
  type AssistantChangeTarget,
  type AssistantMessagePart,
  type CandidateProfile,
  type JobSearchPreferences,
  type ProfileCopilotPatchOperation,
  type ResumeImportFieldCandidate,
  type ResumeTimelineRepairProposal,
} from "@nestor/contracts";
import { z } from "zod";
import { defaultResumeLevelLabel, plainFieldName } from "../prompt";
import { profileProposalPreview } from "../proposal-preview";
import {
  AssistantToolError,
  RESULT_DATA_LIMIT_CHARS,
  argText,
  defineTool,
  describeZodIssues,
  json,
  type AssistantToolContext,
} from "../tool-kit";
import { readAssistantWorkState } from "../work-state";
import { plural } from "./format";

const Id = NonEmptyStringSchema.max(200);

/**
 * The long editing rules from the old Profile chat, returned with the first
 * profile read in a conversation instead of sitting in every system prompt.
 */
export const PROFILE_EDITING_RULES = [
  "Profile edits are typed operations sent with edit_profile. Each operation names its kind: replace_identity_fields, replace_professional_summary_fields, replace_work_eligibility_fields, replace_profile_list_fields, remove_profile_list_entries, replace_search_preferences_fields, replace_compensation_preferences_fields, set_resume_approach, upsert_/remove_ experience, education, certification, project, link, language records, upsert_/remove_ proof_point, reorder_education_records, resolve_review_items.",
  "An update to an existing card (experience, education, certification, link, project, language) carries that card's id from read_profile; an upsert without an id creates a new card. Include only the fields that change.",
  "Use the exact fields in edit_profile's operation schema. Experience uses companyName, summary and achievements (not company, description or bullets); education uses schoolName; projects use summary and projectUrl. workModes and seniorityLevels belong in replace_search_preferences_fields, not replace_profile_list_fields. Unknown fields reject the whole request without saving anything; correct the named fields and retry.",
  "Work modes use remote, hybrid, onsite or flexible. Built-in employment types use Full-time, Part-time, Contract, Internship or Temporary, with spaces or hyphens as shown, never invented snake_case codes. Employment types and seniority levels also accept the person's own custom wording; preserve it when they ask for a custom value.",
  "To end a role, update its card with isCurrent false and endDate YYYY-MM. To fix a date, change only the date fields.",
  "To merge two roles, update the card you keep with the combined dates and every bullet from both, then remove the other card by id, in one edit_profile call.",
  "To split one role in two, update the existing card to the earlier title and dates and add one new card for the later one; each bullet ends up on exactly one card.",
  "To reorder skills, target roles or locations send the whole list in the new order with replace_profile_list_fields; to take entries out use remove_profile_list_entries with the exact entries.",
  "When setting a name, include fullName, firstName and lastName (and middleName when supplied) in replace_identity_fields. Basics displays firstName and lastName; fullName alone is not a visible saved name. Use the person's stated name parts; ask only if ambiguous.",
  "Spoken languages live in Profile > Background (a tab, not a section to scroll to). Use upsert_language_record with record.language and proficiency, then read_profile background to verify the saved list. Import success does not prove every collection was saved: read_document and compare work history, education, skills, links and spoken languages with read_profile; add missing facts from the supplied resume before declaring the import complete.",
  "The professional summary shown in Basics is replace_professional_summary_fields with fullSummary. Headline, contact details and location are replace_identity_fields.",
  "Work eligibility (countries, sponsorship, remote eligibility, relocation, notice period) is replace_work_eligibility_fields; record only what the person said or the resume states.",
  "Form answers are read and saved only in Needs you: list_needs_you, answer_need and the Needs you saved-answer commands. Keep structured eligibility and resume facts in Profile. Never invent personal answers or save them for later without the person choosing it.",
  "The resume level for jobs shortlisted from now on is set_resume_approach: original_resume, conservative (Light), balanced (Tailored) or aggressive.",
  "Never invent experience, credentials, dates, pay currency or metrics.",
  "For pay changes, prefer replace_compensation_preferences_fields; if using replace_search_preferences_fields, include salaryCurrency.",
  "Setup readiness comes from the setup data returned by read_profile and edit_profile. When setup.status is completed, guided setup is already finished and nothing is required to finish it; any unfilled profile details are optional for future applications. Otherwise check setup.blockers and setup.requiredReviewItems before saying setup is ready to finish. Fill a missing headline from the person's stated target focus when setting up their profile; do not invent past experience. Tell them any remaining required step plainly; a phone number is not required when an email is saved. When the person asks to finish a ready setup, call finish_profile_setup; it saves completion without starting a search.",
  "During unfinished setup, ask only for setup.missingWorkEligibilityAnswers: where the person is legally authorized to work and whether employer visa sponsorship is needed. Existing explicit saved answers count; never ask for an answered item again. Relocation, notice period, availability, remote eligibility and work-mode preferences are optional and must never be described as required setup answers.",
  "For a scanned resume, read_profile section review returns the visual extraction's values and evidence for both saved and pending details, even when read_document has no text. Inspect those results before saying the scan is unreadable. Zero pending suggestions means none needs review; inspect the current import outcome counts and saved profile before reporting what was extracted. Use resolve_import_suggestion for explicit authorized, unambiguous confirmations; leave conflicts or uncertain values for the person rather than accepting every scan suggestion automatically.",
  "Resume import supports PDF, DOCX, TXT and Markdown. Image-only PDFs lack embedded text. OCR or visual extraction may help, but success is not guaranteed. Standalone PNG/JPG images are not supported resume imports. For an unsupported or empty import, ask for a supported file or pasted text, not another photo.",
  'Exact shapes (field replacements take a value object of only the fields that change; set_resume_approach takes a scalar string): {"operation":"replace_identity_fields","value":{"headline":"Staff designer"}}; {"operation":"replace_profile_list_fields","value":{"skills":["Figma","Accessibility"]}} (send the whole new list); {"operation":"replace_profile_list_fields","value":{"targetRoles":["Frontend Engineer","Platform Engineer"]}}; {"operation":"remove_profile_list_entries","field":"skills","values":["Sketch"]}; {"operation":"replace_search_preferences_fields","value":{"locations":["Lisbon, Portugal","Remote (EU)"],"excludedLocations":["Spain"],"workModes":["remote"]}} (Locations, Excluded locations and Work modes; send each named list whole, and put every preference the person named in this one value); {"operation":"replace_work_eligibility_fields","value":{"requiresVisaSponsorship":false}}; {"operation":"replace_professional_summary_fields","value":{"fullSummary":"…"}}; {"operation":"set_resume_approach","value":"aggressive"}; {"operation":"upsert_experience_record","record":{"id":"<card id>","endDate":"2024-06","isCurrent":false}}; {"operation":"remove_experience_record","recordId":"<card id>"}.',
].join(" ");

/** Retired answer-bank operations are rejected by parseOperations; omit them from the model's schema. */
const RETIRED_PROFILE_OPERATIONS = new Set([
  "replace_answer_bank_fields",
  "upsert_reusable_answer",
  "remove_reusable_answer",
]);

/** Profile > Preferences labels for the search-preference fields people name. */
const PREFERENCE_LABELS: Record<string, string> = {
  targetRoles: "Target roles (whole list).",
  locations: "Locations to search (whole list).",
  excludedLocations: "Excluded locations: places to leave out (whole list).",
  workModes: "Work modes.",
  jobFamilies: "Related role areas (whole list).",
  seniorityLevels: "Seniority levels.",
  targetIndustries: "Industries.",
  targetCompanyStages: "Company stages.",
  companyBlacklist: "Companies to avoid.",
  companyWhitelist: "Preferred companies.",
  salaryCurrency: "ISO pay currency (e.g. EUR, USD).",
  minimumSalaryUsd:
    "Min yearly pay in salaryCurrency (null clears); use replace_compensation_preferences_fields.",
  targetSalaryUsd:
    "Target yearly pay in salaryCurrency (null clears); use replace_compensation_preferences_fields.",
};
const PREFERENCE_ORDER = Object.keys(PREFERENCE_LABELS);
function preferenceRank(key: string): number {
  const rank = PREFERENCE_ORDER.indexOf(key);
  return rank < 0 ? PREFERENCE_ORDER.length : rank;
}

/** Keep the model's field names and types tied to the canonical contracts. */
function profileOperationJsonSchema(
  schema: z.ZodType<unknown>,
): Record<string, unknown> {
  if (schema instanceof z.ZodOptional)
    return profileOperationJsonSchema(schema.unwrap() as z.ZodType<unknown>);
  if (schema instanceof z.ZodDefault)
    return profileOperationJsonSchema(
      schema.removeDefault() as z.ZodType<unknown>,
    );
  if (schema instanceof z.ZodEffects)
    return profileOperationJsonSchema(schema.innerType() as z.ZodType<unknown>);
  if (schema instanceof z.ZodNullable) {
    const inner = profileOperationJsonSchema(
      schema.unwrap() as z.ZodType<unknown>,
    );
    if (
      typeof inner.type === "string" &&
      !("anyOf" in inner) &&
      !("const" in inner) &&
      !("enum" in inner)
    ) {
      return { ...inner, type: [inner.type, "null"] };
    }
    return {
      anyOf: [inner, { type: "null" }],
    };
  }
  if (schema instanceof z.ZodObject) {
    // Job sites have their own commands; edit_profile refuses `discovery`,
    // so its large nested shape is not offered as an editable field.
    const entries = Object.entries(
      schema.shape as Record<string, z.ZodType<unknown>>,
    ).filter(([key]) => key !== "discovery");
    // Search preferences list the fields people name first, under the
    // labels they see in Profile > Preferences. In the 2026-12-14 whole-hunt
    // run the model sent only the last fields of the old alphabetical list
    // three times, leaving Locations and Excluded locations unsaved.
    const preferences = entries.some(([key]) => key === "excludedLocations");
    const shape = Object.fromEntries(
      preferences
        ? [...entries].sort(
            ([left], [right]) => preferenceRank(left) - preferenceRank(right),
          )
        : entries,
    );
    return {
      type: "object",
      properties: Object.fromEntries(
        Object.entries(shape).map(([key, field]) => [
          key,
          {
            ...profileOperationJsonSchema(field),
            ...(key === "employmentTypes" || key === "employmentType"
              ? {
                  description:
                    "Full-time, Part-time, Contract, Internship, Temporary (not snake_case), or custom.",
                }
              : preferences && PREFERENCE_LABELS[key]
                ? { description: PREFERENCE_LABELS[key] }
                : {}),
          },
        ]),
      ),
      required: Object.entries(shape)
        .filter(([, field]) => !field.isOptional())
        .map(([key]) => key),
      additionalProperties: false,
    };
  }
  if (schema instanceof z.ZodArray)
    return {
      type: "array",
      items: profileOperationJsonSchema(schema.element as z.ZodType<unknown>),
    };
  if (schema instanceof z.ZodDiscriminatedUnion || schema instanceof z.ZodUnion)
    return {
      anyOf: (schema.options as z.ZodType<unknown>[])
        .map(profileOperationJsonSchema)
        .filter((option) => {
          const op = (option.properties as Record<string, unknown> | undefined)
            ?.operation as { const?: unknown } | undefined;
          return !(
            typeof op?.const === "string" &&
            RETIRED_PROFILE_OPERATIONS.has(op.const)
          );
        }),
    };
  if (schema instanceof z.ZodEnum)
    return { type: "string", enum: schema.options };
  if (schema instanceof z.ZodLiteral) return { const: schema.value };
  if (schema instanceof z.ZodString) return { type: "string" };
  if (schema instanceof z.ZodNumber) return { type: "number" };
  if (schema instanceof z.ZodBoolean) return { type: "boolean" };
  if (schema instanceof z.ZodNull) return { type: "null" };
  throw new Error(
    `Unsupported profile operation schema: ${schema.constructor.name}`,
  );
}

/** Contract parsing supplies defaults and refinements, but strips extra keys. */
function unknownProfileFields(
  schema: z.ZodType<unknown>,
  value: unknown,
  location: string,
): string[] {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable)
    return value === undefined || value === null
      ? []
      : unknownProfileFields(
          schema.unwrap() as z.ZodType<unknown>,
          value,
          location,
        );
  if (schema instanceof z.ZodDefault)
    return unknownProfileFields(
      schema.removeDefault() as z.ZodType<unknown>,
      value,
      location,
    );
  if (schema instanceof z.ZodEffects)
    return unknownProfileFields(
      schema.innerType() as z.ZodType<unknown>,
      value,
      location,
    );
  if (
    schema instanceof z.ZodDiscriminatedUnion &&
    value !== null &&
    typeof value === "object"
  ) {
    const discriminator = (value as Record<string, unknown>)[
      schema.discriminator as string
    ];
    const matching =
      typeof discriminator === "string"
        ? schema.optionsMap.get(discriminator)
        : undefined;
    return matching ? unknownProfileFields(matching, value, location) : [];
  }
  if (schema instanceof z.ZodUnion) {
    const options = schema.options as z.ZodType<unknown>[];
    const matching = options.find((option) => option.safeParse(value).success);
    return matching ? unknownProfileFields(matching, value, location) : [];
  }
  if (schema instanceof z.ZodArray && Array.isArray(value))
    return value.flatMap((entry, index) =>
      unknownProfileFields(
        schema.element as z.ZodType<unknown>,
        entry,
        `${location}[${index}]`,
      ),
    );
  if (
    schema instanceof z.ZodObject &&
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  ) {
    const shape = schema.shape as Record<string, z.ZodType<unknown>>;
    return Object.entries(value).flatMap(([key, entry]) =>
      Object.hasOwn(shape, key)
        ? unknownProfileFields(shape[key]!, entry, `${location}.${key}`)
        : [
            `${location}.${key}: Unknown field. Allowed fields: ${Object.keys(shape).join(", ")}.`,
          ],
    );
  }
  return [];
}

const SECTIONS = [
  "applications",
  "basics",
  "experience",
  "background",
  "preferences",
  "review",
  "all",
] as const;

function basics(profile: CandidateProfile) {
  return {
    fullName: profile.fullName,
    firstName: profile.firstName,
    lastName: profile.lastName,
    headline: profile.headline,
    summary: profile.professionalSummary.fullSummary ?? profile.summary,
    shortValueProposition: profile.professionalSummary.shortValueProposition,
    email: profile.email,
    phone: profile.phone,
    backupPhone: profile.backupPhone,
    currentLocation: profile.currentLocation,
    streetAddress: profile.streetAddress,
    postalCode: profile.postalCode,
    dateOfBirth: profile.dateOfBirth,
    citizenshipCountries: profile.citizenshipCountries,
    timeZone: profile.timeZone,
    yearsExperience: profile.yearsExperience,
    linkedinUrl: profile.linkedinUrl,
    githubUrl: profile.githubUrl,
    portfolioUrl: profile.portfolioUrl,
    personalWebsiteUrl: profile.personalWebsiteUrl,
    skills: profile.skills,
    skillGroups: profile.skillGroups,
    targetRoles: profile.targetRoles,
    locations: profile.locations,
    workEligibility: profile.workEligibility,
  };
}

function experience(profile: CandidateProfile) {
  return {
    experiences: profile.experiences.map((entry) => ({
      id: entry.id,
      isDraft: entry.isDraft,
      title: entry.title,
      companyName: entry.companyName,
      location: entry.location,
      startDate: entry.startDate,
      endDate: entry.endDate,
      isCurrent: entry.isCurrent,
      summary: entry.summary,
      achievements: entry.achievements,
      skills: entry.skills,
    })),
    education: profile.education,
    certifications: profile.certifications,
  };
}

function background(profile: CandidateProfile) {
  return {
    projects: profile.projects,
    links: profile.links,
    spokenLanguages: profile.spokenLanguages,
    proofBank: formatProofBankForModel(profile),
    narrative: profile.narrative,
    applicationIdentity: profile.applicationIdentity,
  };
}

function preferences(searchPreferences: JobSearchPreferences) {
  return {
    targetRoles: searchPreferences.targetRoles,
    jobFamilies: searchPreferences.jobFamilies,
    locations: searchPreferences.locations,
    excludedLocations: searchPreferences.excludedLocations,
    workModes: searchPreferences.workModes,
    seniorityLevels: searchPreferences.seniorityLevels,
    employmentTypes: searchPreferences.employmentTypes,
    targetIndustries: searchPreferences.targetIndustries,
    targetCompanyStages: searchPreferences.targetCompanyStages,
    companyBlacklist: searchPreferences.companyBlacklist,
    companyWhitelist: searchPreferences.companyWhitelist,
    salaryCurrency: searchPreferences.salaryCurrency,
    compensation: searchPreferences.compensation,
    tailoringMode: searchPreferences.tailoringMode,
  };
}

function setupReadiness(snapshot: AssistantPersonalState) {
  const completed = snapshot.profileSetupState.status === "completed";
  const readiness = evaluateProfileSetupReadiness(
    snapshot.profile,
    snapshot.searchPreferences,
    snapshot.enabledSiteCount,
  );
  readiness.hasDiscoverySource = snapshot.enabledSiteCount > 0;
  const hasWorkAuthorizationLocation =
    snapshot.profile.workEligibility.authorizedWorkCountries.some(
      (country) => country.trim().length > 0,
    ) ||
    Boolean(
      snapshot.profile.workEligibility.limitedWorkPermissions?.some(
        (permission) =>
          permission.country.trim().length > 0 &&
          permission.conditions.trim().length > 0,
      ),
    ) ||
    Boolean(
      snapshot.profile.workEligibility.workAuthorizationInOwnWords?.trim()
        .length,
    );
  const missingEligibilityFacts = [
    ...(!hasWorkAuthorizationLocation
      ? [
          {
            field: "authorizedWorkCountries",
            label:
              "countries or regions where you are legally authorized to work",
          },
        ]
      : []),
    ...(snapshot.profile.workEligibility.requiresVisaSponsorship === null
      ? [
          {
            field: "requiresVisaSponsorship",
            label: "whether employer visa sponsorship is needed",
          },
        ]
      : []),
  ];
  if (completed) {
    return {
      status: snapshot.profileSetupState.status,
      completed: true,
      completedAt: snapshot.profileSetupState.completedAt,
      canFinish: true,
      blockers: [] as ReturnType<typeof getProfileSetupReadinessBlockers>,
      missingWorkEligibilityAnswers: [] as typeof missingEligibilityFacts,
      optionalMissingFacts: missingEligibilityFacts,
      requiredReviewItems: [] as {
        id: string;
        label: string;
        reason: string;
        step: string;
      }[],
      requiredReviewItemCount: 0,
      note:
        missingEligibilityFacts.length > 0
          ? "Guided setup is already completed; nothing is left or required to finish setup. Any items in optionalMissingFacts (as well as relocation, notice period, availability, remote eligibility and work-mode preferences) are optional Profile details you can fill in later for applications, not unfinished guided-setup steps. Search and application readiness are separate."
          : "Guided setup is already completed; nothing is left or required to finish setup. Relocation, notice period, availability, remote eligibility and work-mode preferences are optional. Search and application readiness are separate.",
    };
  }
  const blockers = getProfileSetupReadinessBlockers(readiness);
  // Built as the Profile screen builds them, from the latest import's open
  // candidates: without them a pending item on an empty field was dropped
  // and Finish looked possible.
  const requiredReviewItems = buildProfileSetupReviewItems({
    currentState: snapshot.profileSetupState,
    profile: snapshot.profile,
    searchPreferences: snapshot.searchPreferences,
    candidates: snapshot.latestResumeImportReviewCandidates,
    documentBundle: snapshot.latestResumeImportBundle,
    now: snapshot.generatedAt,
    currentRunId: isFinishedResumeImportRunStatus(
      snapshot.latestResumeImportRun?.status,
    )
      ? (snapshot.latestResumeImportRun?.id ?? null)
      : null,
  })
    .filter(isProfileSetupFinishBlockingReviewItem)
    .map((item) => ({
      id: item.id,
      label: item.label,
      reason: item.reason,
      step: item.step,
    }));
  return {
    status: snapshot.profileSetupState.status,
    completed: false,
    completedAt: null,
    canFinish: blockers.length === 0 && requiredReviewItems.length === 0,
    blockers,
    missingWorkEligibilityAnswers: missingEligibilityFacts,
    optionalMissingFacts: [] as typeof missingEligibilityFacts,
    requiredReviewItems: requiredReviewItems.slice(0, 40),
    requiredReviewItemCount: requiredReviewItems.length,
    note: "Guided setup is not finished yet. Only these canonical blockers and critical review items prevent finishing guided setup. The only eligibility answers that can block Finish are the missing authorization and sponsorship answers listed here. Relocation, notice period, availability, remote eligibility and work-mode preferences are optional. Search and application readiness are separate.",
  };
}

function timelineRepairProposalForModel(
  proposal: ResumeTimelineRepairProposal,
) {
  const summarizeRole = (
    entry: ResumeTimelineRepairProposal["beforeExperiences"][number],
  ) => ({
    id: entry.id,
    title: entry.title,
    companyName: entry.companyName,
    startDate: entry.startDate,
    endDate: entry.endDate,
    isCurrent: entry.isCurrent,
  });
  return {
    proposalId: proposal.id,
    runId: proposal.runId,
    issueKind: proposal.issueKind,
    certainty: proposal.certainty,
    status: proposal.status,
    title: proposal.title,
    explanation: proposal.explanation,
    affectedExperienceIds: proposal.affectedExperienceIds,
    beforeExperiences: proposal.beforeExperiences.map(summarizeRole),
    proposedExperiences: proposal.proposedExperiences.map(summarizeRole),
    evidence: proposal.evidence.map((entry) => ({
      candidateId: entry.candidateId,
      excerpt: entry.excerpt.slice(0, 600),
      sourceBlockIds: entry.sourceBlockIds,
    })),
  };
}

function importCandidateEvidence(candidate: ResumeImportFieldCandidate) {
  return {
    candidateId: candidate.id,
    runId: candidate.runId,
    target: candidate.target,
    value: candidate.normalizedValue ?? candidate.value,
    confidence: candidate.confidence,
    confidenceBreakdown: candidate.confidenceBreakdown ?? null,
    evidenceText: candidate.evidenceText?.slice(0, 2400) ?? null,
    visualEvidence: candidate.visualEvidence?.slice(0, 8) ?? [],
    notes: candidate.notes.slice(0, 8).map((note) => note.slice(0, 500)),
    resolution: candidate.resolution,
  };
}

/** Stay below the host's result limit while retaining explicit page progress. */
function paginateProfileReview(
  data: Record<string, unknown>,
  input: {
    reviewOffset?: number | undefined;
    importOffset?: number | undefined;
    limit?: number | undefined;
  },
  pageChars = RESULT_DATA_LIMIT_CHARS,
) {
  const reviewRows = data.reviewItems as Record<string, unknown>[];
  const importRows = data.importCandidates as Record<string, unknown>[];
  const limit = input.limit ?? 40;
  const offsets = {
    reviewItems: Math.min(input.reviewOffset ?? 0, reviewRows.length),
    importCandidates: Math.min(input.importOffset ?? 0, importRows.length),
  };
  const rows = { reviewItems: reviewRows, importCandidates: importRows };
  const pages: Record<keyof typeof rows, Record<string, unknown>[]> = {
    reviewItems: [],
    importCandidates: [],
  };
  function update() {
    for (const key of ["reviewItems", "importCandidates"] as const) {
      data[key] = pages[key];
      data[key === "reviewItems" ? "reviewPage" : "importPage"] = {
        offset: offsets[key],
        returned: pages[key].length,
        total: rows[key].length,
        nextOffset:
          offsets[key] + pages[key].length < rows[key].length
            ? offsets[key] + pages[key].length
            : null,
      };
    }
    const nextReview = offsets.reviewItems + pages.reviewItems.length;
    const nextImport = offsets.importCandidates + pages.importCandidates.length;
    data.nextRead =
      nextReview < reviewRows.length || nextImport < importRows.length
        ? {
            section: "review",
            reviewOffset: nextReview,
            importOffset: nextImport,
            limit,
          }
        : null;
  }
  function fits() {
    return JSON.stringify(data).length < pageChars - 1_000;
  }
  function add(key: keyof typeof rows, compact = false) {
    const index = offsets[key] + pages[key].length;
    if (index >= rows[key].length || pages[key].length >= limit) return false;
    const row = rows[key][index]!;
    const next = compact
      ? {
          ...row,
          ...(key === "importCandidates"
            ? {
                value: JSON.stringify(row.value).slice(0, 1800),
                valueTruncated: true,
                evidenceText:
                  typeof row.evidenceText === "string"
                    ? row.evidenceText.slice(0, 600)
                    : null,
                visualEvidence: Array.isArray(row.visualEvidence)
                  ? (row.visualEvidence as unknown[])
                      .slice(0, 1)
                      .map((entry) => {
                        const evidence = entry as Record<string, unknown>;
                        return {
                          branch: evidence.branch,
                          sourceFileKind: evidence.sourceFileKind,
                          pageNumber: evidence.pageNumber,
                          confidence: evidence.confidence,
                          regionHint:
                            typeof evidence.regionHint === "string"
                              ? evidence.regionHint.slice(0, 200)
                              : null,
                          uncertaintyNotes: Array.isArray(
                            evidence.uncertaintyNotes,
                          )
                            ? (evidence.uncertaintyNotes as unknown[])
                                .slice(0, 2)
                                .map((note) =>
                                  typeof note === "string"
                                    ? note.slice(0, 100)
                                    : note,
                                )
                            : [],
                        };
                      })
                  : [],
                notes: Array.isArray(row.notes)
                  ? (row.notes as unknown[])
                      .slice(0, 2)
                      .map((note) =>
                        typeof note === "string" ? note.slice(0, 200) : note,
                      )
                  : [],
              }
            : {
                proposedValue:
                  typeof row.proposedValue === "string"
                    ? row.proposedValue.slice(0, 800)
                    : null,
                reason:
                  typeof row.reason === "string"
                    ? row.reason.slice(0, 400)
                    : null,
                sourceSnippet:
                  typeof row.sourceSnippet === "string"
                    ? row.sourceSnippet.slice(0, 500)
                    : null,
              }),
        }
      : row;
    pages[key].push(next);
    update();
    if (fits()) return true;
    pages[key].pop();
    update();
    return false;
  }
  update();
  for (const key of ["importCandidates", "reviewItems"] as const) {
    if (offsets[key] >= rows[key].length) continue;
    if (
      !add(key) &&
      pages.importCandidates.length + pages.reviewItems.length === 0
    ) {
      // First-read rules must never prevent advancing through actual evidence.
      delete data.editingRules;
      if (!add(key)) add(key, true);
    }
  }
  while (true) {
    const addedImport = add("importCandidates");
    const addedReview = add("reviewItems");
    if (!addedImport && !addedReview) break;
  }
  update();
}

export const readProfileTool = defineTool({
  name: "read_profile",
  group: "profile",
  description:
    "Reads profile sections (basics, experience, background, preferences, review, applications, all) and setup state. applications adds original résumé and standing answers. review pages import/scan evidence (follow nextRead). experience, review and all include timelineRepairProposals (runId, proposalId for action_apply_resume_timeline_repair_action).",
  parameters: json.object({
    section: json.enumOf(SECTIONS),
    reviewOffset: {
      type: "integer",
      minimum: 0,
      description: "Review offset from nextRead.",
    },
    importOffset: {
      type: "integer",
      minimum: 0,
      description: "Import offset from nextRead.",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 40,
      description: "Max rows per list.",
    },
  }),
  input: z.object({
    section: z.enum(SECTIONS).default("all"),
    reviewOffset: z.number().int().nonnegative().optional(),
    importOffset: z.number().int().nonnegative().optional(),
    limit: z.number().int().min(1).max(40).optional(),
  }),
  label: (input) =>
    input.section && input.section !== "all"
      ? `Reading your profile (${argText(input.section)})`
      : "Reading your profile",
  effect: "read",
  async execute(input, { service, session, ports }) {
    const snapshot = await ports.readPersonalState();
    const work = readAssistantWorkState(ports, snapshot);
    const { profile, searchPreferences } = snapshot;
    const pendingReview = snapshot.profileSetupState.reviewItems.filter(
      (item) => item.status === "pending",
    );
    const data: Record<string, unknown> = {
      setup: setupReadiness(snapshot),
      resumeImport: work.resumeImport,
    };
    let latestTimelineProposals: readonly ResumeTimelineRepairProposal[] =
      snapshot.latestResumeImportRun?.timelineRepairProposals ?? [];
    if (input.section === "review" || input.section === "all") {
      const importState = await service.getResumeImportState();
      const currentRun =
        snapshot.latestResumeImportRun ??
        [...importState.resumeImportRuns].sort((left, right) =>
          right.startedAt.localeCompare(left.startedAt),
        )[0];
      latestTimelineProposals = currentRun?.timelineRepairProposals ?? [];
      const runCandidates = importState.resumeImportFieldCandidates.filter(
        (candidate) => candidate.runId === currentRun?.id,
      );
      const currentCandidates = runCandidates.filter(
        (candidate) => candidate.resolution === "needs_review",
      );
      data.importOutcome = currentRun
        ? {
            runId: currentRun.id,
            sourceResumeId: currentRun.sourceResumeId,
            sourceFileName: currentRun.sourceResumeFileName,
            status: currentRun.status,
            isStillImporting:
              work.resumeImport.active ||
              importState.activeVisionRunIds.includes(currentRun.id) ||
              isResumeImportRunInProgress(currentRun),
            totalDetailCount: runCandidates.length,
            savedDetailCount: runCandidates.filter(
              (candidate) => candidate.resolution === "auto_applied",
            ).length,
            pendingDetailCount: currentCandidates.length,
            pendingTimelineRepairCount: latestTimelineProposals.filter(
              (proposal) => proposal.status === "pending",
            ).length,
            rejectedDetailCount: runCandidates.filter(
              (candidate) => candidate.resolution === "rejected",
            ).length,
            abstainedDetailCount: runCandidates.filter(
              (candidate) => candidate.resolution === "abstained",
            ).length,
            note: "Pending suggestions are only unresolved details. Use these counts and the saved profile to describe extraction; zero pending suggestions does not mean no extracted values. Candidate evidence includes saved details, labeled by resolution.",
          }
        : null;
      const currentReview = pendingReview.filter(
        (item) =>
          item.sourceRunId === null || item.sourceRunId === currentRun?.id,
      );
      data.reviewItems = currentReview.map((item) => ({
        id: item.id,
        label: item.label,
        reason: item.reason,
        proposedValue: item.proposedValue,
        step: item.step,
        severity: item.severity,
        sourceCandidateId: item.sourceCandidateId,
        sourceRunId: item.sourceRunId,
        sourceSnippet: item.sourceSnippet?.slice(0, 2400) ?? null,
      }));
      data.importCandidates = runCandidates.map(importCandidateEvidence);
      data.pendingReviewCount = currentReview.length;
      data.pendingImportCandidateCount = currentCandidates.length;
      data.reviewGuidance =
        "Evidence and review items are separate lists joined by sourceCandidateId/candidateId and sourceRunId/runId. Follow nextRead until null for a full cross-check. Saved candidates remain readable; zero pending suggestions means none needs review. If a value is marked truncated, inspect the corresponding saved profile section before claiming a full comparison.";
      if (input.section === "all") {
        data.reviewItems = [];
        data.importCandidates = [];
        data.nextRead = { section: "review", reviewOffset: 0, importOffset: 0 };
      }
    }
    const forApplications = input.section === "applications";
    const combined = input.section === "all" || forApplications;
    if (input.section === "basics" || combined) data.basics = basics(profile);
    if (input.section === "experience" || combined)
      data.experience = experience(profile);
    if (
      (input.section === "experience" ||
        input.section === "review" ||
        input.section === "all") &&
      latestTimelineProposals.length > 0
    ) {
      data.timelineRepairProposals = latestTimelineProposals.map(
        timelineRepairProposalForModel,
      );
      data.timelineRepairGuidance =
        "Use action_apply_resume_timeline_repair_action with runId, proposalId and action (accept, reject or undo). deterministic_normalization proposals are reversible evidence-preserving repairs. review_only proposals (such as ambiguous_dates, overlapping_dates, timeline_gap, missing_employer, missing_title) preserve source values without guessing; leave ambiguous or uncertain dates for the person to confirm rather than inventing dates.";
    }
    if (input.section === "background" || combined)
      data.background = background(profile);
    if (input.section === "preferences" || combined) {
      data.preferences = preferences(searchPreferences);
      data.resumeApproach = defaultResumeLevelLabel(snapshot);
    }
    if (combined) {
      data.applicationFacts = profile.applicationFacts ?? null;
      data.answerBank = profile.answerBank;
      data.answerGuidance =
        "The person's standing answers are in applicationFacts. isDraft, needsConfirmation and unsaved editor changes are not confirmed facts. Compare the exact question, date and scope with the saved form answers. An omitted skill does not establish lack of experience. willingToTravel records the answer to 'Would you travel for work?' and willingToRelocate covers openness to moving. Look for separate evidence of any specific schedule, destination or commitment.";
    }
    if (forApplications) {
      data.originalResume = {
        label: "Original imported résumé, before tailoring",
        text: profile.baseResume.textContent,
      };
    }
    const editor = session.context?.editor;
    if (editor?.editor === "profile" && editor.dirtyFields.length > 0) {
      data.unsavedInEditor = {
        fields: editor.dirtyFields,
        ...(input.section === "review" ? {} : { values: editor.unsavedValues }),
        note: "The person has edited these fields on screen without saving. Treat the on-screen values as what they see; do not overwrite these fields unless they ask you to.",
      };
    }
    if (!forApplications && (await session.firstProfileRead())) {
      data.editingRules = PROFILE_EDITING_RULES;
    }
    if (input.section === "review") {
      const setup = data.setup as ReturnType<typeof setupReadiness>;
      data.setup = {
        ...setup,
        requiredReviewItems: setup.requiredReviewItems
          .slice(0, 4)
          .map((item) => ({
            ...item,
            label: item.label.slice(0, 200),
            reason: item.reason.slice(0, 400),
          })),
      };
      paginateProfileReview(data, input, session.readPageChars);
    }
    const pendingTimelineRepairs = latestTimelineProposals.filter(
      (proposal) => proposal.status === "pending",
    ).length;
    return {
      summary: `Profile for ${profile.fullName || "the person"}: ${plural(profile.experiences.filter((entry) => !entry.isDraft).length, "role")}, ${plural(profile.skills.length, "skill")}, ${plural(pendingReview.length, "import suggestion")} waiting${pendingTimelineRepairs > 0 ? `, ${plural(pendingTimelineRepairs, "timeline repair")} waiting` : ""}.`,
      data,
    };
  },
});

export const finishProfileSetupTool = defineTool({
  name: "finish_profile_setup",
  group: "profile",
  description:
    "Finishes guided setup when asked, using saved readiness and required review checks. Reports remaining requirements without changing anything when blocked; never starts a search or application.",
  parameters: json.object({}),
  input: z.object({}).strict(),
  label: () => "Finishing profile setup",
  effect: "local_write",
  async execute(_input, { service, session, ports }) {
    const snapshot = await ports.readPersonalState();
    const setup = setupReadiness(snapshot);
    if (setup.status === "completed") {
      return {
        summary: "Setup is already finished. No search or application started.",
        data: { setup },
      };
    }
    const editor = session.context?.editor;
    if (editor?.editor === "profile" && editor.dirtyFields.length > 0) {
      throw new AssistantToolError(
        "conflict",
        "Save the unsaved profile fields before finishing setup.",
        { unsavedFields: editor.dirtyFields, setup },
      );
    }
    if (!setup.canFinish) {
      const labels: Record<string, string> = {
        identity_contact: "name and one contact method",
        discovery_source: "an enabled job source",
        work_eligibility_answers: setup.missingWorkEligibilityAnswers
          .map((answer) => answer.label)
          .join(" and "),
      };
      const remaining = [
        ...setup.blockers.map((blocker) => labels[blocker.id] ?? blocker.id),
        ...setup.requiredReviewItems.map((item) => item.label),
      ];
      throw new AssistantToolError(
        "missing_information",
        `Setup cannot finish yet. Still needed: ${remaining.join("; ")}. Nothing changed.`,
        { setup },
      );
    }
    session.assertCurrent();
    const now = new Date().toISOString();
    await service.saveProfileSetupState({
      ...snapshot.profileSetupState,
      status: "completed",
      currentStep: "targeting",
      completedAt: snapshot.profileSetupState.completedAt ?? now,
      lastResumedAt: now,
    });
    ports.publishWorkspaceUpdate();
    const savedSetup = setupReadiness(await ports.readPersonalState());
    if (savedSetup.status !== "completed") {
      throw new AssistantToolError(
        "missing_information",
        "Setup still has required details or reviews after refreshing the saved profile.",
        { setup: savedSetup },
      );
    }
    return {
      summary:
        "Setup finished. Ready to find jobs; no search or application started.",
      data: { setup: savedSetup },
    };
  },
});

/** Top-level profile fields an operation writes, in the editor's field names. */
export function fieldsTouchedByOperation(
  operation: ProfileCopilotPatchOperation,
): string[] {
  switch (operation.operation) {
    case "replace_identity_fields":
      return Object.keys(operation.value).flatMap((key) =>
        key === "summary" ? ["summary", "professionalSummary"] : [key],
      );
    case "replace_work_eligibility_fields":
      return ["workEligibility"];
    case "replace_professional_summary_fields":
      return ["professionalSummary", "summary"];
    case "replace_narrative_fields":
      return ["narrative"];
    case "replace_answer_bank_fields":
    case "upsert_reusable_answer":
    case "remove_reusable_answer":
      return ["answerBank"];
    case "replace_application_identity_fields":
      return ["applicationIdentity"];
    case "replace_skill_group_fields":
      return ["skillGroups"];
    case "replace_profile_list_fields":
      return Object.keys(operation.value);
    case "remove_profile_list_entries":
      return [operation.field];
    case "replace_search_preferences_fields":
      return Object.keys(operation.value);
    case "replace_compensation_preferences_fields":
      return ["compensation"];
    case "set_resume_approach":
      return ["tailoringMode"];
    case "upsert_experience_record":
    case "remove_experience_record":
      return ["experiences"];
    case "upsert_education_record":
    case "remove_education_record":
    case "reorder_education_records":
      return ["education"];
    case "upsert_certification_record":
    case "remove_certification_record":
      return ["certifications"];
    case "upsert_project_record":
    case "remove_project_record":
      return ["projects"];
    case "upsert_link_record":
    case "remove_link_record":
      return ["links"];
    case "upsert_language_record":
    case "remove_language_record":
      return ["spokenLanguages"];
    case "upsert_proof_point":
    case "remove_proof_point":
      return ["proofBank"];
    case "resolve_review_items":
      return [];
  }
}

function parseOperations(
  raw: readonly unknown[],
  profile: CandidateProfile,
): ProfileCopilotPatchOperation[] {
  const operations: ProfileCopilotPatchOperation[] = [];
  const problems: string[] = [];
  raw.forEach((entry, index) => {
    const unknownFields = unknownProfileFields(
      ProfileCopilotPatchOperationSchema,
      entry,
      `operations[${index}]`,
    );
    const parsed = ProfileCopilotPatchOperationSchema.safeParse(entry);
    if (
      parsed.success &&
      (parsed.data.operation === "replace_answer_bank_fields" ||
        parsed.data.operation === "upsert_reusable_answer" ||
        parsed.data.operation === "remove_reusable_answer")
    ) {
      problems.push(
        "Profile's old answer bank is retired. Manage reusable application answers in Needs you.",
      );
      return;
    }
    if (
      parsed.success &&
      parsed.data.operation === "replace_identity_fields" &&
      parsed.data.value.fullName &&
      (parsed.data.value.fullName !== profile.fullName || !profile.firstName) &&
      (parsed.data.value.firstName === undefined ||
        parsed.data.value.lastName === undefined)
    ) {
      problems.push(
        "A name change must include firstName and, when present, lastName alongside fullName so Basics shows the saved name. Use the person's stated name; do not guess ambiguous name parts.",
      );
      return;
    }
    if (unknownFields.length > 0) problems.push(...unknownFields);
    else if (parsed.success) {
      operations.push(parsed.data);
    } else
      problems.push(`operations[${index}]: ${describeZodIssues(parsed.error)}`);
  });
  if (problems.length > 0) {
    throw new AssistantToolError("invalid_input", problems.join(" | "));
  }
  const bulletIssues = findBulletsOnTwoCards(profile, [
    {
      id: "assistant_check",
      summary: "check",
      applyMode: "needs_review",
      operations,
      createdAt: new Date(0).toISOString(),
    },
  ]);
  if (bulletIssues.length > 0) {
    throw new AssistantToolError(
      "invalid_input",
      bulletIssues.map((issue) => issue.message).join(" "),
    );
  }
  return operations;
}

/** "Locations: Portugal, Remote (EU); Excluded locations: Spain" from the change card. */
function savedValues(parts: readonly AssistantMessagePart[]): string {
  const values = new Map<string, string>();
  for (const part of parts) {
    if (part.type !== "change") continue;
    for (const entry of part.preview) {
      const after =
        entry.after === null || entry.after === ""
          ? "cleared"
          : entry.after.length > 160
            ? `${entry.after.slice(0, 157).trimEnd().replaceAll("\n", "; ")}…`
            : entry.after.replaceAll("\n", "; ");
      values.set(entry.label, `${entry.label}: ${after}`);
    }
  }
  return [...values.values()].join("; ");
}

async function recordEditChanges(
  context: AssistantToolContext,
  changes: readonly {
    target: AssistantChangeTarget;
    targetId: string | null;
    entries: AssistantChangeEntry[];
  }[],
  summary: string,
): Promise<{
  parts: AssistantMessagePart[];
  receiptIds: string[];
  fields: string[];
}> {
  const parts: AssistantMessagePart[] = [];
  const receiptIds: string[] = [];
  const fields: string[] = [];
  // One receipt for the whole request: profile, preference and settings
  // halves undo together, the way the person asked for them.
  const entries = changes.flatMap((change) =>
    change.entries.map((entry) => ({
      ...entry,
      path: [change.target, ...entry.path],
    })),
  );
  if (entries.length === 0) return { parts, receiptIds, fields };
  const recorded = await context.session.recordChange({
    target: changes[0]!.target,
    targetId: changes[0]!.targetId,
    summary,
    entries,
  });
  parts.push(recorded.part);
  receiptIds.push(recorded.receipt.id);
  fields.push(...recorded.receipt.fieldLabels);
  return { parts, receiptIds, fields };
}

export const editProfileTool = defineTool({
  name: "edit_profile",
  group: "profile",
  description:
    "Edits Profile basics, skills, work eligibility, experience, education, certifications, background (projects, links, spoken languages, proof points), preferences and resume approach in one atomic call with Undo (mode apply commits; mode suggest creates a proposal). Returns exact fields changed.",
  parameters: json.object(
    {
      summary: json.string("What this change does, in a few plain words."),
      operations: json.array(
        profileOperationJsonSchema(ProfileCopilotPatchOperationSchema),
      ),
      mode: json.enumOf(["apply", "suggest"]),
    },
    ["summary", "operations"],
  ),
  input: z.object({
    summary: z.string().trim().min(1).max(300),
    operations: z.array(z.unknown()).min(1).max(40),
    mode: z.enum(["apply", "suggest"]).default("apply"),
  }),
  label: (input) =>
    input.mode === "suggest"
      ? "Preparing suggested profile changes"
      : `Updating your profile: ${argText(input.summary).slice(0, 80)}`,
  effect: "local_write",
  async execute(input, context) {
    const { service, session, ports } = context;
    const snapshot = await ports.readPersonalState();
    const operations = parseOperations(input.operations, snapshot.profile);

    const editor = session.context?.editor;
    if (editor?.editor === "profile" && editor.dirtyFields.length > 0) {
      const dirtyTop = new Set(
        editor.dirtyFields.map((field) => field.split(/[.[]/u)[0] ?? field),
      );
      const clashes = [
        ...new Set(operations.flatMap(fieldsTouchedByOperation)),
      ].filter((field) => dirtyTop.has(field));
      if (clashes.length > 0 && input.mode === "apply") {
        throw new AssistantToolError(
          "conflict",
          `The person has unsaved edits on screen in ${clashes.map(plainFieldName).join(", ")}. Ask whether to replace them or leave those fields out.`,
          { unsavedFields: clashes, unsavedValues: editor.unsavedValues },
        );
      }
    }

    if (input.mode === "suggest") {
      const { proposal, part } = await session.createProposal({
        kind: "profile_operations",
        targetId: null,
        summary: input.summary,
        items: operations.map((operation, index) => ({
          id: `item_${index + 1}`,
          ...profileProposalPreview(operation, snapshot),
          payload: operation,
        })),
        baseRevision: snapshot.generatedAt,
      });
      return {
        summary: `Suggested ${plural(operations.length, "change")}; nothing changes until the person accepts.`,
        data: { proposalId: proposal.id },
        parts: [part],
      };
    }

    session.assertCurrent();
    const result = await service.applyAssistantProfileOperations({
      operations,
      summary: input.summary,
      messageId: session.sourceMessage?.id ?? null,
    });
    const savedSnapshot = await ports.readPersonalState();
    const setup = setupReadiness(savedSnapshot);
    const recorded = await recordEditChanges(
      context,
      result.changes,
      input.summary,
    );
    context.ports.publishWorkspaceUpdate();
    if (recorded.receiptIds.length === 0) {
      return {
        summary: "Nothing changed: the profile already says that.",
        status: "done",
        data: { setup },
      };
    }
    // A finished turn shows this summary as the reply, so it states what the
    // records now say, never the call's own description of its intent: a
    // request can name a field its operations left out.
    return {
      canFinish: result.invalidatedApprovedResumeJobIds.length === 0,
      summary: `Saved ${savedValues(recorded.parts) || recorded.fields.join(", ")}.${
        result.invalidatedApprovedResumeJobIds.length > 0
          ? ` This cleared approval on ${plural(result.invalidatedApprovedResumeJobIds.length, "resume")}; those resumes are being written again from the new facts, and Apply takes them once they are ready.`
          : ""
      }`,
      data: {
        receiptId: recorded.receiptIds[0],
        changedFields: recorded.fields,
        savedIdentity: basics(savedSnapshot.profile),
        savedLanguages: savedSnapshot.profile.spokenLanguages,
        savedSearchPreferences: preferences(savedSnapshot.searchPreferences),
        invalidatedApprovedResumeJobIds: result.invalidatedApprovedResumeJobIds,
        setup,
      },
      parts: recorded.parts,
    };
  },
});

export const undoChangeTool = defineTool({
  name: "undo_change",
  group: "profile",
  description:
    "Undoes one earlier assistant change (profile, preferences, job sites, job moves, settings, tracker, resume or saved answers) directly without loading other tools. Pass receiptId, or omit receiptId to undo the latest undoable change in this conversation. Later edits are kept; fields changed again since are named and left alone.",
  parameters: json.object({
    receiptId: json.string(
      "Receipt id from context or an earlier change; omit to undo the latest reversible change in this conversation.",
    ),
  }),
  input: z.object({ receiptId: Id.optional() }),
  label: () => "Undoing a change",
  effect: "local_write",
  async execute(input, context) {
    const reversibleReceipts = async () =>
      (await context.session.listReceipts())
        .filter(
          (entry) =>
            entry.status === "applied" || entry.status === "partially_undone",
        )
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    const receipt = input.receiptId
      ? await context.session.getReceipt(input.receiptId)
      : (await reversibleReceipts())[0] ?? null;
    if (!receipt) {
      if (!input.receiptId) {
        throw new AssistantToolError(
          "not_found",
          "There is no earlier undoable change in this conversation.",
        );
      }
      const recentReceipts = (await reversibleReceipts())
        .slice(0, 8)
        .map((entry) => ({
          receiptId: entry.id,
          summary: entry.summary,
          status: entry.status,
          createdAt: entry.createdAt,
        }));
      throw new AssistantToolError(
        "not_found",
        recentReceipts.length > 0
          ? "No change with that receipt id in this conversation. Choose one of recentReceipts."
          : "No change with that receipt id in this conversation.",
        recentReceipts.length > 0 ? { recentReceipts } : undefined,
      );
    }
    context.session.assertCurrent();
    const outcome = await undoReceipt(context, receipt.id);
    return {
      canFinish: outcome.receipt.status === "undone",
      summary: outcome.message,
      data: { receiptId: receipt.id, status: outcome.receipt.status },
    };
  },
});

/**
 * Undo of one receipt, shared by the tool and the Undo button. Profile,
 * preference and settings entries are routed to their own stores.
 */
export async function undoReceipt(
  context: Pick<AssistantToolContext, "service" | "session" | "ports">,
  receiptId: string,
): Promise<{
  receipt: AssistantChangeReceipt;
  message: string;
}> {
  const { service, session } = context;
  const receipt = await session.getReceipt(receiptId);
  if (!receipt)
    throw new AssistantToolError("not_found", "That change is gone.");
  if (receipt.status === "undone") {
    return { receipt, message: "That change was already undone." };
  }
  const strip = (target: string) =>
    receipt.entries
      .filter((entry) => entry.path[0] === target)
      .map((entry) => ({ ...entry, path: entry.path.slice(1) }));
  // Old triage receipts belong to the retired job tools; job moves made
  // through the store commands carry app_command receipts.
  if (receipt.target === "job_triage") {
    return {
      receipt,
      message: "That job move can no longer be undone here.",
    };
  }
  const undone: string[] = [];
  const conflicts: string[] = [];
  if (receipt.target === "app_command") {
    const undo = receipt.undoCommand;
    const command = context.ports.commands?.find(
      (tool) => tool.name === undo?.name,
    );
    if (!undo || !command || command.effect !== "local_write")
      throw new AssistantToolError(
        "not_found",
        "That Undo command is unavailable.",
      );
    session.assertCurrent();
    try {
      if (
        undo.name === "undo_resume_change" ||
        undo.name === "undo_resume_level"
      )
        guardResumeEditor(Number(undo.input.jobId), { session });
      const result = await command.execute(
        command.input.parse(undo.input),
        context,
      );
      if (undo.expectedCount !== undefined) {
        const outcome = z
          .union([
            z.object({ moved: z.number() }),
            z.object({ changed: z.number() }),
          ])
          .parse(result.data);
        const changed = "moved" in outcome ? outcome.moved : outcome.changed;
        const siteInsertEntries =
          undo.name === "undo_site_change" &&
          receipt.entries.length > 0 &&
          receipt.entries.every(
            (entry) =>
              entry.kind === "insert" &&
              entry.path[0] === "sites" &&
              Number.isInteger(Number(entry.path[1])),
          )
            ? receipt.entries
            : null;
        if (siteInsertEntries && changed < undo.expectedCount) {
          // Distinguishes sites already removed individually from sites whose
          // user-owned fields were edited since adding (real conflicts).
          for (const entry of siteInsertEntries) {
            const siteId = Number(entry.path[1]);
            const label = entry.label ?? `Site ${siteId}`;
            const existing = await context.ports.readCommand("get_site", {
              id: siteId,
            });
            if (existing) conflicts.push(label);
            else undone.push(label);
          }
        } else {
          if (changed > 0) undone.push(...receipt.fieldLabels);
          if (changed < undo.expectedCount)
            conflicts.push(...receipt.fieldLabels);
        }
      } else undone.push(...receipt.fieldLabels);
    } catch (error) {
      if (error instanceof AssistantToolError && error.kind === "conflict")
        return { receipt, message: error.message };
      if (error instanceof Error && /changed since/iu.test(error.message))
        conflicts.push(...receipt.fieldLabels);
      else throw error;
    }
  } else {
    const profileEntries = strip("profile");
    const preferenceEntries = strip("search_preferences");
    const settingsEntries = strip("settings");
    if (profileEntries.length > 0 || preferenceEntries.length > 0) {
      const result = await service.undoAssistantProfileChange({
        profileEntries,
        searchPreferencesEntries: preferenceEntries,
        reason: `Undid assistant change: ${receipt.summary}`,
      });
      undone.push(...result.undoneLabels);
      conflicts.push(...result.conflictLabels);
    }
    if (settingsEntries.length > 0) {
      const result = await service.undoAssistantSettingsChange({
        entries: settingsEntries,
      });
      undone.push(...result.undoneLabels);
      conflicts.push(...result.conflictLabels);
    }
  }
  const status =
    conflicts.length === 0
      ? ("undone" as const)
      : undone.length === 0
        ? receipt.status
        : ("partially_undone" as const);
  const next = {
    ...receipt,
    status,
    undoneAt: status === "applied" ? receipt.undoneAt : session.now(),
    undoConflicts: [...new Set(conflicts)].slice(0, 60),
  };
  await session.saveReceipt(next);
  context.ports.publishWorkspaceUpdate();
  const conflictText =
    conflicts.length > 0
      ? ` ${[...new Set(conflicts)].join(", ")} ${conflicts.length === 1 ? "was" : "were"} changed again since, so ${conflicts.length === 1 ? "it was" : "they were"} left as ${conflicts.length === 1 ? "it is" : "they are"}.`
      : "";
  const message =
    undone.length > 0
      ? `Undid "${receipt.summary.replace(/\.$/u, "")}".${conflictText}`
      : `Nothing was undone.${conflictText}`;
  return { receipt: next, message };
}

export const reviewImportSuggestionsTool = defineTool({
  name: "resolve_import_suggestion",
  group: "profile",
  description:
    "Acts on one suggestion left by a resume import (from read_profile section review): confirm keeps the proposed value, dismiss drops it, clear_value empties the field.",
  parameters: json.object(
    {
      reviewItemId: json.string(),
      action: json.enumOf(["confirm", "dismiss", "clear_value"]),
    },
    ["reviewItemId", "action"],
  ),
  input: z.object({
    reviewItemId: Id,
    action: ProfileSetupReviewActionSchema,
  }),
  label: () => "Resolving an import suggestion",
  effect: "local_write",
  async execute(input, { service, session, ports }) {
    session.assertCurrent();
    await service.applyProfileSetupReviewAction(
      input.reviewItemId,
      input.action,
    );
    ports.publishWorkspaceUpdate();
    return {
      summary: `Suggestion ${input.action === "confirm" ? "kept" : input.action === "dismiss" ? "dismissed" : "cleared"}.`,
    };
  },
});

export const listDocumentsTool = defineTool({
  name: "list_documents",
  group: "files",
  description:
    "Lists the person's files (resumes, cover letters, portfolios, transcripts) with ids. Refer to files only by these ids, never by path. original_resume is the imported resume (what Original sends); approved_resume_<jobId> is the approved resume for that one job. Follow nextRead until null to see all files; omittedCount counts the remaining tail. Files the person attached in this chat or added under Documents are used by applications: when Job Finder fills a form, it uploads the matching file (portfolio, transcript, cover letter, other) to that form's file field, so no extra step is needed to use them.",
  parameters: json.object({
    offset: json.number("Zero-based file offset, from nextRead; default 0."),
    limit: json.number("Files per page, 1 to 60; default 60."),
  }),
  input: z.object({
    offset: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(60).optional(),
  }),
  label: () => "Listing your files",
  effect: "read",
  async execute(input, { ports }) {
    const documents = await ports.listDocuments();
    const offset = input.offset ?? 0;
    const limit = input.limit ?? 60;
    const page = documents.slice(offset, offset + limit);
    const next = Math.min(documents.length, offset + page.length);
    const omittedCount = Math.max(0, documents.length - next);
    return {
      summary: `Showing ${page.length} of ${plural(documents.length, "file")}; ${omittedCount} more. Applications upload the matching one to a form's file field (portfolio, transcript, cover letter), so these can be used for an application without any other step.`,
      data: {
        offset,
        total: documents.length,
        omittedCount,
        nextRead: omittedCount ? { offset: next, limit } : null,
        documents: page.map((document) => ({
          id: document.id,
          kind: document.kind,
          name: document.originalName,
          bytes: document.byteSize,
          addedAt: document.createdAt,
          ...(document.forJob
            ? {
                forJob: `${document.forJob.title} at ${document.forJob.company} (job ${document.forJob.jobId}); only for that job`,
              }
            : {}),
        })),
      },
    };
  },
});

export const readDocumentTool = defineTool({
  name: "read_document",
  group: "files",
  description:
    "Reads the text of one of the person's files by id in character-offset pages. Follow nextRead until null to read the rest; omittedCount counts the remaining tail. Resume import supports PDF, DOCX, TXT and Markdown. Image-only PDFs lack embedded text. Check for OCR text or visual evidence in read_profile section review. Extraction can fail. Standalone PNG/JPG images are not supported resume imports; recommend a text-based file, pasted text or manual entry when unreadable.",
  parameters: json.object(
    {
      documentId: json.string(),
      offset: json.number(
        "Zero-based character offset from nextRead; default 0.",
      ),
      length: json.number("Characters per read, 1 to 12000; default 12000."),
    },
    ["documentId"],
  ),
  input: z.object({
    documentId: Id,
    offset: z.number().int().min(0).optional(),
    length: z.number().int().min(1).max(12000).optional(),
  }),
  label: () => "Reading a file",
  effect: "read",
  async execute(input, { ports }) {
    const text = await ports.readDocumentText(input.documentId);
    if (text === null) {
      throw new AssistantToolError(
        "not_found",
        "That file has no readable text. For an imported scanned PDF, inspect read_profile section review for extracted values and visual evidence. Resume import supports PDF, DOCX, TXT and Markdown; standalone PNG/JPG images are unsupported. If no usable extraction exists, use a supported file or pasted text.",
      );
    }
    const offset = input.offset ?? 0;
    const length = input.length ?? 12_000;
    const content = text.slice(offset, offset + length);
    const next = Math.min(text.length, offset + content.length);
    const omittedCount = Math.max(0, text.length - next);
    return {
      summary: `Read ${content.length} of ${text.length} characters; ${omittedCount} remain.`,
      data: {
        text: content,
        offset,
        totalCharacters: text.length,
        omittedCount,
        truncated: omittedCount > 0,
        nextRead: omittedCount
          ? { documentId: input.documentId, offset: next, length }
          : null,
      },
    };
  },
});

export const importResumeTool = defineTool({
  name: "import_resume",
  group: "files",
  description:
    "Imports a PDF, DOCX, TXT or Markdown file by id as the person's resume: usable details fill the profile, with suggestions left for review. Image-only PDFs lack embedded text. OCR or visual extraction may help, but success is not guaranteed. Check the result before claiming anything was extracted. Standalone PNG/JPG images are unsupported resume imports. Empty or unsupported imports need a text-based file, pasted text or manual entry. Only when the person asks to use the file for their profile.",
  parameters: json.object({ documentId: json.string() }, ["documentId"]),
  input: z.object({ documentId: Id }),
  label: () => "Importing the resume into your profile",
  effect: "local_write",
  async execute(input, { ports, service, session }) {
    session.assertCurrent();
    const before = await service.getResumeImportState();
    const existingRunIds = new Set(
      before.resumeImportRuns.map((run) => run.id),
    );
    await ports.importResumeDocument(input.documentId, {
      signal: session.signal,
    });
    session.assertCurrent();
    const [snapshot, imported] = await Promise.all([
      ports.readPersonalState(),
      service.getResumeImportState(),
    ]);
    const matchingRun = imported.resumeImportRuns
      .filter(
        (run) =>
          !existingRunIds.has(run.id) &&
          run.sourceResumeId === snapshot.profile.baseResume.id,
      )
      .sort((left, right) => right.startedAt.localeCompare(left.startedAt))[0];
    const candidates = imported.resumeImportFieldCandidates.filter(
      (candidate) => candidate.runId === matchingRun?.id,
    );
    const saved = candidates.filter(
      (candidate) => candidate.resolution === "auto_applied",
    ).length;
    const review = candidates.filter(
      (candidate) => candidate.resolution === "needs_review",
    ).length;
    ports.publishWorkspaceUpdate();
    const terminal =
      matchingRun &&
      !imported.activeVisionRunIds.includes(matchingRun.id) &&
      (matchingRun.status === "applied" ||
        matchingRun.status === "review_ready");
    if (!terminal || saved + review === 0) {
      return {
        summary:
          "The file was saved, but this import produced no usable new profile details. Existing profile facts were kept. Do not say the profile was filled from this file; offer a PDF, DOCX or TXT file or pasted text.",
        data: { runId: matchingRun?.id ?? null, outcome: "no_usable_details" },
      };
    }
    return {
      summary: `The resume import finished: ${plural(saved, "detail")} saved and ${plural(review, "suggestion")} left for review. Read the profile before describing what was filled or resolving those suggestions.`,
      data: {
        runId: matchingRun.id,
        outcome: "completed",
        savedDetailCount: saved,
        reviewSuggestionCount: review,
        savedIdentity: basics(snapshot.profile),
        savedCollections: {
          experiences: snapshot.profile.experiences.filter(
            (entry) => !entry.isDraft,
          ).length,
          education: snapshot.profile.education.filter(
            (entry) => !entry.isDraft,
          ).length,
          skills: snapshot.profile.skills.length,
          links: snapshot.profile.links.filter((entry) => !entry.isDraft)
            .length,
          spokenLanguages: snapshot.profile.spokenLanguages,
        },
        completenessNote:
          "These are stored facts. Compare the supplied document with read_profile, add any missing languages or other supported records with edit_profile, and read back before claiming all details were imported.",
      },
    };
  },
});

export const profileTools = [
  readProfileTool,
  editProfileTool,
  finishProfileSetupTool,
  undoChangeTool,
  reviewImportSuggestionsTool,
];

export const fileTools = [
  listDocumentsTool,
  readDocumentTool,
  importResumeTool,
];
