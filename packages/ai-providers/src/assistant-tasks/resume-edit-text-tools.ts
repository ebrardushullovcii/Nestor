import type { AgentTaskTool } from "@nestor/agent-runtime";
import { z } from "zod";
import type { ResumeAssistantReply, ReviseResumeDraftInput } from "../shared";
import { jsonObject } from "./assistant-model-adapter";
import {
  ResumeSectionTextInputSchema,
  ResumeBulletTextInputSchema,
} from "./resume-task-inputs";
import type { ResumeEditToolState } from "./resume-edit-context";

import {
  requireEditableResumeSection,
  requireEditableResumeEntry,
  requireEditableResumeBullet,
} from "./resume-edit-visibility-tools";

const ResumeEntrySummaryInputSchema = z.object({
  sectionId: z.string().trim().min(1),
  entryId: z.string().trim().min(1),
  newText: z.string().trim().min(1),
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

export function changeResumeTextTools(
  state: ResumeEditToolState,
): AgentTaskTool<ReviseResumeDraftInput, ResumeAssistantReply, unknown>[] {
  const { addPatch } = state;
  return [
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
        if (parsed.entryId) requireEditableResumeEntry(section, parsed.entryId);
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
  ];
}
