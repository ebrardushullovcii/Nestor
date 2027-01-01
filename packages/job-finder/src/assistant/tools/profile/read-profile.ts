import type { AssistantPersonalState } from "../../session-state/store-reads";
import type {
  AssistantToolContext,
  AssistantTurnSession,
} from "../../turns/tool-kit";
import {
  setupReadiness,
  basics,
  experience,
  background,
  preferences,
} from "./profile-read-sections";
import {
  importCandidateEvidence,
  timelineRepairProposalForModel,
  paginateProfileReview,
} from "./profile-review-evidence";
import {
  isResumeImportRunInProgress,
  type ResumeTimelineRepairProposal,
} from "@nestor/contracts";
import { z } from "zod";
import { defaultResumeLevelLabel } from "../../prompt";
import { argText, defineTool, json } from "../../turns/tool-kit";
import { readAssistantWorkState } from "../../run-progress/work-state";
import { plural } from "../job-and-tool-display";

/**
 * The long editing rules from the old Profile chat, returned with the first
 * profile read in a conversation instead of sitting in every system prompt.
 */
const PROFILE_EDITING_RULES = [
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

const SECTIONS = [
  "applications",
  "basics",
  "experience",
  "background",
  "preferences",
  "review",
  "all",
] as const;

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
    const { profile } = snapshot;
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
      latestTimelineProposals = readImportReview({
        snapshot,
        importState,
        pendingReview,
        section: input.section,
        data,
        work,
      });
    }
    const forApplications = input.section === "applications";
    addProfileSections(data, {
      section: input.section,
      snapshot,
      latestTimelineProposals,
      forApplications,
    });
    addUnsavedProfileFields(data, input.section, session.context?.editor);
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

function readImportReview({
  snapshot,
  importState,
  pendingReview,
  section,
  data,
  work,
}: {
  snapshot: AssistantPersonalState;
  importState: Awaited<
    ReturnType<AssistantToolContext["service"]["getResumeImportState"]>
  >;
  pendingReview: AssistantPersonalState["profileSetupState"]["reviewItems"];
  section: (typeof SECTIONS)[number];
  data: Record<string, unknown>;
  work: ReturnType<typeof readAssistantWorkState>;
}): readonly ResumeTimelineRepairProposal[] {
  const currentRun =
    snapshot.latestResumeImportRun ??
    [...importState.resumeImportRuns].sort((left, right) =>
      right.startedAt.localeCompare(left.startedAt),
    )[0];
  const latestTimelineProposals = currentRun?.timelineRepairProposals ?? [];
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
    (item) => item.sourceRunId === null || item.sourceRunId === currentRun?.id,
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
  if (section === "all") {
    data.reviewItems = [];
    data.importCandidates = [];
    data.nextRead = { section: "review", reviewOffset: 0, importOffset: 0 };
  }

  return latestTimelineProposals;
}
function addProfileSections(
  data: Record<string, unknown>,
  {
    section,
    snapshot,
    latestTimelineProposals,
    forApplications,
  }: {
    section: (typeof SECTIONS)[number];
    snapshot: AssistantPersonalState;
    latestTimelineProposals: readonly ResumeTimelineRepairProposal[];
    forApplications: boolean;
  },
) {
  const { profile, searchPreferences } = snapshot;
  const combined = section === "all" || forApplications;
  if (section === "basics" || combined) data.basics = basics(profile);
  if (section === "experience" || combined)
    data.experience = experience(profile);
  if (
    (section === "experience" || section === "review" || section === "all") &&
    latestTimelineProposals.length > 0
  ) {
    data.timelineRepairProposals = latestTimelineProposals.map(
      timelineRepairProposalForModel,
    );
    data.timelineRepairGuidance =
      "Use action_apply_resume_timeline_repair_action with runId, proposalId and action (accept, reject or undo). deterministic_normalization proposals are reversible evidence-preserving repairs. review_only proposals (such as ambiguous_dates, overlapping_dates, timeline_gap, missing_employer, missing_title) preserve source values without guessing; leave ambiguous or uncertain dates for the person to confirm rather than inventing dates.";
  }
  if (section === "background" || combined)
    data.background = background(profile);
  if (section === "preferences" || combined) {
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
}

function addUnsavedProfileFields(
  data: Record<string, unknown>,
  section: (typeof SECTIONS)[number],
  editor: NonNullable<AssistantTurnSession["context"]>["editor"] | undefined,
) {
  if (editor?.editor === "profile" && editor.dirtyFields.length > 0) {
    data.unsavedInEditor = {
      fields: editor.dirtyFields,
      ...(section === "review" ? {} : { values: editor.unsavedValues }),
      note: "The person has edited these fields on screen without saving. Treat the on-screen values as what they see; do not overwrite these fields unless they ask you to.",
    };
  }
}
