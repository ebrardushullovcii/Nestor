import { ResumeDraftPatchSchema } from "@nestor/contracts";
import { z } from "zod";

/** The same non-empty prose shapes that parseEvidenceLinkedText reads. */
export const resumeProseParameters = {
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

export const resumeEntryProseParameters = {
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

export const ContentInputSchema = z.object({
  content: z.string().trim().min(1),
});

export const ResumePatchInputSchema = z.object({
  patch: ResumeDraftPatchSchema,
});

export const ResumeSectionTextInputSchema = z.object({
  sectionId: z.string().trim().min(1),
  newText: z.string().trim().min(1),
});

export const ResumeBulletTextInputSchema = z.object({
  sectionId: z.string().trim().min(1),
  entryId: z.string().trim().min(1).nullish(),
  bulletId: z.string().trim().min(1),
  newText: z.string().trim().min(1),
});

export const ResumeBulletIncludedInputSchema = z.object({
  sectionId: z.string().trim().min(1),
  bulletId: z.string().trim().min(1),
  included: z.boolean(),
});

export const ResumeGenerationProposalInputSchema = z.object({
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

export const EmptyInputSchema = z.object({});
