import { isDeepStrictEqual } from "node:util";
import {
  AgentTaskNonRetryableProviderError,
  runAgentTask,
  type AgentTaskModel,
  type AgentTaskTool,
  type AgentTaskToolContext,
} from "@nestor/agent-runtime";
import {
  formatProofBankForModel,
  ProfileCopilotPatchGroupSchema,
  withoutLegacyApprovalSettings,
  ProfileCopilotPatchOperationSchema,
  ProfileCompensationPreferencePatchFieldsSchema,
  ProfileCoreListPatchFieldsSchema,
  ProfileIdentityPatchFieldsSchema,
  ProfileProfessionalSummaryPatchFieldsSchema,
  ProfileSearchPreferencesPatchFieldsSchema,
  ProfileWorkEligibilityPatchFieldsSchema,
  ProfileCopilotReplySchema,
  resolveProofBankProvenance,
  ResumeDraftPatchSchema,
  ResumeImportFieldCandidateDraftSchema,
  toModelProofBankProvenance,
  type AgentTaskValidationIssue,
  type CandidateProfile,
  type ProfileCopilotPatchGroup,
  type ProfileCopilotPatchOperation,
  type ProfileCopilotReply,
  type ResumeDraftPatch,
  type ResumeImportFieldCandidateDraft,
  type ToolCall,
} from "@nestor/contracts";
import { z } from "zod";
import { buildResumeImportStageInstructions } from "./openai-compatible-resume-import";

import {
  ResumeAssistantReplySchema,
  ResumeProposalValidationError,
  ResumeRevisionSchema,
  TailoredResumeDraftSchema,
  type AgentCapableJobFinderAiClient,
  type ResumeAssistantReply,
  type CreateResumeDraftInput,
  type ReviseCandidateProfileInput,
  type ReviseResumeDraftInput,
  type TailoredResumeDraft,
  type ExtractResumeImportStageTransportInput,
  describeProfileAssistantBehavior,
  PROFILE_RESUME_APPROACH_VOCABULARY,
} from "./shared";
import { completeTailoredResumeDraft } from "./openai-compatible-shared";
import { buildResumeTemplateLayoutFacts } from "./resume-writer-layout";
import {
  buildDraftTimelineFacts,
  buildGroundedResumeRewriteModelPayload,
  describeAggressiveResumeEditPolicy,
  parseEvidenceLinkedText,
} from "./resume-generation-grounding";
import { compactOpenAiCompatibleUserPayload } from "./openai-compatible-request-compaction";
import { modelConversationKeys } from "./model-request-identity";
import type { ModelReasoningTask } from "./openai-compatible-transport";
import {
  ResumeImportStageExtractionResultSchema,
  resumeImportTargetSectionsByStage,
  sanitizeStageCandidates,
  type ResumeImportStageExtractionResult,
} from "./resume-import";

const EmptyInputSchema = z.object({});
/** The same non-empty prose shapes that parseEvidenceLinkedText reads. */
const resumeProseParameters = {
  anyOf: [
    { type: "string", minLength: 1, pattern: "\\S" },
    {
      type: "object",
      additionalProperties: true,
      required: ["text"],
      properties: {
        text: { type: "string", minLength: 1, pattern: "\\S" },
        evidenceRefs: {
          type: "array",
          description:
            "Exact groundingEvidence.items IDs backing this line, including experience:<id>:role and profile:yearsExperience for any duration or timeline basis.",
          items: { type: "string", minLength: 1, pattern: "\\S" },
        },
        jobRef: {
          type: "string",
          description:
            "Specific targetJob priority addressed (responsibilities:0, minimumQualifications:0, preferredQualifications:0, keySkills:0, description, or summary).",
        },
        inferred: {
          type: "boolean",
          description:
            "Set true when this line proposes anything beyond explicitly recorded Profile facts (such as an adjacent skill, responsibility, or proposed duration).",
        },
        assumption: {
          type: "string",
          description:
            "When inferred is true, state BOTH the exact changed/added claim and the specific recorded Profile fact or dated role timeline supporting it.",
        },
      },
    },
  ],
};
const resumeEntryProseParameters = {
  type: "object",
  additionalProperties: true,
  anyOf: [
    ...["summary", "outcome"].map((field) => ({
      required: [field],
      properties: { [field]: resumeProseParameters },
    })),
    {
      required: ["bullets"],
      properties: {
        bullets: { type: "array", items: {}, contains: resumeProseParameters },
      },
    },
  ],
};
const ContentInputSchema = z.object({ content: z.string().trim().min(1) });
const ResumePatchInputSchema = z.object({ patch: ResumeDraftPatchSchema });
const ResumeSectionTextInputSchema = z.object({
  sectionId: z.string().trim().min(1),
  newText: z.string().trim().min(1),
});
const ResumeBulletTextInputSchema = z.object({
  sectionId: z.string().trim().min(1),
  entryId: z.string().trim().min(1).nullish(),
  bulletId: z.string().trim().min(1),
  newText: z.string().trim().min(1),
});
const ResumeBulletIncludedInputSchema = z.object({
  sectionId: z.string().trim().min(1),
  bulletId: z.string().trim().min(1),
  included: z.boolean(),
});
const ResumeGenerationProposalInputSchema = z.object({
  proposal: z.preprocess(
    (value: unknown) => {
      if (typeof value !== "string") return value;
      // Some providers serialize this nested object as JSON inside a string.
      // They can also repeat its closing brace. Accept only a complete object,
      // then run the same grounding checks; never remove fields or invent text.
      let encoded = value.trim();
      if (!encoded.startsWith("{")) return value;
      for (;;) {
        try {
          return JSON.parse(encoded) as unknown;
        } catch {
          if (!encoded.endsWith("}")) return value;
          encoded = encoded.slice(0, -1).trimEnd();
        }
      }
    },
    z.record(z.string(), z.unknown()),
  ),
  templateId: z.string().trim().min(1).optional(),
  reasonForRevision: z.string().trim().min(1).optional(),
});
const ResumeImportCandidateSetInputSchema = z.object({
  candidates: z.array(ResumeImportFieldCandidateDraftSchema),
  notes: z.array(z.string().trim().min(1)).default([]),
});

type ResumeImportCandidateSet = z.infer<
  typeof ResumeImportCandidateSetInputSchema
>;

/**
 * A save revises the candidates it names and keeps the rest. Each save used
 * to replace the whole set, so a model that re-recorded one field (a region,
 * say) wiped the name, email and phone it had recorded a turn earlier, and
 * the import finished with an empty Basics section.
 */
export function mergeImportCandidateSets(
  previous: ResumeImportCandidateSet,
  next: ResumeImportCandidateSet,
): ResumeImportCandidateSet {
  const targetOf = (
    candidate: ResumeImportCandidateSet["candidates"][number],
  ) =>
    [
      candidate.target.section,
      candidate.target.key,
      candidate.target.recordId ?? "",
    ].join("\u0000");
  const revised = new Set(next.candidates.map(targetOf));
  return {
    candidates: [
      ...previous.candidates.filter(
        (candidate) => !revised.has(targetOf(candidate)),
      ),
      ...next.candidates,
    ],
    notes: [...new Set([...previous.notes, ...next.notes])],
  };
}

/**
 * What each patch operation must carry to be appliable. The patch schema
 * leaves the target ids nullable because different operations need different
 * ones; a model that omits the bullet id used to sail through the schema and
 * fail at apply time with a message the user saw verbatim. Rejecting it here
 * hands the model an exact repair instead.
 */
function describeMissingPatchFields(patch: ResumeDraftPatch): string | null {
  const needs = (fields: Array<keyof ResumeDraftPatch>): string | null => {
    const missing = fields.filter((field) => {
      const value = patch[field];
      return value === null || value === undefined || value === "";
    });
    return missing.length > 0
      ? `Invalid patch: ${patch.operation} requires ${missing.join(", ")}. Read the draft with read_resume_context to find the exact ids.`
      : null;
  };
  switch (patch.operation) {
    case "update_bullet":
      return needs(["targetBulletId", "newText"]);
    case "insert_bullet":
      return needs(["newText"]);
    case "remove_bullet":
    case "move_bullet":
      return needs(["targetBulletId"]);
    case "replace_entry_summary":
      return needs(["targetEntryId", "newText"]);
    case "replace_section_text":
      return needs(["newText"]);
    default:
      return null;
  }
}

function profileOperationInputSchema<T extends z.ZodTypeAny>(fields: T) {
  return z.object({
    summary: z.string().trim().min(1),
    fields,
  });
}

const IdentityFieldsInputSchema = profileOperationInputSchema(
  ProfileIdentityPatchFieldsSchema,
);
const ProfessionalSummaryFieldsInputSchema = profileOperationInputSchema(
  ProfileProfessionalSummaryPatchFieldsSchema,
);
const ProfileListFieldsInputSchema = profileOperationInputSchema(
  ProfileCoreListPatchFieldsSchema,
);
const SearchPreferenceFieldsInputSchema = profileOperationInputSchema(
  ProfileSearchPreferencesPatchFieldsSchema,
);
const CompensationFieldsInputSchema = profileOperationInputSchema(
  ProfileCompensationPreferencePatchFieldsSchema,
);
const WorkEligibilityFieldsInputSchema = profileOperationInputSchema(
  ProfileWorkEligibilityPatchFieldsSchema,
);
const ResumeApproachInputSchema = z.object({
  summary: z.string().trim().min(1),
  approach: z.enum([
    "original_resume",
    "conservative",
    "balanced",
    "aggressive",
  ]),
});
const ProfileOperationsInputSchema = z
  .object({
    summary: z.string().trim().min(1),
    operations: z.array(ProfileCopilotPatchOperationSchema).min(1),
  })
  .superRefine((value, context) => {
    for (const [index, operation] of value.operations.entries()) {
      let hasCreationIdentity = true;
      switch (operation.operation) {
        case "upsert_experience_record":
          // A new role needs both: an update sent without its card id and
          // with only a title used to become a second, employer-less card
          // (splitting "Acme" left the old card untouched and a stray
          // "Backend Engineer" beside it).
          hasCreationIdentity = Boolean(
            operation.record.title && operation.record.companyName,
          );
          break;
        case "upsert_education_record":
          hasCreationIdentity = Boolean(
            operation.record.schoolName || operation.record.degree,
          );
          break;
        case "upsert_certification_record":
          hasCreationIdentity = Boolean(operation.record.name);
          break;
        case "upsert_link_record":
          hasCreationIdentity = Boolean(
            operation.record.label || operation.record.url,
          );
          break;
        default:
          continue;
      }
      if (operation.record.id === null && !hasCreationIdentity) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["operations", index, "record", "id"],
          message:
            operation.operation === "upsert_experience_record"
              ? "An update to an existing work-history card must include that card's id from read_profile_context. A new work-history card must include both companyName and title (use 'Self-employed' when the person worked for themselves)."
              : "An update to an existing card must include that card's id. A new card must include identifying details.",
        });
      }
    }
  });

function jsonObject(
  properties: Record<string, unknown>,
  required: string[] = [],
) {
  return {
    type: "object",
    additionalProperties: false,
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
}

function jsonSafe(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

function canonicalizeStableJson(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    try {
      return value.map((entry) => canonicalizeStableJson(entry, seen));
    } finally {
      seen.delete(value);
    }
  }
  if (value && typeof value === "object") {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    try {
      const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, canonicalizeStableJson(entry, seen)]);
      return Object.fromEntries(entries);
    } finally {
      seen.delete(value);
    }
  }
  return value;
}

const OPENING_PREFIX_MAX_WAIT_MS = 10_000;
type PrefixWarmWave = { ready: Promise<void>; active: number };
const openingPrefixWaves = new WeakMap<object, Map<string, PrefixWarmWave>>();

/**
 * Gives the provider one completed opening turn to populate its prompt cache
 * before parallel sibling tasks with the same shared prefix fan out. Applied
 * only on turn 1 (opening `[system, user]`), emits `provider_wait` while
 * queued so `runModelTurn` never triggers a false idle timeout, and bounds the
 * wait so a retrying or slow lead never stalls followers indefinitely.
 */
async function withWarmOpeningPrefix<T>(
  client: object,
  key: string,
  options: {
    signal?: AbortSignal | undefined;
    onStreamEvent?: Parameters<AgentTaskModel["chat"]>[0]["onStreamEvent"];
    maxWaitMs?: number | undefined;
  },
  send: () => Promise<T>,
): Promise<T> {
  const { signal, onStreamEvent } = options;
  signal?.throwIfAborted();
  let waves = openingPrefixWaves.get(client);
  if (!waves) {
    waves = new Map();
    openingPrefixWaves.set(client, waves);
  }
  const first = waves.get(key);
  let release: (() => void) | undefined;
  const wave = first ?? {
    ready: new Promise<void>((resolve) => {
      release = resolve;
    }),
    active: 0,
  };
  if (!first) waves.set(key, wave);
  wave.active += 1;
  try {
    if (first) {
      const waitMs = options.maxWaitMs ?? OPENING_PREFIX_MAX_WAIT_MS;
      onStreamEvent?.({ type: "provider_wait", delayMs: waitMs });
      let waitTimer: ReturnType<typeof setTimeout> | undefined;
      let onAbort: (() => void) | undefined;
      try {
        const racers: Array<Promise<void>> = [
          wave.ready,
          new Promise<void>((resolve) => {
            waitTimer = setTimeout(resolve, waitMs);
            waitTimer.unref?.();
          }),
        ];
        if (signal) {
          racers.push(
            new Promise<never>((_resolve, reject) => {
              onAbort = () =>
                reject(
                  signal.reason instanceof Error
                    ? signal.reason
                    : new DOMException("Aborted", "AbortError"),
                );
              signal.addEventListener("abort", onAbort, { once: true });
            }),
          );
        }
        await Promise.race(racers);
      } finally {
        if (waitTimer) clearTimeout(waitTimer);
        if (onAbort && signal) signal.removeEventListener("abort", onAbort);
      }
      signal?.throwIfAborted();
      onStreamEvent?.({ type: "attempt_started", attempt: 0 });
      return await send();
    }
    return await send();
  } finally {
    release?.();
    if (--wave.active === 0) waves.delete(key);
  }
}

function clientContextWindowTokens(
  client: AgentCapableJobFinderAiClient,
): number | null {
  const tokens = client.getStatus().modelContextWindowTokens;
  return typeof tokens === "number" && Number.isFinite(tokens) && tokens > 0
    ? tokens
    : null;
}

function createModelAdapter(
  client: AgentCapableJobFinderAiClient,
  conversationKey?: string,
  options?: {
    contentToToolCalls?: (content: string) => ToolCall[] | null;
    preventRuntimeRetries?: boolean;
    reasoningTask?: ModelReasoningTask;
    stableSystem?: string;
    stableLead?: string;
    stableLeadEnd?: string;
    warmOpeningPrefix?: boolean;
  },
): AgentTaskModel {
  const status = client.getStatus();
  return {
    model: status.model,
    reasoningEffort: null,
    async chat(input) {
      try {
        const send = () =>
          client.chatWithTools(
            input.messages.map((message) => {
              if (message.role === "tool") {
                return {
                  role: "tool" as const,
                  toolCallId: message.toolCallId ?? "missing_tool_call_id",
                  content: message.content,
                };
              }
              if (message.role === "assistant") {
                return {
                  role: "assistant" as const,
                  content: message.content,
                  ...(message.toolCalls
                    ? { toolCalls: message.toolCalls }
                    : {}),
                  ...(message.continuation
                    ? { continuation: message.continuation }
                    : {}),
                };
              }
              return { role: message.role, content: message.content };
            }),
            [...input.tools],
            {
              ...(input.signal ? { signal: input.signal } : {}),
              ...(input.onStreamEvent
                ? { onStreamEvent: input.onStreamEvent }
                : {}),
              ...(conversationKey ? { conversationKey } : {}),
              ...(options?.stableSystem
                ? { stableSystem: options.stableSystem }
                : {}),
              ...(options?.stableLead
                ? { stableLead: options.stableLead }
                : {}),
              ...(options?.stableLeadEnd
                ? { stableLeadEnd: options.stableLeadEnd }
                : {}),
              ...(options?.reasoningTask
                ? { reasoningTask: options.reasoningTask }
                : {}),
            },
          );
        const isOpeningTurn =
          options?.warmOpeningPrefix === true &&
          input.messages.length === 2 &&
          input.messages[0]?.role === "system" &&
          input.messages[1]?.role === "user";
        const response = isOpeningTurn
          ? await withWarmOpeningPrefix(
              client,
              JSON.stringify([
                conversationKey ?? "",
                options?.stableSystem ?? input.messages[0]?.content ?? "",
                options?.stableLead ?? "",
              ]),
              {
                signal: input.signal,
                onStreamEvent: input.onStreamEvent,
              },
              send,
            )
          : await send();
        if (
          (!response.toolCalls || response.toolCalls.length === 0) &&
          response.content &&
          options?.contentToToolCalls
        ) {
          const toolCalls = options.contentToToolCalls(response.content);
          // The content became the call; keeping both replays it twice.
          if (toolCalls) return { ...response, content: "", toolCalls };
        }
        return response;
      } catch (error) {
        if (!options?.preventRuntimeRetries) throw error;
        throw new AgentTaskNonRetryableProviderError(
          error instanceof Error ? error.message : "Provider request failed",
          { cause: error },
        );
      }
    },
  };
}

function zodIssues(error: z.ZodError): AgentTaskValidationIssue[] {
  return error.issues.map((issue) => ({
    code: issue.code,
    message: issue.message,
    path: issue.path,
  }));
}

function normalizeBulletText(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.;:!]+$/, "");
}

/**
 * A split that gives the new card the old card's bullets while the old card
 * keeps them shows every bullet twice. A bullet belongs to exactly one card,
 * so a proposal that would put it on a new card and leave it on an existing
 * one goes back to the model to repair, naming the card to update.
 */
export function findBulletsOnTwoCards(
  profile: CandidateProfile,
  patchGroups: readonly ProfileCopilotPatchGroup[],
): AgentTaskValidationIssue[] {
  const issues: AgentTaskValidationIssue[] = [];
  patchGroups.forEach((group, groupIndex) => {
    const upserts = group.operations.flatMap((operation, operationIndex) =>
      operation.operation === "upsert_experience_record"
        ? [{ record: operation.record, operationIndex }]
        : [],
    );
    const existingIds = new Set(profile.experiences.map((entry) => entry.id));
    const newCards = upserts.filter(
      ({ record }) => !record.id || !existingIds.has(record.id),
    );
    if (newCards.length === 0) {
      return;
    }
    const removedIds = new Set(
      group.operations.flatMap((operation) =>
        operation.operation === "remove_experience_record"
          ? [operation.recordId]
          : [],
      ),
    );
    const keptCards = profile.experiences
      .filter((entry) => !removedIds.has(entry.id))
      .map((entry) => {
        const update = upserts.find(({ record }) => record.id === entry.id);
        const achievements = Array.isArray(update?.record.achievements)
          ? update.record.achievements
          : entry.achievements;
        const title = update?.record.title ?? entry.title;
        const companyName = update?.record.companyName ?? entry.companyName;
        return {
          id: entry.id,
          label: [title, companyName].filter(Boolean).join(" at "),
          bullets: new Set(achievements.map(normalizeBulletText)),
        };
      });
    for (const { record, operationIndex } of newCards) {
      for (const bullet of record.achievements ?? []) {
        const card = keptCards.find((candidate) =>
          candidate.bullets.has(normalizeBulletText(bullet)),
        );
        if (!card) {
          continue;
        }
        issues.push({
          code: "bullet_on_two_cards",
          message: `"${bullet}" would be on the new card and also stay on ${card.label} (${card.id}). A bullet belongs to exactly one card: in this same proposal, update ${card.id} with its achievements minus the bullets that move to the new card.`,
          path: [
            "patchGroups",
            groupIndex,
            "operations",
            operationIndex,
            "record",
            "achievements",
          ],
        });
      }
    }
  });
  return issues;
}

/**
 * The person as the resume writer needs them beside the evidence list: the
 * records it picks, orders and cites (ids, titles, employers, dates, scopes,
 * education, credentials, languages). Every fact it may write from is in
 * groundingEvidence by id; contact details, links, saved application answers
 * and file metadata are not resume material and stay out.
 */
function withFormattedProofBank(profile: CandidateProfile) {
  return {
    ...profile,
    proofBank: formatProofBankForModel(profile),
  };
}

export function buildWriterProfileOutline(
  profile: CandidateProfile,
  baseResume:
    | { textContentEvidenceRef: string }
    | { textContent: string | null },
) {
  return {
    headline: profile.headline,
    currentLocation: profile.currentLocation,
    yearsExperience: profile.yearsExperience,
    targetRoles: profile.targetRoles,
    baseResume,
    experiences: profile.experiences.map((experience) => ({
      id: experience.id,
      title: experience.title,
      companyName: experience.companyName,
      employmentType: experience.employmentType,
      location: experience.location,
      workMode: experience.workMode,
      startDate: experience.startDate,
      endDate: experience.endDate,
      isCurrent: experience.isCurrent,
      isDraft: experience.isDraft,
      summaryEvidenceRef: experience.summary?.trim()
        ? `experience:${experience.id}:summary`
        : null,
      achievementCount: experience.achievements.length,
      peopleManagementScope: experience.peopleManagementScope,
      ownershipScope: experience.ownershipScope,
    })),
    projects: profile.projects.map((project) => ({
      id: project.id,
      name: project.name,
      role: project.role,
    })),
    ...(profile.proofBank.length > 0
      ? {
          proofBank: resolveProofBankProvenance(profile).map(
            ({ entry, provenance }) => ({
              id: entry.id,
              title: entry.title,
              provenance: toModelProofBankProvenance(provenance),
            }),
          ),
        }
      : {}),
    education: profile.education.map((education) => ({
      id: education.id,
      degree: education.degree,
      fieldOfStudy: education.fieldOfStudy,
      schoolName: education.schoolName,
      location: education.location,
      startDate: education.startDate,
      endDate: education.endDate,
      summary: education.summary,
      isDraft: education.isDraft,
    })),
    certifications: profile.certifications.map((certification) => ({
      id: certification.id,
      name: certification.name,
      issuer: certification.issuer,
      issueDate: certification.issueDate,
      expiryDate: certification.expiryDate,
      isDraft: certification.isDraft,
    })),
    spokenLanguages: profile.spokenLanguages.map((language) => ({
      id: language.id,
      language: language.language,
      proficiency: language.proficiency,
      ...(language.notes ? { notes: language.notes } : {}),
    })),
  };
}

// First-draft prose estimates leave reliable headroom for headings, fixed
// chrome, bullet wrapping, and keep-together page breaks across all templates
// and modes so Pass 1 lands cleanly inside targetPageCount without a 2nd pass.
const RESUME_PROSE_WORDS_BY_PAGE_TARGET = {
  comfortable: { 1: 210, 2: 290 },
  balanced: { 1: 250, 2: 320 },
  compact: { 1: 300, 2: 370 },
} as const;

const RESUME_LINES_PER_PAGE_BY_DENSITY = {
  comfortable: 38,
  balanced: 44,
  compact: 50,
} as const;

const RESUME_MAX_SKILLS_BY_DENSITY = {
  comfortable: { 1: 12, 2: 14 },
  balanced: { 1: 14, 2: 16 },
  compact: { 1: 16, 2: 18 },
} as const;

export function resumeLengthBudget(input: {
  targetPageCount: number;
  density: keyof typeof RESUME_PROSE_WORDS_BY_PAGE_TARGET | undefined;
}) {
  const pages = input.targetPageCount >= 2 ? 2 : 1;
  const density = input.density ?? "balanced";
  const words = RESUME_PROSE_WORDS_BY_PAGE_TARGET[density][pages];
  const linesPerPage = RESUME_LINES_PER_PAGE_BY_DENSITY[density];
  return {
    targetPageCount: pages,
    approximateWords: words,
    approximateBullets: Math.round(words / 22),
    approximateLinesPerPage: linesPerPage,
    approximateTotalLines: pages * linesPerPage,
    ...(pages === 2
      ? { firstDraftTargetLines: Math.floor(pages * linesPerPage * 0.78) }
      : {}),
    targetSummaryWords: { min: 38, max: 62, maxRenderedLines: 4 },
    targetBulletWords: { min: 14, max: 20, maxRenderedLines: 2 },
    approximateMaxSkills: RESUME_MAX_SKILLS_BY_DENSITY[density][pages],
    approximateBulletsPerRole:
      pages === 2
        ? "2-3 for the 2 most relevant recent roles, 1-2 for earlier roles, 0-1 per project (hide or tighten lower-priority projects that would push past 2 pages)"
        : "2-3 for recent primary roles, 1-2 for earlier roles",
  };
}

/**
 * Display fields for translation, with a field whose text is exactly one
 * evidence item's text sent as a reference to it instead of a second copy.
 */
function referenceLanguageFields(
  fields: readonly { id: string; text: string }[] | undefined,
  evidence: readonly { id: string; text: string }[],
) {
  if (!fields) return undefined;
  const evidenceIdByText = new Map<string, string>();
  for (const item of evidence)
    if (!evidenceIdByText.has(item.text))
      evidenceIdByText.set(item.text, item.id);
  const referenced: Array<{ id: string; evidenceRef: string }> = [];
  const literal: Array<{ id: string; text: string }> = [];
  for (const field of fields) {
    const evidenceRef =
      field.text.length >= 40 ? evidenceIdByText.get(field.text) : undefined;
    if (evidenceRef) referenced.push({ id: field.id, evidenceRef });
    else literal.push(field);
  }
  // The base render can rank fields differently per job. Translation targets
  // are addressed by ID, so the prompt can keep a stable order.
  return [
    ...referenced.sort(compareLanguageFieldIds),
    ...literal.sort(compareLanguageFieldIds),
  ];
}

function compareLanguageFieldIds(a: { id: string }, b: { id: string }) {
  return a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
}

function languageFieldChanges(
  opening: CreateResumeDraftInput["languageFields"],
  current: NonNullable<CreateResumeDraftInput["languageFields"]>,
) {
  const openingById = new Map(opening?.map(({ id, text }) => [id, text]));
  const currentIds = new Set(current.map(({ id }) => id));
  const upsert = current.filter(({ id, text }) => openingById.get(id) !== text);
  const removedIds = [...openingById.keys()].filter(
    (id) => !currentIds.has(id),
  );
  return { upsert, removedIds };
}

function referenceLanguageFieldChanges(
  opening: CreateResumeDraftInput["languageFields"],
  current: CreateResumeDraftInput["languageFields"],
  evidence: Parameters<typeof referenceLanguageFields>[1],
) {
  if (!current || opening === current) return undefined;
  const { upsert, removedIds } = languageFieldChanges(opening, current);
  if (!upsert.length && !removedIds.length) return undefined;
  return {
    ...(upsert.length
      ? { upsert: referenceLanguageFields(upsert, evidence) }
      : {}),
    ...(removedIds.length ? { removedIds } : {}),
  };
}

/**
 * The writer owns the content. The same proposal call measures the layout
 * and finishes when it fits. On overflow the writer can revise or keep it.
 */
export async function runResumeGenerationAgentTask(input: {
  client: AgentCapableJobFinderAiClient;
  request: CreateResumeDraftInput;
  substantivePrompt: string;
}): Promise<TailoredResumeDraft> {
  // The template the person chose in Settings is an instruction to the
  // writer, not a suggestion; it can switch only when the person asks.
  const personTemplateId =
    input.request.selectedTemplateId ?? input.request.settings.resumeTemplateId;
  let selectedTemplateId = personTemplateId;
  let hasComposedProposal = false;
  let hasRenderedPreview = false;
  type ToolResult = {
    draft?: Record<string, unknown>;
    value?: unknown;
    summary: string;
    progressMade?: boolean;
    validationIssues?: readonly AgentTaskValidationIssue[];
    finish?: boolean;
  };
  let overflowRenders = 0;
  type RenderedPreview = Awaited<
    ReturnType<NonNullable<typeof input.request.renderPreview>>
  >;
  let lastRenderedPreview: RenderedPreview | null = null;
  let lastRenderResult: ToolResult | null = null;
  let proposalValidationIssues: AgentTaskValidationIssue[] = [];
  let currentLanguageFields = input.request.languageFields;
  let lastComposedProposal:
    | {
        toolCallId: string;
        proposal: Record<string, unknown>;
      }
    | undefined;
  let lastRenderedProposal: Record<string, unknown> | null = null;

  const rejectInvalidProposal = (
    error: ResumeProposalValidationError | z.ZodError,
  ): ToolResult => {
    hasRenderedPreview = false;
    lastRenderedPreview = null;
    proposalValidationIssues =
      error instanceof ResumeProposalValidationError
        ? [...error.issues]
        : zodIssues(error).map((issue) => ({
            ...issue,
            path: ["proposal", ...issue.path],
          }));
    if (
      error instanceof ResumeProposalValidationError &&
      error.languageFields
    ) {
      currentLanguageFields = [...error.languageFields];
    }
    return {
      summary: "The writing proposal needs repair before it can be rendered",
      validationIssues: proposalValidationIssues,
      value: {
        validationIssues: proposalValidationIssues,
        nextAction: input.request.currentResume
          ? "Correct the reported field or shape and resubmit the requested edits against currentResume. Use edit_current_resume for targeted changes."
          : "Call compose_resume_proposal again with the complete corrected proposal. For translations, use each current ID at most once and omit unchanged translations. Preserve the candidate's facts and citations.",
      },
      progressMade: false,
    };
  };

  /** Renders a proposal and checks it; a clean render finishes the task. */
  const renderAndCheck = async (
    proposal: Record<string, unknown>,
    state: CreateResumeDraftInput,
    signal: AbortSignal | undefined,
  ): Promise<ToolResult> => {
    try {
      const hasText = (value: unknown) =>
        Boolean(parseEvidenceLinkedText(value)?.text.trim());
      const hasEntries = (value: unknown) =>
        Array.isArray(value) &&
        value.some((entry: unknown) => {
          if (!entry || typeof entry !== "object" || Array.isArray(entry))
            return false;
          const fields = entry as Record<string, unknown>;
          return (
            hasText(fields.summary) ||
            hasText(fields.outcome) ||
            (Array.isArray(fields.bullets) && fields.bullets.some(hasText))
          );
        });
      const revision =
        state.currentResume && "edits" in proposal
          ? ResumeRevisionSchema.parse(proposal)
          : null;
      if (revision && state.currentResume) {
        const available = new Set(state.currentResume.editableFieldIds);
        const issues = revision.edits.flatMap(({ fieldId }, index) =>
          available.has(fieldId)
            ? []
            : [
                {
                  code: "resume_field_unknown",
                  message: `Unknown resume field '${fieldId}'. Use an ID from currentResume.editableFieldIds.`,
                  path: ["edits", index, "fieldId"],
                },
              ],
        );
        if (issues.length)
          return rejectInvalidProposal(
            new ResumeProposalValidationError("Unknown resume field.", issues),
          );
      }
      if (
        !revision &&
        !hasText(proposal.summary) &&
        !hasEntries(proposal.experienceEntries) &&
        !hasEntries(proposal.projectEntries) &&
        !(
          Array.isArray(proposal.experienceHighlights) &&
          proposal.experienceHighlights.some(hasText)
        )
      ) {
        return rejectInvalidProposal(
          new ResumeProposalValidationError(
            "The writer returned no resume prose. Return a complete summary or accomplishment proposal; if saved wording already fits, return that wording explicitly. No fallback resume was created.",
            [
              {
                code: "resume_prose_required",
                message:
                  "Return the summary or accomplishments the resume should show.",
                path: ["proposal"],
              },
            ],
          ),
        );
      }
      const preview = completeTailoredResumeDraft(proposal, state);
      const rendered = await Promise.resolve(
        state.renderPreview
          ? state.renderPreview({
              draft: preview,
              templateId: selectedTemplateId,
              ...(signal ? { signal } : {}),
            })
          : null,
      );
      hasRenderedPreview = true;
      lastRenderedPreview = rendered;
      proposalValidationIssues = [];
      if (rendered?.languageFields)
        currentLanguageFields = [...rendered.languageFields];
      lastRenderedProposal = structuredClone(proposal);
      const pageCount = rendered?.pageCount ?? null;
      const targetPageCount =
        rendered?.targetPageCount ?? input.request.targetPageCount ?? null;
      // Length is the writer's to decide. Over the page target, the page
      // count goes back to it as a fact, and it tightens its own text or
      // keeps this draft with finish_task; nothing is cut by our code.
      if (
        pageCount !== null &&
        targetPageCount !== null &&
        pageCount > targetPageCount
      ) {
        const overflowRetries = overflowRenders++;
        const fill = rendered?.lastPageFillRatio;
        const lines = rendered?.lastPageLineCount;
        const over =
          typeof fill === "number"
            ? ` It runs about ${Math.max(1, Math.round((pageCount - targetPageCount - 1 + fill) * 100))}% of a page over: page ${pageCount} is ${Math.round(fill * 100)}% full${typeof lines === "number" ? ` and holds ${lines} line${lines === 1 ? "" : "s"} of text` : ""}.`
            : "";
        const repeated =
          overflowRetries >= 2
            ? ` The resume still overflows after ${overflowRetries} length retries. Make a larger cut than you made in the previous revisions so it fits on this attempt.`
            : "";
        return {
          summary: revision
            ? `The edited draft rendered to ${pageCount} pages against a target of ${targetPageCount}.${over} Use edit_current_resume with the complete set of requested edits against the original currentResume to tighten those fields, or finish_task to keep this render. Preserve the scope of the request, keep whole-career tenure separate from role-dated skills (careerTimeline.datedSkillSpans and currentResumeTimeline), keep ended roles in past tense, preserve distinct prior achievements and hard numbers, and keep evidenceRefs, jobRef, inferred, and assumption accurate to the revised wording (including on headline).`
            : `Your proposal was applied. The task state's workingProposalRef points to that compose_resume_proposal call, and lastCheck describes its render. It rendered to ${pageCount} pages; the target is ${targetPageCount}.${over} Page-break grouping can move a whole bottom block, such as Education or a role, onto an extra page even when that page looks nearly empty. Starting from the applied proposal, make one decisive cut that frees comfortably more space than the reported overflow and leaves room for the whole block on the target pages. Shorten wordy phrasing, redundant role summaries, and repetition or secondary filler before dropping distinct recorded prior achievements (including non-quantified deliverables and earlier-role accomplishments) or hard numbers; keep separate achievements in separate concise bullets rather than fusing unrelated achievements into multi-sentence blocks. Keep the decisive qualifications, strongest results and their context. When tightening, never collapse a role-dated skill or tool (careerTimeline.datedSkillSpans) into a whole-career years clause, never switch ended roles (status "ended" / isCurrent false) to present tense, and never attach a recorded metric to a newly proposed tool or framework. Preserve natural sentences, keep headline (with its evidenceRefs, jobRef, inferred, and assumption when changed or refined), and keep evidenceRefs, jobRef, inferred, and assumption accurate to the final tightened wording on every retained line and proposed skill (never strip citations or assumptions or leave stale assumptions when shortening).${repeated} Call compose_resume_proposal again with the complete revision, or call finish_task to keep this one if further cuts would remove essential accomplishments.`,
          value: {
            selectedTemplateId,
            pageCount,
            targetPageCount,
            ...(typeof fill === "number" ? { lastPageFillRatio: fill } : {}),
            ...(typeof lines === "number" ? { lastPageLineCount: lines } : {}),
          },
          progressMade: false,
        };
      }
      return {
        summary: "Resume rendered",
        value: { selectedTemplateId, pageCount },
        progressMade: false,
        finish: true,
      };
    } catch (error) {
      if (
        error instanceof ResumeProposalValidationError ||
        error instanceof z.ZodError
      ) {
        return rejectInvalidProposal(error);
      }
      throw error;
    }
  };

  const selectTemplate = (
    templateId: string,
    state: CreateResumeDraftInput,
  ): boolean => {
    if (state.templateSelectionLocked) return false;
    const template = state.availableTemplates?.find(
      (candidate) => candidate.id === templateId,
    );
    if (!template || template.applyEligible === false) {
      throw new Error(
        `Template '${templateId}' is unavailable or not eligible for application use.`,
      );
    }
    const changed = selectedTemplateId !== templateId;
    selectedTemplateId = templateId;
    if (changed) {
      hasRenderedPreview = false;
      lastRenderedPreview = null;
      lastRenderResult = null;
    }
    return changed;
  };

  const { baseResumeText, ...groundedResumePayload } =
    buildGroundedResumeRewriteModelPayload(input.request);
  const profileResumeText = input.request.profile.baseResume.textContent;
  // Keep the complete selected source once, under its canonical evidence ID.
  // The request used by completion and grounding stays unchanged. A different
  // profile base is separate evidence and must keep its own complete text.
  const candidateProfile = buildWriterProfileOutline(
    input.request.profile,
    baseResumeText !== undefined && baseResumeText === profileResumeText
      ? { textContentEvidenceRef: "baseResume:text" }
      : { textContent: profileResumeText },
  );
  const searchPreferences = input.request.searchPreferences;
  // Send the current listing once. Browser navigation/fetch diagnostics and
  // the search source catalog are operational state, not resume evidence.
  // Candidate facts and listing prose are kept intact, including long fields.
  const job = input.request.job;
  const {
    groundingEvidence: groundedEvidence,
    careerTimeline,
    targetJob: groundedTargetJob,
    targetLanguage,
    languageFields,
    ...jobSpecificPayload
  } = groundedResumePayload;
  // What is the same for every job comes first: the candidate's evidence,
  // profile, goals and settings. Canonicalizing nested object keys keeps the
  // opening prefix byte-identical across jobs regardless of caller key order.
  const sharedResumeContext = canonicalizeStableJson(
    jsonSafe({
      groundingEvidence: {
        ...groundedEvidence,
        items: groundedEvidence.items.map((item) =>
          item.id === "baseResume:text" && baseResumeText !== undefined
            ? { ...item, text: baseResumeText }
            : item,
        ),
      },
      careerTimeline,
      ...(baseResumeText === undefined
        ? {}
        : { baseResumeEvidenceRef: "baseResume:text" }),
      candidateProfile,
      searchPreferences: withoutLegacyApprovalSettings(searchPreferences),
      settings: {
        resumeFormat: input.request.settings.resumeFormat,
        fontPreset: input.request.settings.fontPreset,
      },
    }),
  ) as Record<string, unknown>;
  const jobResumeContext = {
    resumeHeadline:
      input.request.resumeHeadline ?? input.request.profile.headline,
    ...jobSpecificPayload,
    targetJob: {
      ...groundedTargetJob,
      source: job.source,
      sourceJobId: job.sourceJobId,
      canonicalUrl: job.canonicalUrl,
      applicationUrl: job.applicationUrl,
      location: job.location,
      workMode: job.workMode,
      postedAt: job.postedAt,
      postedAtText: job.postedAtText,
      salaryText: job.salaryText,
      normalizedCompensation: job.normalizedCompensation,
      detailQuality: job.detailQuality,
      description: job.description,
      seniority: job.seniority,
      employmentType: job.employmentType,
      department: job.department,
      team: job.team,
      employerWebsiteUrl: job.employerWebsiteUrl,
      employerDomain: job.employerDomain,
      screeningHints: job.screeningHints,
      benefits: job.benefits,
    },
  };
  const templateOptions = (input.request.availableTemplates ?? [])
    .filter((template) => template.applyEligible !== false)
    .map((template) => ({ id: template.id, label: template.label }));
  const resumePresentation = () =>
    canonicalizeStableJson({
      ...(targetLanguage === undefined ? {} : { targetLanguage }),
      targetPageCount: input.request.targetPageCount ?? 2,
      lengthBudget: resumeLengthBudget({
        targetPageCount: input.request.targetPageCount ?? 2,
        density: input.request.availableTemplates?.find(
          (template) => template.id === selectedTemplateId,
        )?.density,
      }),
      templateSelection: {
        personTemplateId,
        selectedTemplateId,
        selectionLocked: input.request.templateSelectionLocked === true,
        availableTemplates: templateOptions,
      },
    }) as Record<string, unknown>;
  const openingEvidence = (
    sharedResumeContext.groundingEvidence as {
      items: readonly { id: string; text: string }[];
    }
  ).items;
  const profileLanguageFields = (
    input.request.profileLanguageFields ?? languageFields
  )?.filter((field) => field.id !== "headline");
  const openingLanguageFields = referenceLanguageFields(
    profileLanguageFields,
    openingEvidence,
  );
  const jobLanguageFieldChanges = referenceLanguageFieldChanges(
    profileLanguageFields,
    languageFields,
    openingEvidence,
  );
  // Callers without a profile snapshot may supply job-specific literals.
  const openingReferences = openingLanguageFields?.filter(
    (field) => "evidenceRef" in field,
  );
  const stableLanguageSuffix = input.request.profileLanguageFields
    ? JSON.stringify(openingLanguageFields)
    : openingReferences?.length
      ? JSON.stringify(openingReferences).slice(0, -1)
      : null;
  const stableLeadEnd =
    `,${JSON.stringify(resumePresentation()).slice(1, -1)}` +
    (stableLanguageSuffix ? `,"languageFields":${stableLanguageSuffix}` : "");
  const submitProposal = async (
    proposal: Record<string, unknown>,
    context: AgentTaskToolContext<
      CreateResumeDraftInput,
      Record<string, unknown>
    >,
  ) => {
    hasComposedProposal = true;
    const sourceProposal = structuredClone(proposal);
    const rendered = await renderAndCheck(
      proposal,
      context.state,
      context.signal,
    );
    lastRenderResult = rendered;
    lastComposedProposal = {
      toolCallId: context.toolCallId,
      proposal: sourceProposal,
    };
    const nextDraft = rendered.draft ?? proposal;
    return {
      ...rendered,
      draft: nextDraft,
      progressMade: JSON.stringify(context.draft) !== JSON.stringify(nextDraft),
    };
  };
  const revisionTool: AgentTaskTool<
    CreateResumeDraftInput,
    Record<string, unknown>,
    unknown
  > = {
    name: "edit_current_resume",
    description:
      "Edit only the requested fields of the existing resume in one call. The saved draft is the starting point on every call. All other wording, skills, visibility and layout stay intact. Editable IDs include empty fields and hidden rows. Filling a field leaves its row's visibility unchanged. Renders the result immediately.",
    inputSchema: ResumeRevisionSchema,
    parameters: jsonObject(
      {
        edits: {
          type: "array",
          minItems: 1,
          items: jsonObject(
            {
              fieldId: {
                type: "string",
                minLength: 1,
                pattern: "\\S",
                description:
                  "An exact currentResume.editableFieldIds value. Use section_summary:text for the opening summary, headline for the header, a bullet ID for a bullet, or <entry.id>:summary for role prose. <entry.id>:dateRange changes the printed range only.",
              },
              text: {
                type: "string",
                minLength: 1,
                pattern: "\\S",
                description:
                  "Complete replacement wording for this field only.",
              },
              evidenceRefs: {
                type: "array",
                description:
                  "Candidate evidence IDs from groundingEvidence.items for this wording, including experience:<id>:role and profile:yearsExperience for any duration or timeline claim. Cite the supporting facts again when revising a line.",
                items: { type: "string", minLength: 1, pattern: "\\S" },
              },
              jobRef: {
                type: "string",
                minLength: 1,
                pattern: "\\S",
                description:
                  "The listing source this change addresses, such as description, responsibilities:0 or minimumQualifications:1. Indices start at zero.",
              },
              inferred: {
                type: "boolean",
                description:
                  "Set true when this revised wording still proposes anything beyond explicitly recorded Profile facts (including a proposed target-role headline); set false if this edit removed all proposed assumptions or returned a line or headline to recorded Profile facts.",
              },
              assumption: {
                type: "string",
                minLength: 1,
                pattern: "\\S",
                description:
                  "When inferred is true, state BOTH the exact changed/added claim in this revised wording (never leaving a stale note from earlier wording) and the specific recorded Profile fact or dated role timeline supporting it so the person can review it in one pass.",
              },
            },
            ["fieldId", "text"],
          ),
        },
      },
      ["edits"],
    ),
    permission: "draft_write",
    execute(toolInput, context) {
      return submitProposal(ResumeRevisionSchema.parse(toolInput), context);
    },
  };
  const systemPrompt = [
    input.substantivePrompt,
    "baseResumeEvidenceRef and candidateProfile.baseResume.textContentEvidenceRef point to groundingEvidence item IDs. Read that item's complete text as the referenced resume source. The evidence IDs and selected base resume are unchanged; a distinct profile base resume is included separately. A languageFields entry that has evidenceRef instead of text has exactly the text of that groundingEvidence item. candidateProfile lists the saved records by id; their wording is in groundingEvidence.",
    ...(input.request.currentResume
      ? [
          "Use edit_current_resume for requests about individual fields or limited wording, including a summary-only rewrite. The saved draft already contains the other sections. Do not compose them again. Section text uses <section.id>:text, entry summaries use <entry.id>:summary, bullets use their IDs, and the headline uses headline. Copy exact IDs from currentResume.editableFieldIds. Submit all requested changes together. Use compose_resume_proposal for a full rewrite. Both tools render immediately.",
        ]
      : [
          "Everything you need is in the task payload. Write the complete proposal in one compose_resume_proposal call; do not call any other tool first.",
          "Return the summary or accomplishments the resume should show. Keep finished resume lines verbatim when they already fit. Rewrite personal notes into action sentences even for an earlier or secondary job. A job can consist of its heading alone. Check summaryEvidenceRef, achievementCount, scopes and other evidence for that record. When only title, employer and dates are known, retain that heading by omitting the prose for that role. Never fill the space with a restatement of the title. The proposal as a whole needs actual writing.",
        ]),
    "For full composition: Make the first compose_resume_proposal fit targetPageCount on the first render without needing a second rewrite pass. For two pages, aim to fill about 78–82% of the combined printable height (lengthBudget.firstDraftTargetLines body-line equivalents) so natural wrapping and keep-together page breaks land comfortably inside page 2 instead of spilling onto page 3. Use templateLayout's printable dimensions, approximateCharsPerBodyLine, approximateWordsPerBodyLine, estimatedFixedChromeLines, line heights, gaps, and keep-together blocks to budget rendered height before writing. Subtract templateLayout.estimatedFixedChromeLines (header, contacts, section/entry headings, padding, and page-break grouping) plus wrapped skills, education, credentials, and any retained projects or role summaries BEFORE allocating bullet lines. Every unrewritten project renders all of its saved lines, so explicitly shorten or mark lower-priority projects hidden:true when they would push past targetPageCount. The retained source counts are before wrapping, so divide each bullet's characters by templateLayout.approximateCharsPerBodyLine (counting a 25+ word bullet as 2–3 rendered lines) and charge the gaps between bullets. Count replacements once.",
    "For full drafts, use lengthBudget.targetSummaryWords (2–4 rendered lines) and lengthBudget.targetBulletWords (1–2 rendered lines) to estimate wrapping. The counts are layout estimates. Give the most relevant work room for distinct bullets, even if that means fewer elsewhere. Never pad the opening or pack separate achievements into a sentence to meet a word target. Keep skills around lengthBudget.approximateMaxSkills to estimate wrapping. Trim repeated duties, secondary detail and lower-priority skills first. Preserve decisive qualifications, the most relevant results and their exact figures. Follow the selected mode's coverage instructions.",
    "compose_resume_proposal renders the resume and ends the task when the render fits targetPageCount; when it runs longer you get the page count back to tighten the proposal yourself. The render measures layout. You are responsible for checking your wording against the cited facts and the selected mode's permissions before composing. Preserve those citations, jobRef links, inferred flags and assumption notes (including on structured novel skills in coreSkills/additionalSkills) when tightening. Never invent missing candidate facts, dates, or chronology. In every mode, use the candidate's stated facts and the selected level's permissions directly. Keep any permitted inferences linked to their sources with inferred:true and a brief assumption note so the person can review them in one pass before approving. Resolve unsupported wording yourself before composing. Never add line-by-line confirmation prompts or ask for permission inside the resume prose.",
    "templateSelection.personTemplateId is the resume template the person chose in Settings › Resumes. Treat it as their instruction: render with it, so every application they send uses the look they picked. Pass a different templateId to compose_resume_proposal only when the person asks for another template, and only when templateSelection.selectionLocked is false; fitting the page target is done by tightening the text, not by switching templates.",
    "Translation targets start with languageFields. Apply jobLanguageFieldChanges for this posting, including its headline target, then apply the latest languageFieldChanges on revision. Each upsert replaces or adds entries by ID and removedIds removes entries. Apply each revision's changes to the opening job fields, keeping every ID it leaves unchanged.",
    "On revision, workingProposalRef names the applied writing tool call by tool call ID. Read its proposal argument from the recorded assistant call and apply any workingProposalChanges (set replaces whole top-level fields and removedKeys deletes them).",
    "The runtime preserves identity, chronology, selected strategy, and the final typed resume shape. Your job is to do the actual job-targeted writing within the mode-specific instructions above.",
  ].join(" ");
  const result = await runAgentTask({
    taskId: `resume_generation_${Date.now()}`,
    capability: "resume_generation",
    systemPrompt,
    state: input.request,
    initialDraft: {} as Record<string, unknown>,
    model: createModelAdapter(
      input.client,
      modelConversationKeys.resumeWriting(input.request.profile),
      {
        preventRuntimeRetries: true,
        reasoningTask: "resume_writer",
        stableSystem: systemPrompt,
        stableLead: JSON.stringify(sharedResumeContext).slice(0, -1),
        stableLeadEnd,
        warmOpeningPrefix: input.request.bypassPrefixWarm !== true,
        contentToToolCalls(content) {
          try {
            const proposal = JSON.parse(content) as unknown;
            if (
              !proposal ||
              typeof proposal !== "object" ||
              Array.isArray(proposal)
            )
              return null;
            return [
              {
                id: `resume_proposal_${Date.now()}`,
                type: "function",
                function: {
                  ...(input.request.currentResume && "edits" in proposal
                    ? {
                        name: "edit_current_resume",
                        arguments: JSON.stringify(proposal),
                      }
                    : {
                        name: "compose_resume_proposal",
                        arguments: JSON.stringify({ proposal }),
                      }),
                },
              },
            ];
          } catch {
            return null;
          }
        },
      },
    ),
    tools: [
      ...(input.request.currentResume ? [revisionTool] : []),
      {
        name: "compose_resume_proposal",
        description:
          "Send the complete sparse job-targeted resume proposal (the exact shape described in the task instructions). The proposal is rendered and checked in the same call, which finishes the task when the render fits targetPageCount and otherwise returns its page count.",
        inputSchema: ResumeGenerationProposalInputSchema,
        parameters: jsonObject(
          {
            proposal: {
              type: "object",
              additionalProperties: true,
              anyOf: [
                {
                  required: ["summary"],
                  properties: {
                    headline: {
                      ...resumeProseParameters,
                      description:
                        "Optional headline displayed under the candidate's name. Omit to keep resumeHeadline, or supply text plus evidenceRefs, jobRef, inferred, and assumption whenever you refine the headline or adopt target-role title or industry/domain framing beyond the candidate's recorded Profile headline or background.",
                    },
                    summary: {
                      ...resumeProseParameters,
                      description:
                        "Write a crisp, authentic 2–3 sentence career overview tailored to this role (who the candidate is, core stack/domains, and how they deliver), in complete natural sentences with real verbs in the candidate's voice. Lead with their strongest evidence for this job. A result, scale or qualification can make the case immediately. Never write verbless telegraphic noun fragments (such as 'Sub-second rendering and measured usability gains for a remote global team.') or vague metric teasers trying to dodge repeating bullet numbers. Never use third-person singular '-s' verbs ('Builds', 'Ships', 'Uses', 'Integrates', 'Speeds') — even when the saved Profile summary contains a third-person verb like 'ships', convert it to clean implied-first-person or natural active resume prose. When omitting 'I', keep grammatical subjects intact (never write broken pronoun-stripped clauses such as 'systems originally helped build' or 'originally helped to build'; write 'systems co-built earlier' or 'systems built in an earlier role'). Never leak internal prompt or review words ('recorded', 'proposed', 'evidenced', 'profile record', 'assumption') into any public resume text (never write 'applying recorded AWS...' or 'extending recorded Azure...'). If you open with years of experience, check careerTimeline.roleSpans and careerTimeline.datedSkillSpans so a whole-career total (profile:yearsExperience) is never attached directly to a narrower role title, duty, or tool from only part of the timeline (even when condensing to one sentence). Keep real metrics and scale figures tied strictly to the recorded actions/stack that produced them, state each spoken language unambiguously with its own proficiency level, and account in assumption for any target-role title, domain framing, or duration stretch beyond recorded Profile facts. Let the bullets add detail without repeating the opening.",
                    },
                  },
                },
                ...[
                  "experienceEntries",
                  "projectEntries",
                  "experienceHighlights",
                ].map((field) => ({
                  required: [field],
                  properties: {
                    [field]: {
                      type: "array",
                      items:
                        field === "experienceEntries"
                          ? {
                              description:
                                "Use profileRecordId. Lead with the strongest relevant accomplishment. Keep separate actions in separate concise bullets when they address different problems. For every ended role (careerTimeline.roleSpans status 'ended' / isCurrent false / has endDate), write every bullet and role summary in past tense throughout (never present tense). Keep each employer's tools, achievements, and citations scoped to that exact profileRecordId. An omitted summary can leave saved prose visible, so make the role summary and bullets complement each other.",
                              properties: {
                                summary: {
                                  description:
                                    "Describe the remit of this appointment. For personal notes, rebuild the sentence around the action. When the employer appears more than once, keep each summary in its own period. Describe what the person does now in the current role. Describe original development in the earlier position. End the current summary at the work or product itself. For example, ‘Train staff and resolve production incidents on the order processing platform.’",
                                },
                              },
                            }
                          : {},
                      contains:
                        field === "experienceHighlights"
                          ? resumeProseParameters
                          : resumeEntryProseParameters,
                    },
                  },
                })),
              ],
              description:
                "Sparse optional headline, summary, experienceEntries, projectEntries, optional coreSkills/additionalSkills (strings for recorded skills or evidence-linked objects for evidenced/proposed skills), and optional languagePresentation from the task instructions. Include non-empty summary or accomplishment prose; return saved wording explicitly when it already fits.",
            },
            templateId: {
              type: "string",
              description:
                "Optional. Omit it to keep templateSelection.personTemplateId, the person's chosen template. Pass one of templateSelection.availableTemplates only when the person asked for another template and the selection is not locked.",
            },
          },
          ["proposal"],
        ),
        permission: "draft_write",
        async execute(toolInput, context) {
          const parsed = ResumeGenerationProposalInputSchema.parse(toolInput);
          if (parsed.templateId)
            selectTemplate(parsed.templateId, context.state);
          return submitProposal(parsed.proposal, context);
        },
      },
      {
        name: "render_resume_preview",
        description:
          "Render and check the current proposal again. compose_resume_proposal already does this, so call it only after select_resume_template changed the template.",
        inputSchema: EmptyInputSchema,
        parameters: jsonObject({}),
        permission: "read",
        async execute(_toolInput, context) {
          if (hasRenderedPreview && lastRenderResult) return lastRenderResult;
          if (!hasComposedProposal) {
            return {
              summary: "Nothing to render yet; call compose_resume_proposal",
              progressMade: false,
            };
          }
          lastRenderResult = await renderAndCheck(
            context.draft,
            context.state,
            context.signal,
          );
          return lastRenderResult;
        },
      },
      {
        name: "select_resume_template",
        description:
          "Switch to another eligible template when the person asked for one; templateSelection.personTemplateId is the template they chose and stays in use otherwise. compose_resume_proposal also accepts templateId, which saves a call.",
        inputSchema: z.object({ templateId: z.string().trim().min(1) }),
        parameters: jsonObject({ templateId: { type: "string" } }, [
          "templateId",
        ]),
        permission: "draft_write",
        execute(toolInput, context) {
          const templateId = z
            .object({ templateId: z.string().trim().min(1) })
            .parse(toolInput).templateId;
          if (context.state.templateSelectionLocked) {
            return {
              summary: "Explicit template choice preserved",
              value: { selectedTemplateId },
              progressMade: false,
            };
          }
          const changed = selectTemplate(templateId, context.state);
          return {
            summary: `Resume template selected: ${templateId}`,
            value: { selectedTemplateId },
            progressMade: changed,
          };
        },
      },
      {
        name: "finish_task",
        description:
          "Keep the last composed proposal and finish. compose_resume_proposal finishes on its own when the render fits targetPageCount; call this to keep a longer render as it is.",
        inputSchema: EmptyInputSchema,
        parameters: jsonObject({}),
        permission: "read",
        execute() {
          return { summary: "Resume generation finished", finish: true };
        },
      },
    ],
    validate: () => [
      ...proposalValidationIssues,
      ...(!hasComposedProposal
        ? [
            {
              code: "resume_proposal_required",
              message: "Compose a resume proposal before finishing.",
              path: ["proposal"],
            },
          ]
        : []),
      ...(hasComposedProposal && !hasRenderedPreview
        ? [
            {
              code: "resume_preview_required",
              message:
                "The current proposal has not rendered cleanly yet; call compose_resume_proposal with the corrected proposal.",
              path: ["preview"],
            },
          ]
        : []),
    ],
    buildContext: ({ draft, validationIssues }) => {
      const fieldChanges = referenceLanguageFieldChanges(
        languageFields,
        currentLanguageFields,
        openingEvidence,
      );
      const sourceProposal = lastComposedProposal?.proposal;
      const proposalChanges =
        sourceProposal && draft !== sourceProposal
          ? {
              set: Object.fromEntries(
                Object.entries(draft).filter(
                  ([key, value]) =>
                    !Object.hasOwn(sourceProposal, key) ||
                    !isDeepStrictEqual(value, sourceProposal[key]),
                ),
              ),
              removedKeys: Object.keys(sourceProposal).filter(
                (key) => !Object.hasOwn(draft, key),
              ),
            }
          : undefined;
      return compactOpenAiCompatibleUserPayload({
        operation: "createResumeDraft",
        modelContextWindowTokens: clientContextWindowTokens(input.client),
        systemPrompt: input.substantivePrompt,
        preserveFullPayload: true,
        userPayload: jsonSafe({
          ...sharedResumeContext,
          ...resumePresentation(),
          ...(openingLanguageFields
            ? { languageFields: openingLanguageFields }
            : {}),
          ...jobResumeContext,
          ...(jobLanguageFieldChanges && { jobLanguageFieldChanges }),
          templateLayout: buildResumeTemplateLayoutFacts(
            selectedTemplateId,
            input.request.layoutSource,
          ),
          ...(lastComposedProposal && {
            workingProposalRef: lastComposedProposal.toolCallId,
          }),
          ...(proposalChanges &&
          (Object.keys(proposalChanges.set).length ||
            proposalChanges.removedKeys.length)
            ? { workingProposalChanges: proposalChanges }
            : {}),
          ...(fieldChanges && { languageFieldChanges: fieldChanges }),
          ...(hasComposedProposal
            ? {
                lastCheck: {
                  renderedCleanly: hasRenderedPreview,
                  warnings: lastRenderedPreview?.warnings ?? [],
                  pageCount: lastRenderedPreview?.pageCount ?? null,
                  lastPageFillRatio:
                    lastRenderedPreview?.lastPageFillRatio ?? null,
                  lastPageLineCount:
                    lastRenderedPreview?.lastPageLineCount ?? null,
                  validationIssues,
                },
              }
            : {}),
        }),
      });
    },
    ...(input.request.signal ? { signal: input.request.signal } : {}),
    // A proposal that fits still finishes immediately. Earlier proposals stay
    // in the history as the writer sent them: replaced by a placeholder note,
    // the writer concluded its proposals were never sent and kept resending
    // the same length instead of cutting from the applied proposal.
  });

  // When a run ends while adjusting layout, preserve its most recent
  // successful render. A cancellation or provider error still propagates.
  const checkedProposal = lastRenderedProposal as Record<
    string,
    unknown
  > | null;
  if (
    result.receipt.stopReason !== "completed" &&
    checkedProposal &&
    ["cost_budget", "no_progress", "emergency_ceiling"].includes(
      result.receipt.stopReason,
    )
  ) {
    return TailoredResumeDraftSchema.parse({
      ...completeTailoredResumeDraft(checkedProposal, input.request),
      recommendedTemplateId: selectedTemplateId,
    });
  }

  if (result.receipt.stopReason !== "completed") {
    console.warn(
      "[AI Provider] Resume writer stopped",
      JSON.stringify({
        reason: result.receipt.stopReason,
        providerCalls: result.receipt.providerCalls,
        elapsedMs: result.receipt.durationMs,
        slowestTools: [...result.receipt.toolReceipts]
          .sort((a, b) => b.durationMs - a.durationMs)
          .slice(0, 3)
          .map(({ toolName, durationMs, outcome }) => ({
            toolName,
            durationMs,
            outcome,
          })),
      }),
    );
    throw new Error(
      `Resume generation agent stopped before completing (${result.receipt.stopReason}).`,
    );
  }

  return TailoredResumeDraftSchema.parse({
    ...completeTailoredResumeDraft(result.draft, input.request),
    recommendedTemplateId: selectedTemplateId,
  });
}

export async function runResumeImportStageAgentTask(input: {
  client: AgentCapableJobFinderAiClient;
  request: ExtractResumeImportStageTransportInput;
}): Promise<ResumeImportStageExtractionResult> {
  type Draft = {
    candidates: ResumeImportFieldCandidateDraft[];
    notes: string[];
  };
  const initialDraft: Draft = { candidates: [], notes: [] };
  const systemPrompt = [
    `You are importing the ${input.request.stage} portion of a resume into typed profile candidates.`,
    "Read the complete resume with read_resume_document and the saved details with read_existing_profile before recording candidates. Each stage needs the contact header, section boundaries and all descriptions, even when parser section hints are wrong. Use layout or vision evidence to resolve wrapped lines. Populate candidates only from evidence in the document, with exact source block ids, confidence, alternatives, and review notes when ambiguity remains.",
    "Resolve ambiguity by inspecting more document evidence before finishing. Do not overwrite the saved profile directly; the reconciliation layer will keep genuinely uncertain candidates available for user review.",
    buildResumeImportStageInstructions(input.request.stage),
  ].join(" ");
  const result = await runAgentTask({
    taskId: `resume_import_${input.request.stage}_${Date.now()}`,
    capability: "resume_import",
    systemPrompt,
    state: input.request,
    initialDraft,
    model: createModelAdapter(
      input.client,
      modelConversationKeys.resumeImport(
        input.request.documentBundle.fullText ??
          input.request.documentBundle.blocks
            .map((block) => block.text)
            .join("\n"),
      ),
      {
        preventRuntimeRetries: true,
        stableSystem: systemPrompt,
        contentToToolCalls(content) {
          try {
            const parsed = JSON.parse(content) as Record<string, unknown>;
            const candidateSet = {
              candidates: Array.isArray(parsed.candidates)
                ? parsed.candidates
                : [],
              notes: Array.isArray(parsed.notes) ? parsed.notes : [],
            };
            return [
              {
                id: `resume_import_candidates_${Date.now()}`,
                type: "function",
                function: {
                  name: "record_import_candidates",
                  arguments: JSON.stringify(candidateSet),
                },
              },
              {
                id: `resume_import_finish_${Date.now()}`,
                type: "function",
                function: { name: "finish_task", arguments: "{}" },
              },
            ];
          } catch {
            return null;
          }
        },
      },
    ),
    tools: [
      {
        name: "read_resume_document",
        description:
          "Read the complete parsed resume bundle, including normalized text, structured blocks, pages, parser warnings, and visual evidence references.",
        inputSchema: EmptyInputSchema,
        parameters: jsonObject({}),
        permission: "read",
        parallelSafe: true,
        execute(_toolInput, context) {
          return {
            summary: "Resume document evidence read",
            value: context.state.documentBundle,
            progressMade: false,
          };
        },
      },
      {
        name: "inspect_document_layout",
        description:
          "Inspect page dimensions, ordered blocks, bounding boxes, parser lineage, OCR and quality warnings, and the document route used to decide whether separate vision evidence is required.",
        inputSchema: EmptyInputSchema,
        parameters: jsonObject({}),
        permission: "read",
        parallelSafe: true,
        execute(_toolInput, context) {
          const bundle = context.state.documentBundle;
          return {
            summary: "Resume layout evidence inspected",
            value: {
              pages: bundle.pages,
              blocks: bundle.blocks.map((block) => ({
                id: block.id,
                pageNumber: block.pageNumber,
                readingOrder: block.readingOrder,
                kind: block.kind,
                sectionHint: block.sectionHint,
                bbox: block.bbox,
                sourceParserKinds: block.sourceParserKinds,
                sourceConfidence: block.sourceConfidence,
                parserLineage: block.parserLineage,
                readingOrderConfidence: block.readingOrderConfidence,
              })),
              parserManifest: bundle.parserManifest,
              route: bundle.route,
              quality: bundle.quality,
              warnings: [...bundle.warnings, ...(bundle.qualityWarnings ?? [])],
            },
            progressMade: false,
          };
        },
      },
      {
        name: "read_existing_profile",
        description:
          "Read the existing profile and search preferences so imported values can be marked as new, conflicting, or ambiguous without silently replacing saved data.",
        inputSchema: EmptyInputSchema,
        parameters: jsonObject({}),
        permission: "read",
        parallelSafe: true,
        execute(_toolInput, context) {
          return {
            summary: "Existing profile context read",
            value: {
              profile: withFormattedProofBank(context.state.existingProfile),
              searchPreferences: context.state.existingSearchPreferences,
            },
            progressMade: false,
          };
        },
      },
      {
        name: "record_import_candidates",
        description:
          "Write or revise the typed candidates extracted for this stage. Candidates are kept per target: a candidate for a target you already recorded replaces it, and targets you leave out keep what you recorded before, so you can correct one field without repeating the others. Every candidate must cite real source block ids from the document.",
        inputSchema: ResumeImportCandidateSetInputSchema,
        parameters: jsonObject(
          {
            candidates: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
                  target: {
                    type: "object",
                    additionalProperties: false,
                    properties: {
                      section: {
                        type: "string",
                        enum: [
                          ...resumeImportTargetSectionsByStage[
                            input.request.stage
                          ],
                        ],
                      },
                      key: { type: "string" },
                      recordId: { type: ["string", "null"] },
                    },
                    required: ["section", "key"],
                  },
                  label: { type: "string" },
                  value: {},
                  normalizedValue: {},
                  valuePreview: { type: ["string", "null"] },
                  evidenceText: { type: ["string", "null"] },
                  sourceBlockIds: {
                    type: "array",
                    items: { type: "string" },
                  },
                  confidence: { type: "number", minimum: 0, maximum: 1 },
                  notes: { type: "array", items: { type: "string" } },
                  alternatives: { type: "array", items: {} },
                  visualEvidence: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        branch: {
                          type: "string",
                          enum: ["text", "vision", "adjudication"],
                        },
                        sourceFileKind: { type: "string" },
                        pageNumber: { type: ["integer", "null"], minimum: 1 },
                        regionHint: { type: ["string", "null"] },
                        confidence: {
                          type: ["number", "null"],
                          minimum: 0,
                          maximum: 1,
                        },
                        uncertaintyNotes: {
                          type: "array",
                          items: { type: "string" },
                        },
                      },
                    },
                  },
                },
                required: [
                  "target",
                  "label",
                  "value",
                  "sourceBlockIds",
                  "confidence",
                ],
              },
            },
            notes: { type: "array", items: { type: "string" } },
          },
          ["candidates"],
        ),
        permission: "draft_write",
        execute(toolInput, context) {
          const parsed = ResumeImportCandidateSetInputSchema.parse(toolInput);
          const draft = mergeImportCandidateSets(context.draft, parsed);
          return {
            draft,
            summary: `${parsed.candidates.length} import candidate(s) recorded, ${draft.candidates.length} in total`,
            progressMade:
              JSON.stringify(context.draft) !== JSON.stringify(draft),
          };
        },
      },
      {
        name: "inspect_import_candidates",
        description:
          "Inspect the current candidate set after stage and source-block validation. Revise candidates that lost evidence or target the wrong section.",
        inputSchema: EmptyInputSchema,
        parameters: jsonObject({}),
        permission: "read",
        execute(_toolInput, context) {
          const candidateResult = ResumeImportStageExtractionResultSchema.parse(
            {
              stage: context.state.stage,
              analysisProviderKind: "openai_compatible",
              analysisProviderLabel: input.client.getStatus().label,
              candidates: context.draft.candidates,
              notes: context.draft.notes,
            },
          );
          return {
            summary: "Import candidates inspected",
            value: sanitizeStageCandidates(context.state, candidateResult),
            progressMade: false,
          };
        },
      },
      {
        name: "finish_task",
        description:
          "Finish after document inspection and candidate validation are complete.",
        inputSchema: EmptyInputSchema,
        parameters: jsonObject({}),
        permission: "read",
        execute() {
          return { summary: "Resume import stage finished", finish: true };
        },
      },
    ],
    validate: () => [],
    buildContext: ({ state, draft }) =>
      compactOpenAiCompatibleUserPayload({
        operation: "extractResumeImportStage",
        modelContextWindowTokens: clientContextWindowTokens(input.client),
        systemPrompt: `Resume import ${state.stage} tool task`,
        userPayload: jsonSafe({
          stage: state.stage,
          existingProfile: withFormattedProofBank(state.existingProfile),
          existingSearchPreferences: state.existingSearchPreferences,
          documentBundle: state.documentBundle,
          currentCandidates: draft,
        }),
      }),
    ...(input.request.signal ? { signal: input.request.signal } : {}),
  });

  return sanitizeStageCandidates(
    input.request,
    ResumeImportStageExtractionResultSchema.parse({
      stage: input.request.stage,
      analysisProviderKind: "openai_compatible",
      analysisProviderLabel: input.client.getStatus().label,
      candidates: result.draft.candidates,
      notes: result.draft.notes,
    }),
  );
}

export async function runProfileCopilotAgentTask(input: {
  client: AgentCapableJobFinderAiClient;
  request: ReviseCandidateProfileInput;
}): Promise<ProfileCopilotReply> {
  const initialDraft: ProfileCopilotReply = {
    content: "I need to inspect the saved profile before proposing a change.",
    patchGroups: [],
  };
  const createRuntimeOwnedPatchGroup = (
    draft: ProfileCopilotReply,
    summary: string,
    operations: readonly ProfileCopilotPatchOperation[],
  ): ProfileCopilotPatchGroup => {
    const takenIds = new Set(draft.patchGroups.map((group) => group.id));
    let index = draft.patchGroups.length + 1;
    while (takenIds.has(`profile_proposal_${index}`)) index += 1;
    return ProfileCopilotPatchGroupSchema.parse({
      id: `profile_proposal_${index}`,
      summary,
      applyMode: "needs_review",
      operations: [...operations],
      createdAt: new Date().toISOString(),
    });
  };
  // A proposal that would leave a bullet on an existing card and copy it to a
  // new one is refused before it reaches the draft, with the card to update.
  const ProposeOperationsInputSchema = ProfileOperationsInputSchema.superRefine(
    (value, context) => {
      for (const issue of findBulletsOnTwoCards(input.request.profile, [
        {
          id: "proposal_check",
          summary: value.summary,
          applyMode: "needs_review",
          operations: value.operations,
          createdAt: new Date(0).toISOString(),
        },
      ])) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: issue.path.slice(2),
          message: issue.message,
        });
      }
    },
  );
  const addOperation = (
    draft: ProfileCopilotReply,
    summary: string,
    operation: ProfileCopilotPatchOperation,
  ): ProfileCopilotReply => ({
    ...draft,
    patchGroups: [
      ...draft.patchGroups,
      createRuntimeOwnedPatchGroup(draft, summary, [operation]),
    ],
  });
  const systemPrompt = [
    "You are the Profile Copilot. Work through the typed tools instead of returning a final JSON object.",
    PROFILE_RESUME_APPROACH_VOCABULARY,
    "Use propose_profile_operations for profile edits: it is the universal path that accepts every schema-valid operation kind and wraps them into one needs_review group per call with runtime-assigned id, apply mode, and timestamp. The dedicated set_* tools remain as conveniences.",
    "For record upserts, include only fields the person asked to change and the existing record id. Omit every unchanged field. Send null or an empty list only when the person explicitly asks to clear that field. New records may include only the details that are known; the runtime supplies safe defaults.",
    "For education reordering, use reorder_education_records with every existing education record id exactly once in the requested order; do not use upserts to simulate ordering.",
    "Any update to an existing card (experience, education, certification, link, project, language) must carry that card's id from read_profile_context; an operation without an id always creates a new card.",
    "To end a role, update its card with isCurrent false and endDate as YYYY-MM. To fix a date, update only the date fields of that card.",
    "To merge two roles into one, update the card you keep (by id) with the combined dates and every bullet from both, then remove the other card by id, in one propose_profile_operations call.",
    "To split one role into two, update the existing card (by id) to the earlier title and dates, and add one new card with companyName, title, dates and the bullets that belong to it. Each bullet ends up on exactly one card: the update to the existing card must carry its achievements without the bullets that moved (an empty list when all moved). When the person did not say which bullets belong where, move them all to the later card and say so.",
    "To reorder skills, target roles or locations, send the complete list in the new order with set_profile_list_fields; to remove entries, use remove_profile_list_entries.",
    "Work eligibility (countries where the person can work, whether they need visa sponsorship, remote eligibility, relocation, travel, notice period) uses set_work_eligibility_fields. Record only what the person says or what their resume states outright.",
    "Contact details (email, phone, links) and location use set_identity_fields.",
    "recentConversation holds the last turns of this chat, oldest first, with the proposals you made and whether they were applied. Treat short follow-ups such as 'fix it', 'do it', 'yes', 'all of them' or 'the second one' as referring to what you said or proposed there, and act on all of it.",
    "Every gap or improvement you mention must be one you either propose as a change in this same reply, or ask one direct question about that names the exact fact you need. Never tell the person to make a change themselves when a tool here can make it; do not write 'you should', 'consider adding' or 'you may want to'. When asked to fix what you listed, propose every change the saved profile and resume support, and ask a single short question for the facts only the person knows.",
    "When asked what is weak or missing, name the three to five gaps that matter most for getting hired, each in a few words, then propose the fixes the saved profile and resume support and ask for the facts only the person knows.",
    "conversationFacts include changes the person already applied or turned down in this chat; never propose undoing one or re-proposing a turned-down change unless they ask.",
    "Answer grounded questions directly. For edits, set helpful response content that says what each proposal does and what, if anything, you still need from the person, and add one or more bounded patch groups.",
    "Each proposal is shown under your reply as a card, and nothing in the profile changes until the person presses Apply & save on it. Write that you prepared a change, never that you applied, saved, updated or changed anything.",
    // Last, so the person's chosen initiative is the final word on how much
    // to add beyond the request.
    ...describeProfileAssistantBehavior(input.request.assistantBehavior),
    "Never invent experience, credentials, dates, compensation currency, or metrics. Broad or ambiguous edits need review.",
    "Call validate_profile_draft, repair every issue, then finish_task.",
  ].join(" ");
  const result = await runAgentTask({
    taskId: `profile_copilot_${Date.now()}`,
    capability: "profile_copilot",
    ...(input.request.signal ? { signal: input.request.signal } : {}),
    systemPrompt,
    state: input.request,
    initialDraft,
    model: createModelAdapter(
      input.client,
      modelConversationKeys.profileCopilot(input.request.profile),
      { preventRuntimeRetries: true, stableSystem: systemPrompt },
    ),
    tools: [
      {
        name: "read_profile_context",
        description:
          "Read the saved profile, preferences, context, and review items for this task.",
        inputSchema: EmptyInputSchema,
        parameters: jsonObject({}),
        permission: "read",
        parallelSafe: true,
        execute(_toolInput, context) {
          return {
            summary: "Saved profile context",
            value: {
              ...context.state,
              profile: withFormattedProofBank(context.state.profile),
            },
            progressMade: false,
          };
        },
      },
      {
        name: "set_response_content",
        description: "Set the concise grounded response shown to the user.",
        inputSchema: ContentInputSchema,
        parameters: jsonObject({ content: { type: "string" } }, ["content"]),
        permission: "draft_write",
        execute(toolInput, context) {
          const parsed = ContentInputSchema.parse(toolInput);
          return {
            draft: { ...context.draft, content: parsed.content },
            summary: "Response content updated",
            progressMade: context.draft.content !== parsed.content,
          };
        },
      },
      {
        name: "set_identity_fields",
        description:
          "Propose bounded identity changes such as headline, location, portfolio, GitHub, or website fields. Use set_professional_summary_fields for the professional summary shown in Basics. Supply only fields the user requested or evidence supports; proposal metadata is added automatically.",
        inputSchema: IdentityFieldsInputSchema,
        parameters: jsonObject(
          {
            summary: { type: "string" },
            fields: {
              type: "object",
              additionalProperties: true,
              description:
                "Supported examples: headline, currentLocation, streetAddress, postalCode, dateOfBirth (YYYY-MM-DD), citizenshipCountries (array, passport country first), phone, backupPhone, githubUrl, portfolioUrl, personalWebsiteUrl, yearsExperience. For the professional summary shown in Basics, use set_professional_summary_fields with fullSummary.",
            },
          },
          ["summary", "fields"],
        ),
        permission: "draft_write",
        execute(toolInput, context) {
          const parsed = IdentityFieldsInputSchema.parse(toolInput);
          return {
            draft: addOperation(context.draft, parsed.summary, {
              operation: "replace_identity_fields",
              value: parsed.fields,
            }),
            summary: parsed.summary,
            progressMade: true,
          };
        },
      },
      {
        name: "set_professional_summary_fields",
        description:
          "Propose bounded professional-summary fields such as shortValueProposition, fullSummary, strengths, or careerThemes. The editable Professional summary field in Basics is fullSummary.",
        inputSchema: ProfessionalSummaryFieldsInputSchema,
        parameters: jsonObject(
          {
            summary: { type: "string" },
            fields: { type: "object", additionalProperties: true },
          },
          ["summary", "fields"],
        ),
        permission: "draft_write",
        execute(toolInput, context) {
          const parsed = ProfessionalSummaryFieldsInputSchema.parse(toolInput);
          return {
            draft: addOperation(context.draft, parsed.summary, {
              operation: "replace_professional_summary_fields",
              value: parsed.fields,
            }),
            summary: parsed.summary,
            progressMade: true,
          };
        },
      },
      {
        name: "set_profile_list_fields",
        description:
          "Propose complete replacements for profile targetRoles, locations, or skills arrays.",
        inputSchema: ProfileListFieldsInputSchema,
        parameters: jsonObject(
          {
            summary: { type: "string" },
            fields: {
              type: "object",
              additionalProperties: false,
              properties: {
                targetRoles: { type: "array", items: { type: "string" } },
                locations: { type: "array", items: { type: "string" } },
                skills: { type: "array", items: { type: "string" } },
              },
            },
          },
          ["summary", "fields"],
        ),
        permission: "draft_write",
        execute(toolInput, context) {
          const parsed = ProfileListFieldsInputSchema.parse(toolInput);
          return {
            draft: addOperation(context.draft, parsed.summary, {
              operation: "replace_profile_list_fields",
              value: parsed.fields,
            }),
            summary: parsed.summary,
            progressMade: true,
          };
        },
      },
      {
        name: "set_search_preferences",
        description:
          "Propose bounded search-preference changes such as targetRoles, locations, workModes, employmentTypes, or seniorityLevels. For the resume level (Original, Light, Tailored or Aggressive) use set_resume_approach instead.",
        inputSchema: SearchPreferenceFieldsInputSchema,
        parameters: jsonObject(
          {
            summary: { type: "string" },
            fields: { type: "object", additionalProperties: true },
          },
          ["summary", "fields"],
        ),
        permission: "draft_write",
        execute(toolInput, context) {
          const parsed = SearchPreferenceFieldsInputSchema.parse(toolInput);
          return {
            draft: addOperation(context.draft, parsed.summary, {
              operation: "replace_search_preferences_fields",
              value: parsed.fields,
            }),
            summary: parsed.summary,
            progressMade: true,
          };
        },
      },
      {
        name: "set_resume_approach",
        description:
          "Propose the resume level for jobs shortlisted from now on, the same choice as Settings > AI behavior > Resumes: original_resume (Original, the imported file sent unchanged), conservative (Light), balanced (Tailored) or aggressive (Aggressive).",
        inputSchema: ResumeApproachInputSchema,
        parameters: jsonObject(
          {
            summary: { type: "string" },
            approach: {
              type: "string",
              enum: [
                "original_resume",
                "conservative",
                "balanced",
                "aggressive",
              ],
            },
          },
          ["summary", "approach"],
        ),
        permission: "draft_write",
        execute(toolInput, context) {
          const parsed = ResumeApproachInputSchema.parse(toolInput);
          return {
            draft: addOperation(context.draft, parsed.summary, {
              operation: "set_resume_approach",
              value: parsed.approach,
            }),
            summary: parsed.summary,
            progressMade: true,
          };
        },
      },
      {
        name: "set_compensation_preferences",
        description:
          "Propose compensation fields. Preserve minimum and target ranges separately, use interval hour/day/week/month/year, and never guess currency.",
        inputSchema: CompensationFieldsInputSchema,
        parameters: jsonObject(
          {
            summary: { type: "string" },
            fields: { type: "object", additionalProperties: true },
          },
          ["summary", "fields"],
        ),
        permission: "draft_write",
        execute(toolInput, context) {
          const parsed = CompensationFieldsInputSchema.parse(toolInput);
          return {
            draft: addOperation(context.draft, parsed.summary, {
              operation: "replace_compensation_preferences_fields",
              value: parsed.fields,
            }),
            summary: parsed.summary,
            progressMade: true,
          };
        },
      },
      {
        name: "set_work_eligibility_fields",
        description:
          "Propose work-eligibility facts: authorizedWorkCountries (array of countries or regions such as European Union), requiresVisaSponsorship (boolean), remoteEligible, willingToRelocate, willingToTravel (booleans), preferredRelocationRegions (array), noticePeriodDays (number), availableStartDate, securityClearance, workAuthorizationInOwnWords (the person's own statement of where and how they may work, such as remote from home without sponsorship but sponsorship needed to work inside another country; keep their words). Only facts the person stated or their resume states outright. A permit limited to study, training or an internship is not authorization to work in that country.",
        inputSchema: WorkEligibilityFieldsInputSchema,
        parameters: jsonObject(
          {
            summary: { type: "string" },
            fields: { type: "object", additionalProperties: true },
          },
          ["summary", "fields"],
        ),
        permission: "draft_write",
        execute(toolInput, context) {
          const parsed = WorkEligibilityFieldsInputSchema.parse(toolInput);
          return {
            draft: addOperation(context.draft, parsed.summary, {
              operation: "replace_work_eligibility_fields",
              value: parsed.fields,
            }),
            summary: parsed.summary,
            progressMade: true,
          };
        },
      },
      {
        name: "propose_profile_operations",
        description:
          "Universal profile proposal path: submit one or more schema-valid profile patch operations of any kind (scalar or list field replacements, record upserts or removals, review resolutions) and the runtime wraps them into a single review-only patch group, assigning the id, needs_review apply mode, and timestamp itself.",
        inputSchema: ProposeOperationsInputSchema,
        parameters: jsonObject(
          {
            summary: { type: "string" },
            operations: {
              type: "array",
              minItems: 1,
              items: { type: "object", additionalProperties: true },
              description:
                "Each entry carries an operation discriminator (for example replace_identity_fields, upsert_experience_record, reorder_education_records, remove_link_record, remove_profile_list_entries, resolve_review_items, set_resume_approach) plus its payload: value, record, recordId, orderedRecordIds, field with values, or reviewItemIds with resolutionStatus. set_resume_approach takes value original_resume, conservative, balanced or aggressive. To reorder education, pass every existing education id exactly once in orderedRecordIds. To take one skill, saved location, or target role out of a list, use remove_profile_list_entries with the field and the exact entries to remove; never resend the whole list to drop one item, and never remove an entry the person did not name.",
            },
          },
          ["summary", "operations"],
        ),
        permission: "draft_write",
        execute(toolInput, context) {
          const parsed = ProposeOperationsInputSchema.parse(toolInput);
          return {
            draft: {
              ...context.draft,
              patchGroups: [
                ...context.draft.patchGroups,
                createRuntimeOwnedPatchGroup(
                  context.draft,
                  parsed.summary,
                  parsed.operations,
                ),
              ],
            },
            summary: parsed.summary,
            progressMade: true,
          };
        },
      },
      {
        name: "validate_profile_draft",
        description:
          "Validate the complete temporary profile proposal and return exact repair errors.",
        inputSchema: EmptyInputSchema,
        parameters: jsonObject({}),
        permission: "read",
        execute(_toolInput, context) {
          const parsed = ProfileCopilotReplySchema.safeParse(context.draft);
          return {
            summary: parsed.success
              ? "Profile proposal is valid"
              : "Profile proposal needs repair",
            validationIssues: parsed.success ? [] : zodIssues(parsed.error),
            progressMade: false,
          };
        },
      },
      {
        name: "finish_task",
        description: "Finish only after the profile proposal validates.",
        inputSchema: EmptyInputSchema,
        parameters: jsonObject({}),
        permission: "read",
        execute() {
          return { summary: "Finish requested", finish: true };
        },
      },
    ],
    validate: (draft) => {
      const parsed = ProfileCopilotReplySchema.safeParse(draft);
      return parsed.success ? [] : zodIssues(parsed.error);
    },
    buildContext: ({ state, draft, validationIssues }) =>
      compactOpenAiCompatibleUserPayload({
        operation: "reviseCandidateProfile",
        modelContextWindowTokens: clientContextWindowTokens(input.client),
        systemPrompt: "Profile Copilot tool task",
        userPayload: jsonSafe({
          request: state.request,
          recentConversation: state.recentConversation ?? [],
          conversationFacts: state.conversationFacts ?? [],
          context: state.context,
          // The saved resume level, Original included; the prompt names this
          // field, and searchPreferences alone reads as Light on Original.
          resumeApproach: state.resumeApproach ?? null,
          profile: withFormattedProofBank(state.profile),
          searchPreferences: state.searchPreferences,
          relevantReviewItems: state.relevantReviewItems,
          currentDraft: draft,
          validationIssues,
        }),
      }),
  });

  return ProfileCopilotReplySchema.parse({
    ...result.draft,
    executionReceipt: result.receipt,
  });
}

const ResumeEntrySummaryInputSchema = z.object({
  sectionId: z.string().trim().min(1),
  entryId: z.string().trim().min(1),
  newText: z.string().trim().min(1),
});
const ResumeItemIncludedInputSchema = z.object({
  sectionId: z.string().trim().min(1),
  entryId: z.string().trim().min(1).nullish(),
  bulletId: z.string().trim().min(1).nullish(),
  included: z.boolean(),
});
const ResumeInsertBulletInputSchema = z.object({
  sectionId: z.string().trim().min(1),
  entryId: z.string().trim().min(1).nullish(),
  newText: z.string().trim().min(1),
  anchorBulletId: z.string().trim().min(1).nullish(),
  position: z.enum(["before", "after"]).nullish(),
});
const ResumeMoveBulletInputSchema = z.object({
  sectionId: z.string().trim().min(1),
  entryId: z.string().trim().min(1).nullish(),
  bulletId: z.string().trim().min(1),
  anchorBulletId: z.string().trim().min(1).nullish(),
  position: z.enum(["before", "after"]).nullish(),
});
const ResumePatchIdInputSchema = z.object({
  patchId: z.string().trim().min(1),
});

/**
 * A wrong id or a locked target is the model's to repair: the message names
 * the valid ids and the "Invalid" prefix keeps the run going instead of
 * ending it as a permanent failure with nothing to show.
 */
function invalidResumeTarget(message: string): Error {
  return new Error(`Invalid target: ${message}`);
}

type ResumeEditSection = ReviseResumeDraftInput["draft"]["sections"][number];

function requireEditableResumeSection(
  draft: ReviseResumeDraftInput["draft"],
  sectionId: string,
): ResumeEditSection {
  const section = draft.sections.find(
    (candidate) => candidate.id === sectionId,
  );
  if (!section) {
    throw invalidResumeTarget(
      `section '${sectionId}' does not exist. Section ids: ${draft.sections.map((candidate) => candidate.id).join(", ") || "none"}.`,
    );
  }
  if (section.locked) {
    throw invalidResumeTarget(
      `the ${section.label} section is locked by the person, so it cannot be changed. Say so in the response.`,
    );
  }
  return section;
}

function requireEditableResumeEntry(
  section: ResumeEditSection,
  entryId: string,
): ResumeEditSection["entries"][number] {
  const entry = section.entries.find((candidate) => candidate.id === entryId);
  if (!entry) {
    throw invalidResumeTarget(
      `entry '${entryId}' is not in section '${section.id}'. Entry ids in this section: ${section.entries.map((candidate) => candidate.id).join(", ") || "none"}.`,
    );
  }
  if (entry.locked) {
    throw invalidResumeTarget(
      `this entry is locked by the person, so it cannot be changed. Say so in the response.`,
    );
  }
  return entry;
}

function requireEditableResumeBullet(
  section: ResumeEditSection,
  entryId: string | null | undefined,
  bulletId: string,
): ResumeEditSection["bullets"][number] {
  const collection = entryId
    ? requireEditableResumeEntry(section, entryId).bullets
    : section.bullets;
  const bullet = collection.find((candidate) => candidate.id === bulletId);
  if (!bullet) {
    throw invalidResumeTarget(
      `bullet '${bulletId}' is not in ${entryId ? `entry '${entryId}'` : `the top level of section '${section.id}'`}. Bullet ids there: ${collection.map((candidate) => candidate.id).join(", ") || "none"}.${entryId ? "" : ` Entries in this section: ${section.entries.map((candidate) => candidate.id).join(", ") || "none"}.`}`,
    );
  }
  if (bullet.locked) {
    throw invalidResumeTarget(
      "this bullet is locked by the person, so it cannot be changed. Say so in the response.",
    );
  }
  return bullet;
}

function nextResumeEditPatchId(patches: readonly ResumeDraftPatch[]): string {
  const highest = patches.reduce((max, patch) => {
    const match = /^resume_patch_(\d+)$/u.exec(patch.id);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return `resume_patch_${highest + 1}`;
}

/**
 * A second change to the same text replaces the first instead of stacking on
 * it: that is how the model repairs a flagged wording, and two patches on one
 * line would otherwise both be shown and the first one blamed.
 */
function withResumeEditPatch(
  patches: readonly ResumeDraftPatch[],
  patch: ResumeDraftPatch,
): ResumeDraftPatch[] {
  const replaceable = new Set([
    "replace_section_text",
    "replace_entry_summary",
    "update_bullet",
    "toggle_include",
    "move_bullet",
  ]);
  const kept = replaceable.has(patch.operation)
    ? patches.filter(
        (existing) =>
          !(
            existing.operation === patch.operation &&
            existing.targetSectionId === patch.targetSectionId &&
            (existing.targetEntryId ?? null) ===
              (patch.targetEntryId ?? null) &&
            (existing.targetBulletId ?? null) === (patch.targetBulletId ?? null)
          ),
      )
    : [...patches];
  return [...kept, patch];
}

export async function runResumeEditAgentTask(input: {
  client: AgentCapableJobFinderAiClient;
  request: ReviseResumeDraftInput;
}): Promise<ResumeAssistantReply> {
  const initialDraft: ResumeAssistantReply = {
    content:
      "I am reviewing the requested résumé change against the saved evidence.",
    patches: [],
  };
  const aggressive = input.request.tailoringStrength === "aggressive";
  const readableContext = (state: ReviseResumeDraftInput) => {
    const asOfDate = new Date().toISOString().slice(0, 10);
    return {
      asOfDate,
      draftTimeline: buildDraftTimelineFacts(state.draft.sections, asOfDate),
      request: state.request,
      recentConversation: state.recentConversation ?? [],
      linesToConfirm: state.linesToConfirm ?? null,
      draft: state.draft,
      job: state.job,
      // The level by the name the person sees in the app.
      resumeLevel:
        state.tailoringStrength === "aggressive"
          ? "Aggressive"
          : state.tailoringStrength === "balanced"
            ? "Tailored"
            : state.tailoringStrength === "conservative"
              ? "Light"
              : null,
      currentPageCount: state.currentPageCount ?? null,
      availableTemplates: state.availableTemplates ?? [],
      currentTemplateId: state.draft.templateId,
      // The name the studio shows; the model called "classic_ats" "Classic
      // ATS" while the studio said "Chronology Classic".
      currentTemplateLabel:
        (state.availableTemplates ?? []).find(
          (template) => template.id === state.draft.templateId,
        )?.label ?? null,
      validationIssues: state.validationIssues ?? [],
      researchContext: state.researchContext ?? null,
    };
  };
  const addPatch = (
    context: { draft: ResumeAssistantReply; state: ReviseResumeDraftInput },
    fields: Partial<ResumeDraftPatch> &
      Pick<ResumeDraftPatch, "operation" | "targetSectionId">,
    summary: string,
  ) => {
    const patch = ResumeDraftPatchSchema.parse({
      id: nextResumeEditPatchId(context.draft.patches),
      draftId: context.state.draft.id,
      appliedAt: new Date().toISOString(),
      origin: "assistant",
      ...fields,
    });
    return {
      draft: {
        ...context.draft,
        patches: withResumeEditPatch(context.draft.patches, patch),
      },
      summary: `${summary} (${patch.id})`,
      progressMade: true,
    };
  };
  const systemPrompt = [
    "You are the Assistant inside the person's Resume Studio for one job. You edit this job's résumé draft through tools, not a final JSON response. Every change you make is a proposal the person accepts or rejects with one press.",
    "recentConversation holds the last turns of this thread, oldest first, with each proposal's changes and status (waiting_for_review, accepted, rejected). Read the new request against it: 'do it', 'yes', 'go ahead', 'the second one' or 'that' refer to what was just said or proposed. When the person agrees to changes you described in words, make those changes now. When they pick some of several changes, propose only those. Never answer a follow-up by asking what they meant when the conversation already says it.",
    "Prefer replace_resume_section_text for section prose, replace_resume_entry_summary for a role's summary line, update_resume_bullet for one bullet (top-level or in an entry), insert_resume_bullet to add a bullet or skill, move_resume_bullet to reorder bullets or skills, and set_resume_item_included to hide or show a bullet, a skill, or a whole entry such as a role. A second change to the same text replaces your first one; remove_resume_patch drops a change. Use add_resume_patch only when no dedicated tool fits. You cannot reorder whole entries, change dates, or switch templates.",
    aggressive
      ? (describeAggressiveResumeEditPolicy(
          input.request.tailoringStrength,
        ) ?? "")
      : "This is a Light or Tailored resume: never state a fact, metric, employer, tool, or date that the saved evidence does not carry. Job-only wording is not candidate evidence. If part of a request asks for one, do the grounded part and say plainly in the response which part you did not do and why.",
    "The person's own statements in this conversation are evidence. Use them alongside the saved records and selected tailoring level. Resolve unsupported wording in your proposal and explain any part of the request you couldn't support. Never ask the person to certify individual lines.",
    "Use asOfDate and draftTimeline (including each role's status and datedSkillSpans) when checking durations and verb tense: separate whole-career experience from time in a specific role, task, or tool (never attach a whole-career year count to a tool named only in a narrower role span), use past tense for every bullet and summary in ended roles (status 'ended' / isCurrent false), preserve distinct prior achievements and hard numbers when tightening, keep methods technically coherent, and keep real metrics tied to the recorded action that produced them.",
    "validate_resume_draft returns facts about the proposed edits. Existing linesToConfirm are historical notes. They do not require a separate approval step.",
    "Only suggest changes you can make with these tools. When the person asks what you would change, make the changes as proposals instead of only describing them, unless no safe improvement exists; then say so plainly. Never tell the person to do something you could do yourself. For something you cannot do, say plainly that you cannot do it here and name the studio control that does it: dates are the Start date and End date fields on that role under Edit resume, Experience; the template is Change template; a role's position is its Move up and Move down buttons. Name templates by their label (currentTemplateLabel, availableTemplates), never by id.",
    "currentPageCount is how many pages the draft rendered to when last measured (null when unknown). measure_resume_pages renders the draft your changes would produce and returns the real page count: use it for any request about length or pages, before and after your changes. If the draft already fits, say so and change nothing. To make it shorter, hide the weakest bullets or trim wording; do not hide the person's only role.",
    "Keep the response short and plain: what you changed, and anything you did not do and why. Do not touch locked content.",
  ]
    .filter((line) => line.length > 0)
    .join(" ");
  const result = await runAgentTask({
    ...(input.request.signal ? { signal: input.request.signal } : {}),
    taskId: `resume_edit_${Date.now()}`,
    capability: "guided_resume_edits",
    systemPrompt,
    state: input.request,
    initialDraft,
    model: createModelAdapter(
      input.client,
      modelConversationKeys.resumeForJob(input.request.job),
      { stableSystem: systemPrompt },
    ),
    tools: [
      {
        name: "read_resume_context",
        description:
          "Read the request, the recent conversation, the résumé draft with its ids, the job, the resume level, the page count, and research context.",
        inputSchema: EmptyInputSchema,
        parameters: jsonObject({}),
        permission: "read",
        parallelSafe: true,
        execute(_toolInput, context) {
          return {
            summary: "Résumé context",
            value: jsonSafe(readableContext(context.state)),
          };
        },
      },
      {
        name: "set_response_content",
        description:
          "Set the short reply shown to the person: what you changed, and anything you did not do and why.",
        inputSchema: ContentInputSchema,
        parameters: jsonObject({ content: { type: "string" } }, ["content"]),
        permission: "draft_write",
        execute(toolInput, context) {
          const parsed = ContentInputSchema.parse(toolInput);
          return {
            draft: { ...context.draft, content: parsed.content },
            summary: "Response content updated",
            progressMade: context.draft.content !== parsed.content,
          };
        },
      },
      {
        name: "replace_resume_section_text",
        description:
          "Propose new text for one unlocked prose section such as the summary. Replaces any earlier change you made to the same section.",
        inputSchema: ResumeSectionTextInputSchema,
        parameters: jsonObject(
          {
            sectionId: { type: "string" },
            newText: { type: "string" },
          },
          ["sectionId", "newText"],
        ),
        permission: "draft_write",
        execute(toolInput, context) {
          const parsed = ResumeSectionTextInputSchema.parse(toolInput);
          const section = requireEditableResumeSection(
            context.state.draft,
            parsed.sectionId,
          );
          return addPatch(
            context,
            {
              operation: "replace_section_text",
              targetSectionId: section.id,
              newText: parsed.newText,
            },
            `Proposed a replacement for ${section.label}`,
          );
        },
      },
      {
        name: "replace_resume_entry_summary",
        description:
          "Propose a new summary line for one entry, such as a role's description under Experience.",
        inputSchema: ResumeEntrySummaryInputSchema,
        parameters: jsonObject(
          {
            sectionId: { type: "string" },
            entryId: { type: "string" },
            newText: { type: "string" },
          },
          ["sectionId", "entryId", "newText"],
        ),
        permission: "draft_write",
        execute(toolInput, context) {
          const parsed = ResumeEntrySummaryInputSchema.parse(toolInput);
          const section = requireEditableResumeSection(
            context.state.draft,
            parsed.sectionId,
          );
          const entry = requireEditableResumeEntry(section, parsed.entryId);
          return addPatch(
            context,
            {
              operation: "replace_entry_summary",
              targetSectionId: section.id,
              targetEntryId: entry.id,
              newText: parsed.newText,
            },
            `Proposed a new summary for ${entry.title ?? section.label}`,
          );
        },
      },
      {
        name: "update_resume_bullet",
        description:
          "Propose a rewrite of one bullet. Give entryId for a bullet inside an entry; leave it out for a top-level bullet such as one skill.",
        inputSchema: ResumeBulletTextInputSchema,
        parameters: jsonObject(
          {
            sectionId: { type: "string" },
            entryId: { type: ["string", "null"] },
            bulletId: { type: "string" },
            newText: { type: "string" },
          },
          ["sectionId", "bulletId", "newText"],
        ),
        permission: "draft_write",
        execute(toolInput, context) {
          const parsed = ResumeBulletTextInputSchema.parse(toolInput);
          const section = requireEditableResumeSection(
            context.state.draft,
            parsed.sectionId,
          );
          const bullet = requireEditableResumeBullet(
            section,
            parsed.entryId,
            parsed.bulletId,
          );
          return addPatch(
            context,
            {
              operation: "update_bullet",
              targetSectionId: section.id,
              targetEntryId: parsed.entryId ?? null,
              targetBulletId: bullet.id,
              newText: parsed.newText,
            },
            `Proposed a rewrite of one bullet in ${section.label}`,
          );
        },
      },
      {
        name: "insert_resume_bullet",
        description:
          "Propose a new bullet: a skill or keyword at the top level of a section, or a bullet inside an entry. Without anchorBulletId it goes last.",
        inputSchema: ResumeInsertBulletInputSchema,
        parameters: jsonObject(
          {
            sectionId: { type: "string" },
            entryId: { type: ["string", "null"] },
            newText: { type: "string" },
            anchorBulletId: { type: ["string", "null"] },
            position: {
              type: ["string", "null"],
              enum: ["before", "after", null],
            },
          },
          ["sectionId", "newText"],
        ),
        permission: "draft_write",
        execute(toolInput, context) {
          const parsed = ResumeInsertBulletInputSchema.parse(toolInput);
          const section = requireEditableResumeSection(
            context.state.draft,
            parsed.sectionId,
          );
          if (parsed.entryId)
            requireEditableResumeEntry(section, parsed.entryId);
          if (parsed.anchorBulletId) {
            requireEditableResumeBullet(
              section,
              parsed.entryId,
              parsed.anchorBulletId,
            );
          }
          return addPatch(
            context,
            {
              operation: "insert_bullet",
              targetSectionId: section.id,
              targetEntryId: parsed.entryId ?? null,
              anchorBulletId: parsed.anchorBulletId ?? null,
              position: parsed.anchorBulletId
                ? (parsed.position ?? "after")
                : null,
              newText: parsed.newText,
            },
            `Proposed a new bullet in ${section.label}`,
          );
        },
      },
      {
        name: "move_resume_bullet",
        description:
          "Propose moving one bullet or skill before or after another in the same list. Without anchorBulletId it moves to the end.",
        inputSchema: ResumeMoveBulletInputSchema,
        parameters: jsonObject(
          {
            sectionId: { type: "string" },
            entryId: { type: ["string", "null"] },
            bulletId: { type: "string" },
            anchorBulletId: { type: ["string", "null"] },
            position: {
              type: ["string", "null"],
              enum: ["before", "after", null],
            },
          },
          ["sectionId", "bulletId"],
        ),
        permission: "draft_write",
        execute(toolInput, context) {
          const parsed = ResumeMoveBulletInputSchema.parse(toolInput);
          const section = requireEditableResumeSection(
            context.state.draft,
            parsed.sectionId,
          );
          const bullet = requireEditableResumeBullet(
            section,
            parsed.entryId,
            parsed.bulletId,
          );
          if (parsed.anchorBulletId) {
            requireEditableResumeBullet(
              section,
              parsed.entryId,
              parsed.anchorBulletId,
            );
          }
          return addPatch(
            context,
            {
              operation: "move_bullet",
              targetSectionId: section.id,
              targetEntryId: parsed.entryId ?? null,
              targetBulletId: bullet.id,
              anchorBulletId: parsed.anchorBulletId ?? null,
              position: parsed.anchorBulletId
                ? (parsed.position ?? "before")
                : null,
            },
            `Proposed moving "${bullet.text}"`,
          );
        },
      },
      {
        name: "set_resume_item_included",
        description:
          "Propose hiding or showing existing content: give bulletId for one bullet or skill (with entryId when it sits in an entry), or only entryId for a whole entry such as a role. This never creates a new fact.",
        inputSchema: ResumeItemIncludedInputSchema,
        parameters: jsonObject(
          {
            sectionId: { type: "string" },
            entryId: { type: ["string", "null"] },
            bulletId: { type: ["string", "null"] },
            included: { type: "boolean" },
          },
          ["sectionId", "included"],
        ),
        permission: "draft_write",
        execute(toolInput, context) {
          const parsed = ResumeItemIncludedInputSchema.parse(toolInput);
          const section = requireEditableResumeSection(
            context.state.draft,
            parsed.sectionId,
          );
          if (!parsed.bulletId && !parsed.entryId) {
            throw invalidResumeTarget(
              "give a bulletId, an entryId, or both. To hide a whole section, hide each of its entries or bullets.",
            );
          }
          const label = parsed.bulletId
            ? requireEditableResumeBullet(
                section,
                parsed.entryId,
                parsed.bulletId,
              ).text
            : (requireEditableResumeEntry(section, parsed.entryId!).title ??
              section.label);
          return addPatch(
            context,
            {
              operation: "toggle_include",
              targetSectionId: section.id,
              targetEntryId: parsed.entryId ?? null,
              targetBulletId: parsed.bulletId ?? null,
              newIncluded: parsed.included,
            },
            `${parsed.included ? "Showed" : "Hid"} ${label}`,
          );
        },
      },
      {
        name: "set_resume_bullet_included",
        description:
          "Older name for set_resume_item_included with a top-level bullet: show or hide one existing skill or keyword.",
        inputSchema: ResumeBulletIncludedInputSchema,
        parameters: jsonObject(
          {
            sectionId: { type: "string" },
            bulletId: { type: "string" },
            included: { type: "boolean" },
          },
          ["sectionId", "bulletId", "included"],
        ),
        permission: "draft_write",
        execute(toolInput, context) {
          const parsed = ResumeBulletIncludedInputSchema.parse(toolInput);
          const section = requireEditableResumeSection(
            context.state.draft,
            parsed.sectionId,
          );
          const bullet = requireEditableResumeBullet(
            section,
            null,
            parsed.bulletId,
          );
          return addPatch(
            context,
            {
              operation: "toggle_include",
              targetSectionId: section.id,
              targetBulletId: bullet.id,
              newIncluded: parsed.included,
            },
            `${parsed.included ? "Showed" : "Hid"} ${bullet.text}`,
          );
        },
      },
      {
        name: "measure_resume_pages",
        description:
          "Render the draft your current changes would produce to the application PDF and return its page count and the planned page count. Takes several seconds.",
        inputSchema: EmptyInputSchema,
        parameters: jsonObject({}),
        permission: "read",
        async execute(_toolInput, context) {
          if (!context.state.measurePages) {
            return {
              summary: "Page count is not available here",
              value: { pageCount: null },
            };
          }
          const measured = await context.state.measurePages(
            context.draft.patches,
          );
          return {
            summary:
              measured.pageCount === null
                ? "The page count could not be measured"
                : `Renders to ${measured.pageCount} page${measured.pageCount === 1 ? "" : "s"} (planned ${measured.targetPageCount})`,
            value: {
              ...measured,
              measuredWithChanges: context.draft.patches.map(
                (patch) => patch.id,
              ),
            },
          };
        },
      },
      {
        name: "remove_resume_patch",
        description: "Drop one of your proposed changes by its patch id.",
        inputSchema: ResumePatchIdInputSchema,
        parameters: jsonObject({ patchId: { type: "string" } }, ["patchId"]),
        permission: "draft_write",
        execute(toolInput, context) {
          const parsed = ResumePatchIdInputSchema.parse(toolInput);
          if (
            !context.draft.patches.some((patch) => patch.id === parsed.patchId)
          ) {
            throw invalidResumeTarget(
              `no proposed change has id '${parsed.patchId}'. Proposed change ids: ${context.draft.patches.map((patch) => patch.id).join(", ") || "none"}.`,
            );
          }
          return {
            draft: {
              ...context.draft,
              patches: context.draft.patches.filter(
                (patch) => patch.id !== parsed.patchId,
              ),
            },
            summary: `Removed ${parsed.patchId}`,
            progressMade: true,
          };
        },
      },
      {
        name: "add_resume_patch",
        description: "Add one bounded patch when no dedicated tool fits.",
        inputSchema: ResumePatchInputSchema,
        parameters: jsonObject(
          { patch: { type: "object", additionalProperties: true } },
          ["patch"],
        ),
        permission: "draft_write",
        execute(toolInput, context) {
          const parsed = ResumePatchInputSchema.parse(toolInput);
          const patch: ResumeDraftPatch = {
            ...parsed.patch,
            draftId: context.state.draft.id,
            origin: "assistant",
          };
          const missing = describeMissingPatchFields(patch);
          if (missing) {
            throw new Error(missing);
          }
          return {
            draft: {
              ...context.draft,
              patches: withResumeEditPatch(context.draft.patches, patch),
            },
            summary: `Added one résumé patch (${patch.id})`,
            progressMade: true,
          };
        },
      },
      {
        name: "validate_resume_draft",
        description:
          "Inspect the reply shape and any available findings on the proposed edits.",
        inputSchema: EmptyInputSchema,
        parameters: jsonObject({}),
        permission: "read",
        async execute(_toolInput, context) {
          const parsed = ResumeAssistantReplySchema.safeParse(context.draft);
          if (!parsed.success) {
            return {
              summary: "Résumé proposal needs repair",
              validationIssues: zodIssues(parsed.error),
            };
          }
          if (context.draft.patches.length === 0) {
            return {
              summary:
                "No proposed changes, so nothing was checked. This says nothing about lines already on the resume: their status is in validationIssues from read_resume_context.",
              value: { proposedChanges: 0 },
            };
          }
          const check = await input.request.checkProposal?.(
            context.draft.patches,
          );
          return {
            summary: check?.applyError
              ? "A proposed edit could not be applied"
              : check
                ? "Here are the findings for the proposed edits"
                : "The proposed edits have a valid shape",
            value: check ?? { proposedChanges: context.draft.patches.length },
          };
        },
      },
      {
        name: "finish_task",
        description: "Finish with the current proposal and response.",
        inputSchema: EmptyInputSchema,
        parameters: jsonObject({}),
        permission: "read",
        execute() {
          return { summary: "Finish requested", finish: true };
        },
      },
    ],
    validate: (draft) => {
      const parsed = ResumeAssistantReplySchema.safeParse(draft);
      return parsed.success ? [] : zodIssues(parsed.error);
    },
    buildContext: ({ state, draft, validationIssues }) =>
      compactOpenAiCompatibleUserPayload({
        operation: "reviseResumeDraft",
        modelContextWindowTokens: clientContextWindowTokens(input.client),
        systemPrompt: "Guided résumé edit tool task",
        userPayload: jsonSafe({
          ...readableContext(state),
          priorValidationIssues: state.validationIssues,
          currentProposal: draft,
          validationIssues,
        }),
      }),
  });

  return ResumeAssistantReplySchema.parse({
    ...result.draft,
    executionReceipt: result.receipt,
  });
}
