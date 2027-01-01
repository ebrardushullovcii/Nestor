import type { AgentTaskTool } from "@nestor/agent-runtime";
import { z } from "zod";
import type { ResumeAssistantReply, ReviseResumeDraftInput } from "../shared";
import { jsonObject } from "./assistant-model-adapter";
import { ResumeBulletIncludedInputSchema } from "./resume-task-inputs";
import type { ResumeEditToolState } from "./resume-edit-context";

const ResumeItemIncludedInputSchema = z.object({
  sectionId: z.string().trim().min(1),
  entryId: z.string().trim().min(1).nullish(),
  bulletId: z.string().trim().min(1).nullish(),
  included: z.boolean(),
});

/**
 * A wrong id or a locked target is the model's to repair: the message names
 * the valid ids and the "Invalid" prefix keeps the run going instead of
 * ending it as a permanent failure with nothing to show.
 */
export function invalidResumeTarget(message: string): Error {
  return new Error(`Invalid target: ${message}`);
}

type ResumeEditSection = ReviseResumeDraftInput["draft"]["sections"][number];

export function requireEditableResumeSection(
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

export function requireEditableResumeEntry(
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

export function requireEditableResumeBullet(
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

export function changeResumeVisibilityTools(
  state: ResumeEditToolState,
): AgentTaskTool<ReviseResumeDraftInput, ResumeAssistantReply, unknown>[] {
  const { addPatch } = state;
  return [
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
  ];
}
