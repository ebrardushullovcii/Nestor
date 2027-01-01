import type { AgentTaskTool } from "@nestor/agent-runtime";
import type { ResumeDraftPatch } from "@nestor/contracts";
import { z } from "zod";
import {
  ResumeAssistantReplySchema,
  type ResumeAssistantReply,
  type ReviseResumeDraftInput,
} from "../shared";
import { jsonObject, zodIssues } from "./assistant-model-adapter";
import { ResumePatchInputSchema, EmptyInputSchema } from "./resume-task-inputs";
import { withResumeEditPatch } from "./resume-edit-context";
import { invalidResumeTarget } from "./resume-edit-visibility-tools";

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

const ResumePatchIdInputSchema = z.object({
  patchId: z.string().trim().min(1),
});

export function reviewResumeEditTools(request: ReviseResumeDraftInput): AgentTaskTool<
  ReviseResumeDraftInput,
  ResumeAssistantReply,
  unknown
>[] {
  return [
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
            measuredWithChanges: context.draft.patches.map((patch) => patch.id),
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
        const check = await request.checkProposal?.(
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
  ];
}
