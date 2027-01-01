import {
  type ResumeImportFieldCandidateDraft,
  AgentProviderStatusSchema,
  ResumeImportFieldCandidateDraftSchema,
} from "@nestor/contracts";
import {
  type ExtractResumeVisionInput,
  ResumeVisionExtractionResultSchema,
  type ResumeVisionProvider,
} from "../model-resume-import/resume-import";
import { buildCandidateConfidenceBreakdown } from "../model-resume-import/resume-import-helpers";

function inferFullNameFromText(text: string): string | null {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const topLines = lines.slice(0, 10);
  const resumeHeadings =
    /^(?:about(?: me)?|profile|summary|professional summary|skills|technical skills|work experience|experience|education|certifications?|projects|languages)$/i;
  const roleOrContactTerms =
    /\b(?:engineer|developer|designer|manager|director|analyst|consultant|specialist|officer|architect|lead|senior|staff|principal|intern|email|phone|linkedin|github|portfolio|address|remote)\b/i;

  return (
    topLines.find((line) => {
      if (
        line.length > 56 ||
        /[@\d]|https?:\/\//i.test(line) ||
        resumeHeadings.test(line)
      ) {
        return false;
      }

      if (roleOrContactTerms.test(line)) {
        return false;
      }

      const parts = line.split(/\s+/).filter(Boolean);
      return (
        parts.length >= 2 &&
        parts.length <= 4 &&
        parts.every((part) => /^[A-Z][A-Za-z.'-]*$/.test(part))
      );
    }) ?? null
  );
}

function inferEmailFromText(text: string): string | null {
  return text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] ?? null;
}

function createDeterministicVisionCandidates(
  input: ExtractResumeVisionInput,
): ResumeImportFieldCandidateDraft[] {
  const text = input.documentBundle.fullText ?? "";
  const firstPage = input.visionArtifact.pages[0] ?? null;
  const visualEvidence = firstPage
    ? [
        {
          branch: "vision" as const,
          sourceFileKind: firstPage.sourceFileKind,
          pageNumber: firstPage.pageNumber,
          regionHint: "top of rendered resume preview",
          confidence: 0.72,
          uncertaintyNotes: ["deterministic_visual_preview_text_fallback"],
        },
      ]
    : [];
  const drafts: ResumeImportFieldCandidateDraft[] = [];
  const fullName = inferFullNameFromText(text);
  const email = inferEmailFromText(text);

  if (fullName) {
    drafts.push(
      ResumeImportFieldCandidateDraftSchema.parse({
        target: { section: "identity", key: "fullName", recordId: null },
        label: "Full name",
        value: fullName,
        normalizedValue: fullName,
        valuePreview: fullName,
        evidenceText: fullName,
        sourceBlockIds: input.documentBundle.blocks
          .slice(0, 2)
          .map((block) => block.id),
        confidence: 0.72,
        notes: ["deterministic_vision_preview"],
        alternatives: [],
        visualEvidence,
        confidenceBreakdown: buildCandidateConfidenceBreakdown({
          candidate: {
            target: { section: "identity", key: "fullName", recordId: null },
            confidence: 0.72,
            sourceBlockIds: input.documentBundle.blocks
              .slice(0, 2)
              .map((block) => block.id),
          },
          bundle: input.documentBundle,
          normalizationRisk: 0.2,
          conflictRisk: 0.18,
        }),
      }),
    );
  }

  if (email) {
    drafts.push(
      ResumeImportFieldCandidateDraftSchema.parse({
        target: { section: "contact", key: "email", recordId: null },
        label: "Email",
        value: email,
        normalizedValue: email,
        valuePreview: email,
        evidenceText: email,
        sourceBlockIds: input.documentBundle.blocks
          .filter((block) => block.text.includes(email))
          .map((block) => block.id),
        confidence: 0.74,
        notes: ["deterministic_vision_preview"],
        alternatives: [],
        visualEvidence,
        confidenceBreakdown: buildCandidateConfidenceBreakdown({
          candidate: {
            target: { section: "contact", key: "email", recordId: null },
            confidence: 0.74,
            sourceBlockIds: input.documentBundle.blocks
              .filter((block) => block.text.includes(email))
              .map((block) => block.id),
          },
          bundle: input.documentBundle,
          normalizationRisk: 0.18,
          conflictRisk: 0.14,
        }),
      }),
    );
  }

  return drafts;
}

export function createDeterministicResumeVisionProvider(
  detail = "Built-in deterministic vision fallback inspects locally rendered resume previews without calling a model.",
): ResumeVisionProvider {
  const status = AgentProviderStatusSchema.parse({
    kind: "deterministic",
    role: "vision",
    ready: true,
    label: "Deterministic resume vision fallback",
    model: null,
    baseUrl: null,
    modelContextWindowTokens: null,
    reservedHeadroomTokens: null,
    requestTimeoutMs: null,
    detail,
  });

  return {
    getStatus() {
      return status;
    },
    extractResumeVision(input) {
      return Promise.resolve(
        ResumeVisionExtractionResultSchema.parse({
          analysisProviderKind: "deterministic",
          analysisProviderLabel: status.label,
          candidates: createDeterministicVisionCandidates(input),
          notes:
            input.visionArtifact.pages.length > 0
              ? ["Vision branch used deterministic rendered-preview fallback."]
              : ["Vision branch had no page images available."],
          warnings: input.visionArtifact.warnings,
          fallbackUsed: true,
        }),
      );
    },
  };
}
