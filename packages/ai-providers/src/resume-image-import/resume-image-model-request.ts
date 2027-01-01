import type {
  ModelApiMode,
  ModelReasoningEffort,
} from "../provider-routing/default-model-route";
import type { ModelRequestResilienceOptions } from "../transport/model-request-options";
import type { ResumeImportVisionPageImage } from "@nestor/contracts";
import type { ExtractResumeVisionInput } from "../model-resume-import/resume-import";
import {
  buildModelRequestHeaders,
  modelConversationKeys,
} from "../model-requests/model-request-identity";
import { buildModelRequestBody } from "../transport/model-request-body";
import { buildModelUrl } from "../transport/model-route-options";
import { extractModelJsonFromPayload } from "../transport/model-payload-normalization";
import {
  performModelRequest,
  resolveModelProgressIdleTimeoutMs,
} from "../transport/model-request-transport";

type ResumeImageRequestOptions = ModelRequestResilienceOptions & {
  apiKey: string;
  baseUrl: string;
  model: string;
  apiMode?: ModelApiMode | undefined;
  reasoningEffort?: ModelReasoningEffort | undefined;
};

export async function fetchVisionJson(
  validatedOptions: ResumeImageRequestOptions | null,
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
        input.documentBundle.fullText ?? input.documentBundle.sourceResumeId,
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
