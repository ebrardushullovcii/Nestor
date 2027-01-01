import { toStringArray } from "../model-response-values";
import {
  type ResumeImportFieldCandidateDraft,
  type ResumeImportVisionPageImage,
  AgentProviderStatusSchema,
  NonEmptyStringSchema,
} from "@nestor/contracts";
import { z } from "zod";
import {
  type ExtractResumeVisionInput,
  ResumeVisionExtractionResultSchema,
  type ResumeVisionProvider,
} from "../resume-import";
import {
  buildModelRequestHeaders,
  modelConversationKeys,
} from "../model-request-identity";
import {
  buildModelRequestBody,
  buildModelUrl,
  DEFAULT_VISION_MODEL,
  modelApiModes,
  modelReasoningEfforts,
  extractModelJsonFromPayload,
} from "../openai-compatible-transport";
import {
  performModelRequest,
  resolveModelProgressIdleTimeoutMs,
} from "../model-request-transport";
import {
  normalizeVisualEvidence,
  normalizeVisionCandidate,
} from "./resume-image-candidates";
import { createDeterministicResumeVisionProvider } from "./resume-image-text-fallback";

export const DEFAULT_RESUME_VISION_MODEL = DEFAULT_VISION_MODEL;

export const DEFAULT_VISION_CONTEXT_WINDOW_TOKENS = 128_000;

export const DEFAULT_VISION_RESERVED_HEADROOM_TOKENS = 30_000;

export const MAX_PAGES_PER_BATCH = 8;

export const OpenAiCompatibleResumeVisionProviderOptionsSchema = z.object({
  apiKey: NonEmptyStringSchema,
  baseUrl: z.string().trim().url(),
  model: NonEmptyStringSchema,
  label: NonEmptyStringSchema.optional(),
  apiMode: z.enum(modelApiModes).optional(),
  reasoningEffort: z.enum(modelReasoningEfforts).optional(),
  contextWindowTokens: z.number().int().min(1_000).optional(),
  reservedHeadroomTokens: z.number().int().min(1_000).optional(),
  idleTimeoutMs: z.number().int().min(1_000).optional(),

  streaming: z.boolean().optional(),
  retryBaseDelayMs: z.number().int().min(0).optional(),
  maxPagesPerBatch: z.number().int().min(1).max(16).optional(),
});

export type OpenAiCompatibleResumeVisionProviderOptions = z.infer<
  typeof OpenAiCompatibleResumeVisionProviderOptionsSchema
>;

export type StringMap = Record<string, string | undefined>;

function pageBatches<T>(values: readonly T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    batches.push(values.slice(index, index + size));
  }
  return batches;
}

export function createOpenAiCompatibleResumeVisionProvider(
  options: OpenAiCompatibleResumeVisionProviderOptions,
): ResumeVisionProvider {
  const configuredOptions =
    OpenAiCompatibleResumeVisionProviderOptionsSchema.safeParse(options);
  const validatedOptions = configuredOptions.success
    ? configuredOptions.data
    : null;
  const contextWindowTokens =
    validatedOptions?.contextWindowTokens ??
    DEFAULT_VISION_CONTEXT_WINDOW_TOKENS;
  const reservedHeadroomTokens =
    validatedOptions?.reservedHeadroomTokens ??
    DEFAULT_VISION_RESERVED_HEADROOM_TOKENS;
  const status = AgentProviderStatusSchema.parse({
    kind: "openai_compatible_vision",
    role: "vision",
    ready: configuredOptions.success,
    label: validatedOptions?.label ?? "Resume visual scan",
    model: validatedOptions?.model ?? null,
    baseUrl: validatedOptions?.baseUrl ?? null,
    modelContextWindowTokens: configuredOptions.success
      ? contextWindowTokens
      : null,
    reservedHeadroomTokens: configuredOptions.success
      ? reservedHeadroomTokens
      : null,
    requestTimeoutMs: null,
    detail: configuredOptions.success
      ? "The configured vision provider reads locally generated resume page images. App code validates the result before reconciliation."
      : "The configured vision provider settings are invalid; resume import will use text extraction and deterministic visual fallback only.",
  });

  async function fetchVisionJson(
    pages: readonly ResumeImportVisionPageImage[],
    input: ExtractResumeVisionInput,
  ): Promise<unknown> {
    if (!validatedOptions) {
      throw new Error(
        "The configured resume vision provider settings are invalid.",
      );
    }

    const apiMode = validatedOptions.apiMode ?? "chat_completions";
    const payload = await performModelRequest({
      purpose: "resume_visual_analysis",
      signal: input.signal,
      url: buildModelUrl(validatedOptions.baseUrl, apiMode),
      // Same conversation key as the text stages of this import: the
      // gateway routes one import's requests together, and OpenCode Go
      // rejects a request that carries no session header at all.
      headers: buildModelRequestHeaders({
        apiKey: validatedOptions.apiKey,
        baseUrl: validatedOptions.baseUrl,
        conversationKey: modelConversationKeys.resumeImport(
          input.documentBundle.fullText ??
            input.documentBundle.sourceResumeId,
        ),
      }),
      body: buildModelRequestBody({
        apiMode,
        model: validatedOptions.model,
        reasoningEffort: validatedOptions.reasoningEffort,
        reasoningSummary: validatedOptions.streaming !== false,
        jsonOutput: true,
        messages: [
          {
            role: "system",
            content: [
              "You extract structured resume import candidates from resume page images.",
              "Return JSON only with a candidates array and notes array.",
              "Use the visual layout for columns, scanned content, section grouping, and parser recovery.",
              "Do not invent values. Keep exact names, dates, emails, URLs, company names, and titles literal when visible.",
              "Each candidate must include target, label, value, evidenceText, confidence, notes, alternatives, and visualEvidence.",
              'Use a target object with section, key, and recordId: for example {"section":"identity","key":"fullName","recordId":null}. Never return a bare field name such as "fullName" or a bare section such as "experience" as the target.',
              'For an experience, education, certification, link, project, or language record, use its section and key "record". Keep separate records as separate candidates.',
              "visualEvidence must be an array of objects with pageNumber, regionHint, confidence, and uncertaintyNotes. Cite the actual page shown, and use notes and alternatives arrays.",
              "The resume can be in any language and as short as a name and one detail. You decide whether the pages are a person's resume, CV or professional profile. If they are not, return no candidates and say in notes what they are.",
            ].join(" "),
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  sourceFileKind: input.visionArtifact.sourceFileKind,
                  pageNumbers: pages.map((page) => page.pageNumber),
                  existingProfile: input.existingProfile,
                  existingSearchPreferences: input.existingSearchPreferences,
                  parserQuality: input.documentBundle.quality ?? null,
                  parserWarnings: input.documentBundle.warnings,
                  targetContract: {
                    targetShape: {
                      section: "One of the sections below",
                      key: "A key allowed for that section below",
                      recordId: null,
                    },
                    candidateExample: {
                      target: {
                        section: "identity",
                        key: "fullName",
                        recordId: null,
                      },
                      label: "Full name",
                      value: "Alex Sample",
                      evidenceText: "Alex Sample",
                      confidence: 0.95,
                      notes: [],
                      alternatives: [],
                      visualEvidence: [
                        {
                          pageNumber: pages[0]?.pageNumber ?? 1,
                          regionHint: "Name at the top of the page",
                          confidence: 0.95,
                          uncertaintyNotes: [],
                        },
                      ],
                    },
                    identity: [
                      "fullName",
                      "headline",
                      "summary",
                      "yearsExperience",
                      "dateOfBirth (YYYY-MM-DD when the full date is written)",
                      "citizenshipCountries (array, passport country first)",
                    ],
                    contact: [
                      "email",
                      "secondaryEmail (second distinct email if printed)",
                      "phone",
                      "backupPhone (second/backup/alternate phone if printed)",
                      "linkedinUrl",
                      "portfolioUrl",
                      "githubUrl",
                      "personalWebsiteUrl",
                    ],
                    location: [
                      "currentLocation",
                      "currentCity",
                      "currentRegion (null when absent; a country is not a region)",
                      "currentCountry (English name when stated)",
                      "streetAddress",
                      "postalCode",
                      "timeZone (as written, or unambiguous IANA zone from stated city/single-zone country)",
                    ],
                    search_preferences: [
                      "targetRoles (array of explicitly sought roles)",
                      "locations (array of preferred work locations)",
                      "workModes (array of remote, hybrid, onsite, flexible)",
                      "employmentTypes (array of Full-time, Part-time, Contract, Temporary, Internship)",
                      "compensation ({ minimum, maximum, interval, currency, currencyStatus } when a pay floor or acceptable range is stated; never convert currencies; bare '$' is currency: null with currencyStatus: 'needs_clarification')",
                      "salaryCurrency (three-letter ISO code when stated or clearly supported by stated country/city; do not resolve an ambiguous bare '$' pay amount)",
                    ],
                    // Stated availability: "no notice period" is 0 days;
                    // "Available now" is the start date as written.
                    work_eligibility: [
                      "noticePeriodDays (number of days)",
                      "availableStartDate (as written, e.g. Available now)",
                    ],
                    experience: {
                      key: "record",
                      valueShape:
                        "{ companyName, companyUrl, title, employmentType, location, workMode, startDate, endDate, isCurrent, summary, achievements, skills, domainTags, peopleManagementScope, ownershipScope }",
                    },
                    education: {
                      key: "record",
                      valueShape:
                        "{ schoolName, degree, fieldOfStudy, location, startDate, endDate, summary }",
                    },
                    skill: [
                      "skills",
                      "skillGroups.coreSkills",
                      "skillGroups.tools",
                      "skillGroups.languagesAndFrameworks",
                      "skillGroups.softSkills",
                      "skillGroups.highlightedSkills",
                    ],
                    recordTargets: [
                      "experience.record",
                      "education.record",
                      "certification.record",
                      "link.record",
                      "project.record",
                      "language.record",
                    ],
                    invalidTargets: [
                      "background",
                      "education.institution",
                      "education.startDate",
                      "education.graduationDate",
                      "education.education",
                    ],
                  },
                }),
              },
              ...pages
                .filter((page) => page.dataUrl)
                .map((page) => ({
                  type: "image_url",
                  image_url: {
                    url: page.dataUrl,
                    detail: "high",
                  },
                })),
            ],
          },
        ],
      }),
      apiMode,
      idleTimeoutMs: validatedOptions.idleTimeoutMs,
      modelProgressIdleTimeoutMs: resolveModelProgressIdleTimeoutMs({
        reasoningSummary: validatedOptions.streaming !== false,
        idleTimeoutMs: validatedOptions.idleTimeoutMs,
      }),
      streaming: validatedOptions.streaming,
      retryBaseDelayMs: validatedOptions.retryBaseDelayMs,
    });

    return extractModelJsonFromPayload(payload);

  }

  return {
    getStatus() {
      return status;
    },
    async extractResumeVision(input) {
      input.signal?.throwIfAborted();
      const fallback = createDeterministicResumeVisionProvider(
        "Deterministic fallback ran alongside the configured resume vision provider.",
      );
      const fallbackResult = await fallback.extractResumeVision(input);
      input.signal?.throwIfAborted();

      if (!validatedOptions || input.visionArtifact.pages.length === 0) {
        return fallbackResult;
      }

      const candidates: ResumeImportFieldCandidateDraft[] = [];
      const notes: string[] = [];
      const warnings: string[] = [...input.visionArtifact.warnings];
      const maxPagesPerBatch =
        validatedOptions.maxPagesPerBatch ?? MAX_PAGES_PER_BATCH;

      // Filter pages with valid dataUrl before batching
      const visiblePages = input.visionArtifact.pages.filter(
        (page) => page.dataUrl !== null,
      );

      if (visiblePages.length === 0) {
        return fallbackResult;
      }

      try {
        for (const batch of pageBatches(visiblePages, maxPagesPerBatch)) {
          const payload = await fetchVisionJson(batch, input);
          input.signal?.throwIfAborted();
          const record =
            payload && typeof payload === "object" && !Array.isArray(payload)
              ? (payload as Record<string, unknown>)
              : {};
          if (!Array.isArray(record.candidates)) {
            throw new Error(
              "The resume visual scan did not return a candidates array.",
            );
          }
          const batchCandidates = record.candidates.flatMap((candidate) => {
            const fallbackPage = batch[0];
            if (!fallbackPage) {
              return [];
            }

            const visualEvidence =
              candidate &&
              typeof candidate === "object" &&
              !Array.isArray(candidate)
                ? (normalizeVisualEvidence(
                    fallbackPage,
                    (candidate as Record<string, unknown>).visualEvidence,
                  ) ?? [])
                : [];
            const pageNumber = visualEvidence[0]?.pageNumber ?? null;
            const page =
              batch.find((entry) => entry.pageNumber === pageNumber) ??
              fallbackPage;
            return page
              ? [
                  normalizeVisionCandidate(
                    candidate,
                    page,
                    input.documentBundle,
                  ),
                ].filter(
                  (entry): entry is ResumeImportFieldCandidateDraft =>
                    entry !== null,
                )
              : [];
          });
          const rejectedCount =
            record.candidates.length - batchCandidates.length;
          if (rejectedCount > 0) {
            warnings.push(
              `${rejectedCount} resume visual candidate(s) were ignored because their targets did not match the required section and key format.`,
            );
            if (batchCandidates.length === 0) {
              throw new Error(
                "The resume visual scan returned candidates, but none had a valid target with a section and key. No model extraction was accepted.",
              );
            }
          }
          candidates.push(...batchCandidates);
          notes.push(...toStringArray(record.notes));
          warnings.push(...toStringArray(record.warnings));
        }

        return ResumeVisionExtractionResultSchema.parse({
          analysisProviderKind: "openai_compatible_vision",
          analysisProviderLabel: status.label,
          candidates: [...candidates, ...fallbackResult.candidates],
          notes,
          warnings,
          primaryErrorMessage: null,
          fallbackUsed: false,
        });
      } catch (error) {
        input.signal?.throwIfAborted();
        const message =
          error instanceof Error
            ? error.message
            : "Resume vision provider failed.";
        // Every candidate below comes from the deterministic provider, so the
        // reported kind and label must be the deterministic ones. Reporting
        // the configured vision provider here made a timed-out scan
        // indistinguishable from a model scan everywhere the run is shown.
        return ResumeVisionExtractionResultSchema.parse({
          analysisProviderKind: fallbackResult.analysisProviderKind,
          analysisProviderLabel: fallbackResult.analysisProviderLabel,
          candidates: fallbackResult.candidates,
          warnings: [...fallbackResult.warnings, message],
          notes: [
            ...fallbackResult.notes,
            "Configured resume vision provider failed; deterministic visual fallback was used.",
          ],
          primaryErrorMessage: message,
          fallbackUsed: true,
          fallback: {
            kind: /timed out after \d+s/i.test(message)
              ? ("timeout" as const)
              : ("provider_error" as const),
            reason: message,
          },
        });
      }
    },
  };
}
