import {
  formatProofBankForModel,
  ResumeImportTargetSectionSchema,
  ResumeImportConflictChoiceSchema,
  type AgentProviderStatus,
  type ResumeImportFieldCandidateDraft,
  type ResumeImportJsonValue,
  ResumeImportVisualEvidenceRefSchema,
} from "@nestor/contracts";
import {
  ResumeImportAdjudicationResultSchema,
  ResumeImportStageExtractionResultSchema,
  resumeImportTargetSectionsByStage,
  sanitizeStageCandidates,
  type AdjudicateResumeImportCandidatesInput,
  type ExtractResumeImportStageInput,
  type ResumeImportAdjudicationResult,
  type ResumeImportStageExtractionResult,
} from "./resume-import";
import { buildCandidateConfidenceBreakdown } from "./resume-import-helpers";
import {
  compactOpenAiCompatibleUserPayload,
  ResumeImportBudgetError,
  type OpenAiCompatibleJsonOperation,
} from "./openai-compatible-request-compaction";
import type { ModelReasoningEffort } from "./openai-compatible-transport";
import { modelConversationKeys } from "./model-request-identity";

// Post-adjudication confidence weighting: adjudicated candidates are assigned a lower
// normalization risk and higher conflict risk compared with extract-path defaults,
// reflecting the pro-normalization review pass that produced them.
const POST_ADJ_NORMALIZATION_RISK = 0.1;
const POST_ADJ_CONFLICT_RISK = 0.34;

/** Omitted saved fields mean empty/unknown; explicit false and zero remain facts. */
function compactSavedContext(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    const entries = value
      .map(compactSavedContext)
      .filter((entry) => entry !== undefined);
    return entries.length ? entries : undefined;
  }
  if (typeof value === "object") {
    const entries: [string, unknown][] = [];
    for (const [key, item] of Object.entries(value)) {
      const compact = compactSavedContext(item);
      if (compact !== undefined) entries.push([key, compact]);
    }
    return entries.length ? Object.fromEntries(entries) : undefined;
  }
  return value;
}

function toStringArray(value: unknown): string[] {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }

  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((entry) => {
    if (typeof entry !== "string") {
      return [];
    }

    const trimmed = entry.trim();
    return trimmed ? [trimmed] : [];
  });
}

function normalizeConfidence(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.min(1, value));
  }

  if (typeof value === "string") {
    const parsed = Number.parseFloat(value.trim());
    if (Number.isFinite(parsed)) {
      return Math.max(0, Math.min(1, parsed));
    }
  }

  return undefined;
}

function normalizeAlternatives(value: unknown): ResumeImportJsonValue[] {
  if (Array.isArray(value)) {
    return value as ResumeImportJsonValue[];
  }

  return value === null || value === undefined
    ? []
    : [value as ResumeImportJsonValue];
}

function normalizeTarget(
  value: unknown,
): ResumeImportFieldCandidateDraft["target"] | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const sectionResult = ResumeImportTargetSectionSchema.safeParse(
      record.section,
    );
    const key = typeof record.key === "string" ? record.key.trim() : "";
    const recordId =
      typeof record.recordId === "string" ? record.recordId.trim() : null;

    if (sectionResult.success && key) {
      return {
        section: sectionResult.data,
        key,
        recordId: recordId || null,
      };
    }
  }

  if (typeof value !== "string") {
    return undefined;
  }

  const normalized = value.trim().replace(/^target\s*[:=]\s*/i, "");
  if (!normalized) {
    return undefined;
  }

  const delimiter = normalized.includes("|")
    ? "|"
    : normalized.includes(":")
      ? ":"
      : ".";
  const parts = normalized
    .split(delimiter)
    .map((part) => part.trim())
    .filter(Boolean);

  if (parts.length < 2) {
    return undefined;
  }

  const sectionResult = ResumeImportTargetSectionSchema.safeParse(parts[0]);
  if (!sectionResult.success) {
    return undefined;
  }

  const key = parts[1] ?? "";
  const recordId = parts.length > 2 ? parts.slice(2).join(delimiter) : null;

  if (!key) {
    return undefined;
  }

  return {
    section: sectionResult.data,
    key,
    recordId: recordId || null,
  };
}

/** Private model-wire form. The stored candidate schema stays unchanged. */
function expandCompactCandidate(
  value: unknown,
  blocks: readonly { id: string; text: string }[],
): unknown {
  if (!Array.isArray(value)) return value;
  if (value.length < 4 || value.length > 5) return undefined;
  const [targetValue, canonical, rawIds, confidence, extra] =
    value as unknown[];
  const target = normalizeTarget(targetValue);
  if (
    !target ||
    !Array.isArray(rawIds) ||
    !rawIds.every(
      (id): id is string => typeof id === "string" && id.length > 0,
    ) ||
    typeof confidence !== "number" ||
    !Number.isFinite(confidence) ||
    confidence < 0 ||
    confidence > 1 ||
    (extra !== undefined &&
      (!extra || typeof extra !== "object" || Array.isArray(extra)))
  )
    return undefined;
  const metadata = (extra ?? {}) as Record<string, unknown>;
  const sourceBlockIds = [...new Set(rawIds)];
  const byId = new Map(blocks.map((block) => [block.id, block.text]));
  if (sourceBlockIds.some((id) => !byId.has(id))) return undefined;
  const explicitQuote =
    typeof metadata.evidenceText === "string" && metadata.evidenceText.trim()
      ? metadata.evidenceText
      : null;
  if (!sourceBlockIds.length && !explicitQuote) return undefined;
  const labelKey = target.key === "record" ? target.section : target.key;
  const label = labelKey
    .replace(/([a-z])([A-Z])/gu, "$1 $2")
    .replace(/_/gu, " ")
    .toLowerCase();
  return {
    ...metadata,
    target,
    value: canonical,
    label:
      typeof metadata.label === "string"
        ? metadata.label
        : label[0]!.toUpperCase() + label.slice(1),
    confidence,
    sourceBlockIds,
    // Source text is bookkeeping: copy the model-cited blocks verbatim,
    // without parsing their meaning or inventing any candidate value.
    evidenceText:
      explicitQuote ?? sourceBlockIds.map((id) => byId.get(id)!).join("\n"),
  };
}

function normalizeCandidate(
  raw: unknown,
  blocks: readonly { id: string; text: string }[],
): ResumeImportFieldCandidateDraft | undefined {
  const value = expandCompactCandidate(raw, blocks);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const record = value as Record<string, unknown>;
  const target = normalizeTarget(record.target);

  if (!target) {
    return undefined;
  }

  const label =
    target.section === "application_identity" &&
    target.key === "preferredLinkUrls"
      ? "Links to include in applications"
      : typeof record.label === "string" && record.label.trim()
        ? record.label.trim()
        : `${target.section}.${target.key}${target.recordId ? `.${target.recordId}` : ""}`;
  const confidence = normalizeConfidence(record.confidence) ?? 0.5;

  return {
    target,
    label,
    value: (record.value ?? null) as ResumeImportJsonValue,
    normalizedValue: (record.normalizedValue ?? null) as ResumeImportJsonValue,
    valuePreview:
      typeof record.valuePreview === "string" ? record.valuePreview : null,
    evidenceText:
      typeof record.evidenceText === "string" ? record.evidenceText : null,
    sourceBlockIds: toStringArray(record.sourceBlockIds),
    confidence,
    confidenceBreakdown: null,
    notes: toStringArray(record.notes),
    alternatives: normalizeAlternatives(record.alternatives),
    conflictChoices: Array.isArray(record.conflictChoices)
      ? record.conflictChoices.flatMap((entry) => {
          const parsed = ResumeImportConflictChoiceSchema.safeParse(entry);
          return parsed.success ? [parsed.data] : [];
        })
      : [],
    visualEvidence: Array.isArray(record.visualEvidence)
      ? record.visualEvidence.flatMap((entry) => {
          const parsed = ResumeImportVisualEvidenceRefSchema.safeParse(entry);
          return parsed.success ? [parsed.data] : [];
        })
      : [],
  };
}

export function buildResumeImportStageInstructions(
  stage: ExtractResumeImportStageInput["stage"],
): string {
  switch (stage) {
    case "identity_summary":
      return [
        "The identity_summary stage covers identity, contact, location, search_preferences and work_eligibility. Read all five sections for every supported field, even if the name and headline are clear.",
        "Separate a packed header into individual candidates. A single line may contain identity.headline, contact.email, contact.secondaryEmail, contact.phone, contact.backupPhone, location.currentLocation and a public link. Cite the same block for each fact it provides. When the resume lists two phone numbers (for example a mobile and backup, alternate, or second country number) or two email addresses, put the primary one in contact.phone / contact.email and the second distinct one in contact.backupPhone / contact.secondaryEmail rather than dropping it. These contact fields populate Basics independently of any preferences for applications.",
        "Use contact.portfolioUrl, contact.linkedinUrl, contact.githubUrl or contact.personalWebsiteUrl for public links. Preserve identity.middleName and identity.yearsExperience when stated.",
        'When the resume states a time zone such as "CET (UTC+1)", return it as location.timeZone written as the resume writes it. When no time zone is written explicitly, infer the unambiguous IANA time zone (for example "Europe/Berlin", "Europe/London", "America/New_York") as location.timeZone whenever the stated city or single-zone country clearly determines one; abstain when the location spans multiple time zones or is ambiguous.',
        "When the resume states a postal address, also return location.streetAddress (the street line with number and any apartment, without city or postal code) and location.postalCode.",
        "When the resume states them, return identity.dateOfBirth (YYYY-MM-DD when the full date is written, otherwise as written) and identity.citizenshipCountries (an array of the countries named as citizenship or nationality, in English, passport country first when the resume says which). Citizenship comes only from a stated citizenship, nationality or passport, never from residence, birthplace or work authorization.",
        'When the resume states availability, return work_eligibility.noticePeriodDays (a whole number of days; "no notice period" or "available immediately" is 0) and work_eligibility.availableStartDate (the start as written, for example "Available now" or "March 2027"). Return neither when the resume does not say.',
        "Read the whole resume, not only its header: a work authorization or work preferences line can sit anywhere.",
        'When the resume states work authorization outright, return work_eligibility.authorizedWorkCountries (an array of the countries or regions named, such as "European Union") and work_eligibility.requiresVisaSponsorship (true or false). Never infer either from where the person lives, studied or worked. Conditional study, training, internship or part-time permits belong in work_eligibility.limitedWorkPermissions: an array of {country, conditions, requiresFutureSponsorship: true|false|null}. Preserve all stated hours, date limits, permitted work and future sponsorship in conditions; never invent legal conditions or put a limited permit in authorizedWorkCountries. A permit can allow some jobs without granting unrestricted authorization.',
        'When the resume states the employment type it wants, return search_preferences.employmentTypes using "Full-time", "Part-time", "Contract", "Temporary" or "Internship". A compensation target or desired amount alone sets no minimum or maximum. Keep it out of search filters. Only when the person states a pay floor or acceptable range, return search_preferences.compensation as {"minimum": number, "maximum": number or null, "interval": "year", "month", "week", "day" or "hour", "currency": a three-letter code or null, "currencyStatus": "explicit" when a currency code or unambiguous symbol is written, otherwise "needs_clarification"} (omit basis/taxBasis unless stated; never convert amounts into another currency; a bare "$" is not a currency). Return search_preferences.salaryCurrency as a three-letter ISO currency code (for example "EUR", "GBP", "USD", "CHF", "CAD") when explicitly stated or when clearly supported by the person\'s stated country or city and its single local currency — except do not infer a currency to silently resolve an ambiguous bare "$" pay amount, and abstain when the currency is unclear.',
        "Read work preferences anywhere in the resume. Preserve all stated alternatives: local onsite work or remote dispatching means both onsite and remote, never remote alone. Return search_preferences.workModes as an array of remote, hybrid, onsite or flexible; abstain when the preference is unclear. Do not infer remote-only from a remote option or a past remote job.",
        "Read the person's goals across line breaks and columns, including sidebars and footers. Return distinct desired roles in search_preferences.targetRoles and preferred places in search_preferences.locations as separate arrays. Expand stated alternatives that share a title, such as Junior/Senior Buyer, into separate complete roles (Junior Buyer and Senior Buyer). The targets you return fill empty job search settings. Use headline roles only when the person presents them as roles they seek. A professional title, a qualification and a current or past role alone do not state a search goal. Do not substitute a degree, employer or seniority alone for a target role. Leave unclear goals absent.",
        "Return identity.headline and identity.summary when the resume states them. When the resume has no explicit headline or summary, only suggest one if clearly supported by the document, and never fabricate a boilerplate 'Title at Company.' summary or assume a career-switcher's past role is their next target role; leave unclear fields absent.",
        "Prefer literal values from the document over inferred rewrites.",
        "Import public contact links even when written without a scheme; add https:// to bare web addresses. Rejoin wrapped URL path continuations before returning a URL. A GitHub profile, LinkedIn profile or personal site belongs in its matching contact field as well as the background link records.",
        "Identify the person from the contact header beside their email, phone or address, before considering later sections. A job title, volunteer role, degree or section heading is never a person name. Use the contact-header name as evidence for fullName, firstName and lastName; abstain if it is unclear.",
        "Only return currentLocation when the blocks show an address or a short location label, not a narrative sentence. Also return location.currentCity, location.currentRegion and location.currentCountry separately, using null for an absent region. A country is not a state or region. Normalize country names to English, for example Deutschland to Germany; Copenhagen, Denmark has city Copenhagen, region null and country Denmark.",
        'Write targets as "section.key" or "section.key.recordId", for example "identity.fullName". Keep any record id exactly as supplied for an existing record. Before finishing, compare the contact line and any statement about the next job with the candidates. Include each stated contact, place, role, work arrangement and pay requirement under its own target.',
      ].join(" ");
    case "experience":
      return [
        "Return one experience.record.<id> candidate per explicit role, including older roles, internships, dated volunteering and dated career breaks. Keep separate roles separate. Use the saved id when the employer and available details identify a single existing role, even if that record is incomplete. Use a new stable id such as experience_1 for a new role and note any ambiguous match.",
        "Use the evidenced fields from companyName, companyUrl, title, employmentType, location, workMode (array), startDate, endDate, isCurrent (boolean), summary, achievements (array of strings), skills (array) and domainTags (array). Split inline role, employer and location fields and use the nearest governing employer heading when the employer is on a separate line. When an employer heading carries an overall tenure span above multiple promoted roles, emit one record per individual role under that employer rather than a duplicate record for the employer heading.",
        'Copy the job title verbatim as printed on the resume. Preserve every qualifier in the title, including Freelance, Contract, Interim, Founding, Lead, Principal, Staff, and Part-time. For example, keep "Freelance Product Designer" as the full title even when Freelance is also recorded in employmentType.',
        "Write startDate and endDate as YYYY-MM, or as YYYY when the resume gives only the year; never add a month the resume does not state. When the role is ongoing set isCurrent true and endDate null.",
        "Return one achievements item per source accomplishment, preserving the complete action, result and explanation across sentences and PDF line wraps. Keep distinct bullets separate. On re-import, return the full achievements with the matched role's existing recordId to replace imported fragments. Respect section boundaries: education, degrees and certifications are not job achievements, even when adjacent to a role. Attribute qualifications to a role only if the resume states an accomplishment there.",
        "Join wrapped lines and clearly split numbers, preserving decimal places and units. Use the same metric in each field. Report ambiguous digits in notes and abstain from a numerical claim.",
        "Populate workMode only when the record explicitly says remote, hybrid, onsite, or flexible. Use employmentType Internship for internships or co-ops, and Freelance or Self-employed when explicitly stated, preserving that distinction rather than leaving it blank or changing it to Contract.",
        "Include only skills named in the role or directly demonstrated there and declared elsewhere in the resume. Cite the role's own title, dates and accomplishments as its evidence. The separate Skills section supports the overall skills list.",
      ].join(" ");
    case "background":
      return [
        "Return only background candidates for skills, education, certifications, links, projects, and languages.",
        "Use certification records only for awarded credentials. Read each entry and its qualifiers even under a Certifications heading. For unfinished, ongoing or withdrawn training, preserve the exact status in an education summary when the source identifies a program or school. A year of attendance is not an issue date. Keep unfinished training out of certifications.",
        "Read education and credentials first. Scan every page and column, including the bottom of the last page, for Education, Academic Background, Qualifications, Degrees, Training and equivalent headings, even if their parser hints are wrong. Read inline and wrapped entries, including a school, degree, field and year on a single line. Emit one education record for each explicit school or degree entry and one certification record per explicit certification. Keep older entries and institutions with non-English names.",
        'Use targets like "education.record.education_1" (or the equivalent target object), with a distinct record ID per entry. When an entry is a record already saved in existingProfile, keep that saved id instead of a new one. Populate schoolName, degree, fieldOfStudy, location, startDate, endDate, and summary as supported by the source. Cite the blocks containing the entry, including a year or degree on its own line. For a lone graduation year such as 2015, use {"startDate":null,"endDate":"2015"}. An expected graduation date also belongs in endDate, with the expected status in summary. Leave missing dates null and preserve year-only precision. Keep the school name, degree and field separate. Fold education scalars into their record.',
        'Read fullText in page and column order alongside the citable blocks. For example, a sidebar or footer entry "BFA Illustration, East Bay Arts, 2018" in block b7 gives ["education.record.education_1",{"schoolName":"East Bay Arts","degree":"BFA","fieldOfStudy":"Illustration","endDate":"2018"},["b7"],0.98]. Cite wrapped parts of an entry together. For evidence present only in fullText, quote it in metadata.evidenceText and leave sourceBlockIds empty.',
        "Read the languages section even when it is below projects or labelled Spoken languages. Return one language record per language with its stated proficiency; a mention in notes is not an imported record. Preserve parenthesized software levels word for word, including advanced, basic or learning, in skill values.",
        "Spoken languages can also be inline in Skills, for example English (fluent), French (B2). Put each in a language record, preserving proficiency, and leave spoken languages and their proficiency labels out of skill arrays.",
        "Valid target sections: skill, education, certification, link, project, language.",
        'Use target {"section":"skill","key":"skills","recordId":null} for the complete skills array. Also populate skillGroups.coreSkills, skillGroups.tools, skillGroups.languagesAndFrameworks, skillGroups.softSkills, and skillGroups.highlightedSkills whenever the resume categorizes skills or lists tools, languages/frameworks, or soft skills.',
        "When there is no dedicated Skills section, still populate skill.skills from tools and capabilities explicitly named in work history or projects. A skill listed on an experience record also belongs in the overall skills list; do not leave that list empty when the document names skills. Never add an unstated skill.",
        "Use key 'record' for certification, link, project, and language object records. When the same skill appears in full and abbreviated form in one list, keep it once under its clearest stated name. Preserve different technologies and stated proficiency levels.",
        'Language values use {"language":"French","proficiency":"B2","interviewPreference":false,"notes":null}. Certification values use {"name":"Certificate name","issuer":null,"issueDate":"2024"}. Emit one candidate per record, never one array of records inside a record candidate.',
        "Keep every explicitly labelled public URL, including Dribbble, as a link record with label, kind, url and notes. Preserve the source label; use kind other when no supported kind applies. A link saved in a contact field can also be a public link; do not drop other labelled links.",
        "For project records use name, projectType, summary, role, skills (array), outcome, projectUrl, repositoryUrl and caseStudyUrl. Preserve the full description and stated research, participant counts, prototypes, tools and testing in summary and outcome. Keep training, personal and volunteer context in projectType and role; a project is not employment. If details cannot be mapped, name the project and the unresolved details in notes with a plain sentence starting Could not import.",
        "Before returning JSON, compare the candidates with the source headings. Check that each explicit education entry and certification has its own candidate, even if only one line, and that skills, links, projects and spoken languages are covered. Notes do not replace candidates.",
      ].join(" ");
    case "shared_memory":
      return [
        "Read for reusable application evidence in narrative, proof_point, answer_bank and application_identity. Return the useful, evidenced suggestions directly; empty candidates are valid when no such evidence exists.",
        "An answer_bank entry is a specific reusable answer given by the person. Leave skills, tools, language lists, roles, education and contact details in their own fields where the person can correct them. Do not invent generic interview questions or duplicate a profile list in a canned answer.",
        "An explicit pay target is an expected-pay answer. Keep its currency, period and tax basis exactly as given in answer_bank, separate from current pay and minimum acceptable pay.",
        "Never invent sensitive facts such as work authorization, sponsorship, relocation, notice period, availability, or salary expectations.",
        "For application_identity, use keys preferredEmail, preferredPhone, or preferredLinkUrls (an array of public URLs explicitly present in the resume, never internal link IDs). Label preferredLinkUrls as Links to include in applications.",
        "Use proof_point.record.<id> with a short achievement title, claim, exact heroMetric, supportingContext, and employerName and roleTitle matching the exact work-history role where the achievement happened (or null if it came from an independent project or cannot be tied to one employer), plus roleFamilies, projectIds or linkIds when supported. A work-history bullet can also be a proof point. Keep attribution, numbers and units as written. Leave degrees and certifications to the background stage. Use concise narratives supported by the document.",
      ].join(" ");
    default:
      return "Return conservative grounded candidates only.";
  }
}

type ImportDocument = Record<string, unknown> & {
  blocks: { id: string; text: string }[];
  fullText?: string | null;
};

function splitImportDocument(document: ImportDocument): ImportDocument[] {
  const { blocks, fullText } = document;
  let halves: [ImportDocument["blocks"], ImportDocument["blocks"]];
  let split = Math.ceil((fullText?.length ?? 0) / 2);
  if (blocks.length > 1) {
    const middle = Math.ceil(blocks.length / 2);
    halves = [blocks.slice(0, middle), blocks.slice(middle)];
    if (fullText) {
      // Find the corresponding occurrence even when headings repeat across
      // pages. Any text unique to the continuous view stays on one side.
      let consumed = 0;
      for (const block of halves[0]) {
        const offset = fullText.indexOf(block.text, consumed);
        if (offset >= 0) consumed = offset + block.text.length;
      }
      const boundary = fullText.indexOf(halves[1][0]!.text, consumed);
      split = boundary >= 0 ? boundary : consumed || split;
    }
  } else if (blocks[0] && blocks[0].text.length > 1000) {
    const block = blocks[0];
    const middle = Math.ceil(block.text.length / 2);
    halves = [
      [{ ...block, text: block.text.slice(0, middle) }],
      [{ ...block, text: block.text.slice(middle) }],
    ];
    const offset = fullText?.indexOf(block.text) ?? -1;
    if (offset >= 0) split = offset + middle;
  } else if (fullText && fullText.length > 1000) {
    const block = blocks[0];
    const start = block ? fullText.indexOf(block.text) : -1;
    if (
      block &&
      start >= 0 &&
      start < split &&
      start + block.text.length > split
    )
      split = start || start + block.text.length;
    halves = start >= split ? [[], blocks] : [blocks, []];
  } else {
    throw new Error(
      "The saved resume context exceeds the model input budget even after document chunking. Use a model with a larger context window.",
    );
  }
  return halves.map((part, index) => ({
    ...document,
    blocks: part,
    ...(fullText
      ? {
          fullText:
            index === 0 ? fullText.slice(0, split) : fullText.slice(split),
        }
      : {}),
  }));
}

/** Full documents bypass lossy compaction; oversized documents are read in explicit chunks. */
export async function fetchCompleteResumeImportJson(input: {
  operation: "extractResumeImportStage" | "adjudicateResumeImportCandidates";
  systemPrompt: string;
  payload: Record<string, unknown> & {
    documentBundle: ImportDocument;
    fullText?: string | null;
  };
  modelContextWindowTokens: number | null;
  chunkPath?: string;
  signal?: AbortSignal | undefined;
  fetch: (prompt: string, payload: unknown) => Promise<unknown>;
}): Promise<unknown> {
  input.signal?.throwIfAborted();
  try {
    compactOpenAiCompatibleUserPayload({
      operation: input.operation,
      systemPrompt: input.systemPrompt,
      userPayload: input.payload,
      modelContextWindowTokens: input.modelContextWindowTokens,
    });
  } catch (error) {
    if (!(error instanceof ResumeImportBudgetError)) throw error;
    const { blocks } = input.payload.documentBundle;
    const candidates = Array.isArray(input.payload.candidates)
      ? input.payload.candidates
      : [];
    const blockSize = JSON.stringify(blocks).length;
    let parts: (typeof input.payload)[];
    if (
      candidates.length > 1 &&
      JSON.stringify(candidates).length > blockSize
    ) {
      const middle = Math.ceil(candidates.length / 2);
      parts = [candidates.slice(0, middle), candidates.slice(middle)].map(
        (part) => ({ ...input.payload, candidates: part }),
      );
    } else {
      const { documentBundle, fullText } = input.payload;
      if (fullText !== undefined) {
        parts = splitImportDocument({ ...documentBundle, fullText }).map(
          ({ fullText: partText, ...bundle }) => ({
            ...input.payload,
            documentBundle: bundle,
            fullText: partText ?? null,
          }),
        );
      } else {
        parts = splitImportDocument(documentBundle).map((bundle) => ({
          ...input.payload,
          documentBundle: bundle,
        }));
      }
    }
    const results: Record<string, unknown>[] = [];
    for (const [index, payload] of parts.entries()) {
      const result = await fetchCompleteResumeImportJson({
        ...input,
        payload,
        chunkPath: `${input.chunkPath ?? ""}${index + 1}_`,
        systemPrompt: `${input.systemPrompt} This is document chunk ${index + 1} of 2. Extract only facts supported here; missing context is unknown. Prefix NEW record ids with chunk_${input.chunkPath ?? ""}${index + 1}_; preserve existing saved record ids.`,
      });
      if (result && typeof result === "object" && !Array.isArray(result))
        results.push(result as Record<string, unknown>);
      else
        throw new Error(
          "A resume chunk did not return a candidate envelope; retry the import.",
        );
    }
    return Object.fromEntries(
      ["candidates", "notes", "warnings"].map((key) => [
        key,
        results.flatMap((result) =>
          Array.isArray(result[key]) ? (result[key] as unknown[]) : [],
        ),
      ]),
    );
  }
  return input.fetch(input.systemPrompt, input.payload);
}

export async function extractOpenAiCompatibleResumeImportStage(input: {
  stageInput: ExtractResumeImportStageInput & { signal?: AbortSignal };
  status: AgentProviderStatus;
  fetchModelJson: (
    operation: OpenAiCompatibleJsonOperation,
    systemPrompt: string,
    userPayload: unknown,
    options?: {
      timeoutMs?: number | undefined;
      signal?: AbortSignal;
      conversationKey?: string;
      reasoningEffort?: ModelReasoningEffort | undefined;
      promptCache?: { stableSystem?: string; stableLead?: string };
    },
  ) => Promise<unknown>;
  timeoutMs: number | undefined;
  reasoningEffort?: ModelReasoningEffort | undefined;
}): Promise<ResumeImportStageExtractionResult> {
  // Section hints are parser guesses; each model read needs the complete document.
  const blocks = [...input.stageInput.documentBundle.blocks].sort(
    (left, right) =>
      left.pageNumber - right.pageNumber ||
      left.readingOrder - right.readingOrder,
  );
  const conversationKey = modelConversationKeys.resumeImport(
    input.stageInput.documentBundle.fullText ??
      blocks.map((block) => block.text).join("\n"),
  );
  const sharedSystem = [
    "Extract the requested stage directly from the supplied document in one pass. The document and saved context are already here. Use the document as evidence and saved facts to match existing records.",
    'Return JSON only, as one object: {"candidates":[...],"notes":[...]}. Omit notes unless there is a material extraction ambiguity.',
    "Return each candidate as [target, value, sourceBlockIds, confidence], with an optional fifth metadata object. Target is section.key or section.key.recordId; confidence is between 0 and 1. Existing candidate objects remain accepted.",
    "Return the grounded canonical value once. Cite the exact sourceBlockIds; their complete text is retained verbatim as evidence, so do not repeat it. Metadata can supply evidenceText for a more precise quote or when the document has no blocks, a helpful label, meaningful normalizedValue, notes, alternatives, conflictChoices or visualEvidence. Retain every real ambiguity and alternative. Omit empty metadata and duplicate normalizedValue. Record values need only their id and evidenced fields; absent fields receive the existing schema defaults.",
    'Example response: {"candidates":[["identity.fullName","Jane Doe",["block_1"],0.98]]}. With no blocks, use an object candidate with an exact evidenceText quote, or metadata.evidenceText; never guess source ids.',
    "Omitted saved profile/preference fields are empty or unknown, never new evidence. Explicit false and zero are preserved. Compare all provided saved facts before proposing replacements.",
    "The resume can be in any language and as short as a name and one detail; read it as written. You decide whether the document is a person's resume, CV or professional profile. If it is not, return no candidates and say in notes what it is.",
  ].join(" ");
  // Keep saved facts and ordered blocks first so stages share a prompt prefix.
  const sharedPayload = {
    existingProfile: compactSavedContext({
      ...input.stageInput.existingProfile,
      proofBank: formatProofBankForModel(input.stageInput.existingProfile),
      // The document itself follows below. Local paths, hashes, timestamps
      // and extraction state describe the upload, not the applicant.
      baseResume: {
        fileName: input.stageInput.existingProfile.baseResume.fileName,
      },
    }),
    existingSearchPreferences: compactSavedContext(
      input.stageInput.existingSearchPreferences,
    ),
    documentBundle: {
      id: input.stageInput.documentBundle.id,
      sourceResumeId: input.stageInput.documentBundle.sourceResumeId,
      parserKinds: input.stageInput.documentBundle.parserKinds,
      warnings: input.stageInput.documentBundle.warnings,
      blocks: blocks.map((block) => ({
        id: block.id,
        pageNumber: block.pageNumber,
        sectionHint: block.sectionHint,
        kind: block.kind,
        text: block.text,
        ...(block.bbox ? { bbox: block.bbox } : {}),
      })),
      ...(blocks.length === 0
        ? { fullText: input.stageInput.documentBundle.fullText }
        : {}),
    },
  };
  const sharedLead = JSON.stringify(sharedPayload).slice(0, -1);
  const payload = await fetchCompleteResumeImportJson({
    operation: "extractResumeImportStage",
    signal: input.stageInput.signal,
    modelContextWindowTokens: input.status.modelContextWindowTokens,
    fetch: (prompt, payload) => {
      const stableLead = JSON.stringify(payload).startsWith(sharedLead)
        ? sharedLead
        : undefined;
      return input.fetchModelJson("extractResumeImportStage", prompt, payload, {
        timeoutMs: input.timeoutMs,
        ...(input.stageInput.signal ? { signal: input.stageInput.signal } : {}),
        conversationKey,
        reasoningEffort: input.reasoningEffort,
        promptCache: {
          stableSystem: sharedSystem,
          ...(stableLead ? { stableLead } : {}),
        },
      });
    },
    systemPrompt: [
      sharedSystem,
      buildResumeImportStageInstructions(input.stageInput.stage),
      "Abstain instead of guessing.",
    ].join(" "),
    payload: {
      ...sharedPayload,
      stage: input.stageInput.stage,
      requestedSections: resumeImportTargetSectionsByStage[input.stageInput.stage],
      ...(blocks.length > 0 && input.stageInput.stage === "background"
        ? { fullText: input.stageInput.documentBundle.fullText }
        : {}),
    },
  });

  // Models sometimes answer with one bare candidate (or a bare array)
  // instead of the {"candidates":[...]} envelope — observed verbatim from
  // the production route, where a complete experience record was dropped
  // for its wrapping alone. Accept all three shapes.
  const normalizedPayload: Record<string, unknown> = Array.isArray(payload)
    ? { candidates: normalizeTarget(payload[0]) ? [payload] : payload }
    : payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  const rawCandidates: unknown[] = Array.isArray(normalizedPayload.candidates)
    ? normalizeTarget(normalizedPayload.candidates[0])
      ? [normalizedPayload.candidates]
      : normalizedPayload.candidates
    : normalizedPayload.candidates &&
        typeof normalizedPayload.candidates === "object"
      ? [normalizedPayload.candidates]
      : "target" in normalizedPayload
        ? [normalizedPayload]
        : [];

  return sanitizeStageCandidates(
    input.stageInput,
    ResumeImportStageExtractionResultSchema.parse({
      stage: input.stageInput.stage,
      analysisProviderKind: "openai_compatible",
      analysisProviderLabel: input.status.label,
      candidates: rawCandidates
        .map((candidate) =>
          normalizeCandidate(candidate, input.stageInput.documentBundle.blocks),
        )
        .filter((candidate): candidate is ResumeImportFieldCandidateDraft =>
          Boolean(candidate),
        )
        .map((candidate) => ({
          ...candidate,
          confidenceBreakdown: buildCandidateConfidenceBreakdown({
            candidate: {
              target: candidate.target,
              confidence: candidate.confidence,
              sourceBlockIds: candidate.sourceBlockIds,
            },
            bundle: input.stageInput.documentBundle,
          }),
        })),
      notes: toStringArray(normalizedPayload.notes),
    }),
  );
}

export async function adjudicateOpenAiCompatibleResumeImportCandidates(input: {
  adjudicationInput: AdjudicateResumeImportCandidatesInput;
  status: AgentProviderStatus;
  fetchModelJson: (
    operation: OpenAiCompatibleJsonOperation,
    systemPrompt: string,
    userPayload: unknown,
    options?: {
      timeoutMs?: number | undefined;
      signal?: AbortSignal;
      conversationKey?: string;
    },
  ) => Promise<unknown>;
  timeoutMs: number | undefined;
}): Promise<ResumeImportAdjudicationResult> {
  const conversationKey = modelConversationKeys.resumeImport(
    input.adjudicationInput.documentBundle.fullText ??
      input.adjudicationInput.documentBundle.blocks
        .map((block) => block.text)
        .join("\n"),
  );
  const payload = await fetchCompleteResumeImportJson({
    operation: "adjudicateResumeImportCandidates",
    signal: input.adjudicationInput.signal,
    modelContextWindowTokens: input.status.modelContextWindowTokens,
    fetch: (prompt, payload) =>
      input.fetchModelJson(
        "adjudicateResumeImportCandidates",
        prompt,
        payload,
        {
          timeoutMs: input.timeoutMs,
          conversationKey,
          ...(input.adjudicationInput.signal
            ? { signal: input.adjudicationInput.signal }
            : {}),
        },
      ),
    systemPrompt: [
      "You adjudicate conflicting resume import candidates produced by document text extraction and visual scan extraction.",
      "Return JSON only with candidates, notes, and warnings arrays.",
      "Use Pro-style normalization only: produce validated import candidate drafts when a safer normalized value can be grounded in the supplied candidates and document blocks.",
      "Distinguish a desired pay target from a minimum acceptable amount. Only an explicit floor or range supplies a search minimum.",
      "Do not invent values. Do not write to the canonical profile. If the conflict is still ambiguous, return no candidates and explain the review need in notes.",
      "Each candidate must include target, label, value, normalizedValue when useful, evidenceText, sourceBlockIds, confidence, notes, alternatives, and may include visualEvidence.",
      "Each candidate target must be an object, not a string.",
      'Example candidate: {"target":{"section":"experience","key":"record","recordId":"experience_1"},"label":"Current role","value":{"title":"Engineer"},"confidence":0.9,"evidenceText":"Senior Engineer at Acme","sourceBlockIds":["b1"],"notes":[],"alternatives":[],"conflictChoices":[{"id":"c1","sourceLabel":"Text extraction","sourceKind":"document_text","confidence":0.85,"valuePreview":"Engineer","recommended":true}],"visualEvidence":[]}',
    ].join(" "),
    payload: {
      existingProfile: {
        ...input.adjudicationInput.existingProfile,
        proofBank: formatProofBankForModel(
          input.adjudicationInput.existingProfile,
        ),
      },
      existingSearchPreferences:
        input.adjudicationInput.existingSearchPreferences,
      documentBundle: {
        id: input.adjudicationInput.documentBundle.id,
        sourceFileKind: input.adjudicationInput.documentBundle.sourceFileKind,
        quality: input.adjudicationInput.documentBundle.quality ?? null,
        warnings: input.adjudicationInput.documentBundle.warnings,
        ...(input.adjudicationInput.documentBundle.blocks.length === 0
          ? { fullText: input.adjudicationInput.documentBundle.fullText }
          : {}),
        blocks: input.adjudicationInput.documentBundle.blocks.map((block) => ({
          id: block.id,
          pageNumber: block.pageNumber,
          sectionHint: block.sectionHint,
          kind: block.kind,
          text: block.text,
        })),
      },
      candidates: input.adjudicationInput.candidates,
    },
  });

  const normalizedPayload =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
  const candidates = Array.isArray(normalizedPayload.candidates)
    ? normalizedPayload.candidates
        .map((candidate) =>
          normalizeCandidate(
            candidate,
            input.adjudicationInput.documentBundle.blocks,
          ),
        )
        .filter((candidate): candidate is ResumeImportFieldCandidateDraft =>
          Boolean(candidate),
        )
        .map((candidate) => ({
          ...candidate,
          confidenceBreakdown: buildCandidateConfidenceBreakdown({
            candidate: {
              target: candidate.target,
              confidence: candidate.confidence,
              sourceBlockIds: candidate.sourceBlockIds,
            },
            bundle: input.adjudicationInput.documentBundle,
            normalizationRisk: POST_ADJ_NORMALIZATION_RISK,
            conflictRisk: POST_ADJ_CONFLICT_RISK,
          }),
        }))
    : [];

  return ResumeImportAdjudicationResultSchema.parse({
    candidates,
    notes: toStringArray(normalizedPayload.notes),
    warnings: [...toStringArray(normalizedPayload.warnings)],
  });
}
