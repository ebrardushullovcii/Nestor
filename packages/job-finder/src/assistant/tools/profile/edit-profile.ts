import {
  unknownProfileFields,
  profileOperationJsonSchema,
} from "./profile-operation-schema";
import { setupReadiness, basics, preferences } from "./profile-read-sections";
import { findBulletsOnTwoCards } from "@nestor/ai-providers";
import {
  ProfileCopilotPatchOperationSchema,
  type AssistantChangeEntry,
  type AssistantChangeTarget,
  type AssistantMessagePart,
  type CandidateProfile,
  type ProfileCopilotPatchOperation,
} from "@nestor/contracts";
import { z } from "zod";
import { plainFieldName } from "../../profile-field-labels";
import { profileProposalPreview } from "../../turns/proposal-preview";
import {
  AssistantToolError,
  argText,
  defineTool,
  describeZodIssues,
  json,
  type AssistantToolContext,
} from "../../turns/tool-kit";
import { plural } from "../job-and-tool-display";

/** Top-level profile fields an operation writes, in the editor's field names. */
function fieldsTouchedByOperation(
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
    default:
      return fieldsTouchedByRecordOperation(operation);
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

function fieldsTouchedByRecordOperation(
  operation: Extract<
    ProfileCopilotPatchOperation,
    {
      operation:
        | "upsert_experience_record"
        | "remove_experience_record"
        | "upsert_education_record"
        | "remove_education_record"
        | "reorder_education_records"
        | "upsert_certification_record"
        | "remove_certification_record"
        | "upsert_project_record"
        | "remove_project_record"
        | "upsert_link_record"
        | "remove_link_record"
        | "upsert_language_record"
        | "remove_language_record"
        | "upsert_proof_point"
        | "remove_proof_point"
        | "resolve_review_items";
    }
  >,
): string[] {
  switch (operation.operation) {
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
