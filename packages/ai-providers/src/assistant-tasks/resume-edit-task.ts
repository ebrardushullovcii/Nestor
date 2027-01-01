import { runAgentTask } from "@nestor/agent-runtime";
import {
  ResumeDraftPatchSchema,
  type ResumeDraftPatch,
} from "@nestor/contracts";
import { z } from "zod";
import {
  ResumeAssistantReplySchema,
  type AgentCapableJobFinderAiClient,
  type ResumeAssistantReply,
  type ReviseResumeDraftInput,
} from "../shared";
import {
  buildDraftTimelineFacts,
  describeAggressiveResumeEditPolicy,
} from "../resume-generation-grounding";
import { compactOpenAiCompatibleUserPayload } from "../openai-compatible-request-compaction";
import { modelConversationKeys } from "../model-request-identity";
import {
  jsonObject,
  jsonSafe,
  clientContextWindowTokens,
  createModelAdapter,
  zodIssues,
} from "./assistant-model-adapter";
import {
  ContentInputSchema,
  ResumePatchInputSchema,
  ResumeSectionTextInputSchema,
  ResumeBulletTextInputSchema,
  ResumeBulletIncludedInputSchema,
} from "./resume-generation-task";
import { EmptyInputSchema } from "../agent-capabilities";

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
