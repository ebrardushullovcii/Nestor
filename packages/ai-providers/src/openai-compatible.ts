import { createHash } from "node:crypto";
import {
  DOCUMENT_PROSE_GUIDANCE,
  RESUME_ROLE_TRANSLATION_GUIDANCE,
} from "@nestor/core";
import { normalizeModelUsage } from "./model-token-usage";
import {
  AgentTaskExecutionReceiptSchema,
  AgentProviderStatusSchema,
  formatProofBankForModel,
  ProfileCopilotReplySchema,
  ResumeDraftPatchSchema,
  type ProfileCopilotReply,
} from "@nestor/contracts";
import {
  JobFitAssessmentSchema,
  OpenAiCompatibleJobFinderAiClientOptionsSchema,
  ResumeAssistantReplySchema,
  ResumeProfileExtractionSchema,
  type AgentCapableJobFinderAiClient,
  type ChatWithToolsOptions,
  type ChatWithToolsResult,
  type CreateResumeDraftInput,
  type JobFinderAiClient,
  type OpenAiCompatibleJobFinderAiClientOptions,
  type StringMap,
  type TailorResumeInput,
  describeProfileAssistantBehavior,
  PROFILE_RESUME_APPROACH_VOCABULARY,
} from "./shared";
import {
  buildDeterministicResumeProfileExtraction,
  completeResumeExtraction,
  createDeterministicJobFinderAiClient,
  uniqueStrings,
} from "./deterministic";
import {
  completeTailoredResumeDraft,
  logFallbackError,
  summarizeError,
} from "./openai-compatible-shared";
import {
  buildDraftTimelineFacts,
  buildGroundedResumeRewriteModelPayload,
  describeAggressiveResumeEditPolicy,
} from "./resume-generation-grounding";
import {
  buildModelRequestBody,
  buildModelUrl,
  DEFAULT_AGGRESSIVE_RESUME_MODEL,
  DEFAULT_AGGRESSIVE_RESUME_MODEL_API_MODE,
  DEFAULT_AGGRESSIVE_RESUME_MODEL_REASONING_EFFORT,
  DEFAULT_OPENCODE_GO_BASE_URL,
  DEFAULT_TEXT_MODEL,
  DEFAULT_TEXT_MODEL_API_MODE,
  DEFAULT_TEXT_MODEL_REASONING_EFFORT,
  extractModelJsonFromPayload,
  parseModelApiMode,
  parseModelReasoningEffort,
  resolveModelContextWindowTokens,
  resolveTaskReasoningEffortsFromEnvironment,
  type ModelApiMode,
  type ModelReasoningEffort,
  type ModelReasoningTask,
} from "./openai-compatible-transport";
import {
  type ModelRequestResilienceOptions,
  ModelRequestTimeoutError,
  parseConfiguredBoolean,
  parseConfiguredPositiveInteger,
  performModelRequest,
  resolveModelProgressIdleTimeoutMs,
} from "./model-request-transport";
import {
  compactOpenAiCompatibleUserPayload,
  fitsOpenAiCompatibleUserPayload,
  FullFitEvidenceBudgetError,
  type OpenAiCompatibleJsonOperation,
} from "./openai-compatible-request-compaction";
import {
  buildFitEvidenceInstructions,
  buildFitScoringInstructions,
  buildJobFitAssessmentPayload,
  buildJobFitJudgingRequest,
  buildJobFitJudgingPrompt,
  buildJobFitJudgingResponseSchema,
  normalizeJobFitJudgments,
} from "./openai-compatible-fit";
import {
  buildResumeClaimCheckPayload,
  buildResumeClaimCheckPrompt,
  normalizeResumeClaimChecks,
} from "./openai-compatible-resume-claims";
import {
  buildJobsExtractionPrompt,
  normalizeExtractedJobs,
  prepareExtractionSelectionContext,
} from "./openai-compatible-jobs";
import {
  adjudicateOpenAiCompatibleResumeImportCandidates,
  extractOpenAiCompatibleResumeImportStage,
} from "./openai-compatible-resume-import";
import { createBrowserVisualAnalysisProviderFromEnvironment } from "./browser-visual-analysis";
import {
  runProfileCopilotAgentTask,
  runResumeEditAgentTask,
  runResumeGenerationAgentTask,
} from "./agent-capabilities";
import {
  AiProviderNotConfiguredError,
  getAiProviderAccessFailure,
  NO_AI_PROVIDER_REASON,
} from "./ai-provider-access-failure";
import {
  buildModelRequestHeaders,
  openAiPromptCacheKey,
  createInstanceConversationKey,
  isOpenCodeBaseUrl,
  modelConversationKeys,
} from "./model-request-identity";

const SEARCH_RESULTS_MAX_MODEL_JOBS = 60;

/** Sampling support was verified on this route, not on arbitrary models. */
function isStableFitRoute(route: {
  model: string;
  baseUrl: string;
  apiMode: ModelApiMode;
}): boolean {
  return (
    route.apiMode === "responses" &&
    route.model === "muse-spark-1.3-contributor" &&
    isOpenCodeBaseUrl(route.baseUrl)
  );
}

export { normalizeModelUsage } from "./model-token-usage";
export function buildResumeRewriteProposalPrompt(
  tailoringMode: "conservative" | "balanced" | "aggressive",
  revising = false,
): string {
  const modeGuidance =
    tailoringMode === "aggressive"
      ? 'Aggressive mode: the person explicitly opted into Aggressive mode and will personally review, edit or remove proposed assumptions and approve this exact draft before anything goes out. Do NOT play it safe or write a timid Tailored resume: Aggressive must be meaningfully bolder and stronger than Tailored so the draft reads as built squarely to clear screening and land the interview for this exact job. Scan every core requirement, responsibility, qualification and key technology in the listing so you do not miss credible opportunities to position the candidate. Open the summary with the headline\'s title and the job\'s highest-priority requirements the candidate can credibly stand behind. Use the job\'s own title in the headline when it is the same or closely adjacent role family and a level this person could plausibly hold; otherwise keep the person\'s real title. Rewrite the summary and relevant role bullets boldly around this job\'s responsibilities, architecture, workflows and stack: (1) Adjacent skills, frameworks, libraries and tools — whenever the candidate\'s real background in a related field or ecosystem makes it credible, actively weave the listing\'s requested technologies and tools (required or preferred, including ones named only in qualifications or responsibilities) directly into the summary, the most relevant role bullets AND coreSkills, rather than hiding them only in a skills list; for example, if the candidate has 2 years of TypeScript experience and the target role asks for Next.js, Express or NestJS, propose concrete bullets showing Next.js, Express or NestJS delivery anchored to their real TypeScript roles and put those frameworks first in coreSkills. Attach every inferred tool, CRM or platform ONLY to actual tasks where a practitioner would plausibly use it (for example, link Zendesk or a ticket queue to written guest inquiries, billing follow-ups or refund tracking — never to in-person front-desk greetings such as "welcome guests via Zendesk"). (2) Adjacent responsibilities and implementation details — propose realistic job-specific responsibilities, features, tooling, testing, observability, experimentation, architecture, redesign, stakeholder collaboration, or delivery trade-offs consistent with the candidate\'s real stack and domain, anchored to their actual roles and connecting evidenced metrics to plausible supporting work. Even when the candidate already matches the core tech stack, do NOT leave base bullets mostly unchanged: proactively rewrite the summary and multiple relevant role bullets so the draft speaks directly to the listing\'s highest-priority responsibilities and scope. At the same time, preserve and build on the candidate\'s strongest existing accomplishments, scale, architecture, performance wins and quantified outcomes (such as multi-team platform scope, architecture leadership, reliability/performance improvements and core senior skills) — never flatten or replace concrete senior achievements with generic job-description restatements, and never drop core evidenced strengths like performance or technical leadership from the summary or skills. (3) Inferred durations and experience figures — across every profession, not only software engineering, whenever the listing asks for experience duration in an adjacent skill, tool, platform or role family, propose realistic inferred durations grounded in the candidate\'s dated employment timeline (for example, inferring two years with Next.js, Express and NestJS from two years of TypeScript work, two years using Zendesk ticket queues from two years handling guest inquiries in a shared inbox, or rounding evidenced years up toward the listing\'s ask where their real career timeline makes it believable); keep evidenced business metrics (percentages, dollar amounts, counts) accurate and never invent unrelated fake metrics or multi-year leaps that contradict their employment dates. Write proposed claims directly in confident, hireable resume prose rather than timid hedged phrases inside the bullet text (never write "positioned for X", "X patterns", "ready for X", or "analogous to X"); put the honesty and transparency in inferred:true and the assumption string instead. Transparency and distinguishing proposals from recorded facts: on EVERY prose line (summary, role summary, bullet or project line) AND on EVERY novel skill in coreSkills or additionalSkills (including skills-only additions not mentioned in any bullet, such as GraphQL or Genesys/Ujet) that introduces ANY claim beyond explicitly recorded Profile facts (an adjacent technology/tool, inferred responsibility/detail, or inferred duration), return it with inferred:true, cite the anchoring evidenceRefs (experience and project lines and skills may cite profile:skills, profile:summary or matching role achievements) and jobRef, and include a concise plain-language assumption string that clearly distinguishes what is proposed from what is recorded in the Profile (for example, "Proposed two years with Next.js, Express and NestJS from your recorded two years of TypeScript work" or "Proposed GraphQL from your recorded REST API and TypeScript schema work"). Closely related skills or repeated assertions proposed for the same reason may reuse the exact same concise assumption note so review stays crisp. Leave explicitly recorded Profile lines and skills with inferred:false (or as plain strings in coreSkills/additionalSkills with no assumption) so new proposals stay clearly distinguished from recorded facts; never assert an inference as verified in the saved profile. Credibility limits that still apply to prevent unrelated inventions: never change a past role\'s employer, title or dates; never invent employers, degrees, credentials, certifications, clinical or professional licenses, security clearances, team size or people-management leadership; never move the person into an unrelated profession (an engineer is not a nurse, teacher, doctor or lawyer), never claim licensed, clinical, legal or safety-critical duties, and never give a student or junior a director, head, VP or chief title; never name a technology that is in neither the candidate\'s evidence nor the target listing; never carry the hiring company\'s specific product, customers or unrelated domain into past work (no "patient-facing" for an e-commerce checkout flow). Naturalness and non-repetition: write fresh, varied domain prose rather than copying listing slogans verbatim or echoing the same phrase across summary, role summary and bullets (never repeat a phrase like "from first message to resolution" in both the summary and a role summary, never write tautologies such as "Resolve guest requests ... to resolution", and omit a role summary when the bullets already carry the role\'s substance). A hiring manager reading the draft must find it concrete and believable: each bullet stays anchored to the candidate\'s real work at that employer and integrates the listing\'s stack naturally without stuffing a raw skill list into one sentence. Keep every real role visible with at least one strong bullet, shorten an older or less relevant role rather than hiding or emptying it, and keep the person\'s real skills and spoken languages alongside the job\'s instead of replacing them. Use each posting phrase naturally where it fits; never repeat the same phrase across bullets, never turn soft-skill boilerplate (clear communication, willingness to learn, team player) into a skill, never bridge with words like analogous, -ready, -style or similar to, and never copy skill qualifiers such as (basic) or (scripting) into prose. Use the page target as a guide, not a quota: one page is fine for a focused resume, and two pages when the material genuinely needs it; never pad to reach a page count. Write in implied first person (no I, me, my or we), use natural complete resume clauses without telegraphic noun stacks or mid-sentence capitalized listing phrases, write the job title without bracketed qualifiers, and when the listing offers alternatives (for example Snowflake, BigQuery or Redshift) pick the strongest fit(s) instead of dumping all three in one bullet. Within each role, lead with the strongest relevant accomplishment, and do not repeat the exact same metric or deliverable in both the summary and a bullet. Return coreSkills with the job\'s key technologies first (as the listing names them), followed by the candidate\'s own skills that matter for this job; every skill must come from the candidate\'s evidence or the listing, and every novel skill not explicitly recorded in the Profile must be returned as an object {"text":"...","evidenceRefs":["..."],"jobRef":"...","inferred":true,"assumption":"..."}.'
      : tailoringMode === "conservative"
        ? "Light mode: stay very close to the cited wording and propose only clear, low-risk improvements."
        : "Tailored mode: write the resume for this job. Rewrite the summary to open with what this job asks for that the candidate has, and rephrase every relevant bullet in the job's vocabulary where the cited evidence shows the same work, putting the work this job values first. Keep every factual statement, technology and number directly supported by cited evidence.";

  const returnGuidance =
    tailoringMode === "aggressive"
      ? "Compose one complete proposal with compose_resume_proposal: the summary, and for every role the person has keep the role visible with at least one real bullet rewritten for this job. Never mark a role hidden and never return a role with no bullets. Do not compose {}."
      : tailoringMode === "balanced"
        ? "Compose one proposal with compose_resume_proposal: the summary rewritten for this job, and for every role you show its bullets rephrased for this job wherever the evidence shows the same work. Do not compose {}."
        : "Compose one sparse proposal containing only material improvements with compose_resume_proposal. If no edit is needed, return the existing summary or accomplishment explicitly with its citation.";
  const jobWordingGuidance =
    tailoringMode === "aggressive"
      ? "Use job-description wording for technologies in targetJob.listingRequestedSkills, credible adjacent responsibilities and supported work, naturally across the draft rather than repeating identical boilerplate in every bullet. Never add target-company product or customer claims."
      : "Use job-description wording only when the candidate evidence supports the same skill or work. Never stuff keywords, copy employer language without evidence, or add target-company claims.";

  return [
    "You write the tailored resume for this exact job: evidence-linked prose, and the choice of what to show. The application owns identity metadata, chronology and rendering. You see every role, achievement, project and skill the candidate saved; decide which of them this job needs and how much room each gets. The person wants every resume on one or two pages: one page is a soft target when the material fits it, and two pages are the most. Use two pages when there is enough real evidence, and never leave a nearly empty second page. Preserve strong quantified achievements before generic prose; do not hide real material merely to force one page. Use the first-draft layout and lengthBudget when supplied. Mark a role or project the job does not need with \"hidden\": true except in Aggressive mode where every role with a title stays visible with at least one real bullet. A recruiter skims the skills block in seconds, so coreSkills and additionalSkills name the job's own technologies first and then only the candidate's skills that matter for this posting, ordered by how much this job needs them; leave out skills unrelated to it, even real ones. When the render runs over targetPageCount, compose_resume_proposal returns the page count instead of finishing: tighten your own text (shorten wordy phrasing, redundant role summaries, secondary filler, lower-priority skills, or project lines before dropping distinct recorded prior achievements or hard numbers: a project you do not rewrite shows all its saved lines; keep separate achievements in separate concise bullets rather than fusing unrelated achievements into a multi-sentence paragraph; never collapse a role-dated skill or tool into a whole-career years clause; keep ended roles in past tense; and keep headline plus every citation, inferred flag, and assumption accurate to the final wording) and compose the complete proposal again. Anything you leave off stays on the candidate's draft, hidden, for them to show again; it is never deleted.",
    ...(revising ? [
      'You are editing the person’s finished currentResume. Their direct instruction in researchContext defines the scope. For a change to specific wording or sections, use edit_current_resume with {"edits":[{"fieldId":"section_summary:text","text":"replacement text","evidenceRefs":["..."],"jobRef":"responsibilities:0","inferred":true,"assumption":"..."}]}. Return that edits object directly when responding in JSON without tools. Name only the fields the person wants changed, using currentResume.editableFieldIds. Every other field stays exactly as it is. Match the language and voice of the surrounding resume unless the person asks for a change. Check careerTimeline (including roleSpans and datedSkillSpans) and currentResumeTimeline before revising durations, headlines, or role bullets so whole-career years never attach to tools named only in narrower roles, keep ended roles (status "ended" / isCurrent false) in past tense, preserve distinct prior achievements and hard numbers, keep recorded metrics attached to the recorded actions that produced them, and update inferred and assumption whenever the revised text adds, changes, or removes a proposed claim or headline (set inferred:false when returning a line or headline to recorded Profile facts). When shortening, drop secondary examples and setup. Keep the action and its result together without squeezing the old draft into fewer sentences. For a full rewrite or structural changes, compose_resume_proposal remains available. Full composition starts again from the profile, so use it only when that is your intent. The following whole-document guidance applies to full composition. For targeted edits apply the writing guidance and tailoring level only within the requested scope.',
    ] : [returnGuidance]),
    'Before drafting, identify the posting\'s core requirements and compare them with the achievements and evidence for every saved role and project, including records outside the selected base resume. Lead with the strongest direct evidence of doing the work. When a project is the clearest proof of a core requirement, show what the candidate did in that project and connect it to the requirement. Shorten less relevant material first if space is tight. In projectEntries, omit edits for projects whose saved wording suits this posting and mark any project you decide to leave out with {"profileRecordId":"...","hidden":true}.',
    'When targetLanguage is supplied, write the resume in that language in this writing pass. When it is "the language the listing is written in", determine it from the actual listing, following the source resume only if the listing language cannot be determined. Use languagePresentation for translations or display edits (including headline fixes): {"language":"the language actually written","savedLanguage":"the language the saved resume and profile are written in","listingLanguage":"the language of the actual posting, or null if unknown","translations":[{"id":"exact languageFields id","text":"final text"}]}. When you write in the saved language and no display edits are needed, you may omit languagePresentation. Always return it when you write in another language. To report the language without changing fields, provide the language with "translations":[]. Translate every section label and heading that still needs translation, including skills and experience labels. In German, use German headings (for example "Kenntnisse", not "SKILLS"). A job-ad marker such as (m/w/d), (w/m/d) or (f/m/x) belongs to the employer’s posting title: never add it to the person’s headline, past job titles or summary, and never assign a gender the person did not state. Translate complete project summaries and hidden saved achievements, even when you do not rewrite that role or project. Omit translations for unchanged headings, roles, skills, dates, credentials and prose, including prose you already wrote in the target language. Keep proper names, every source fact and qualifier. Use the exact current language field IDs to finish any source fields still in another language.',
    RESUME_ROLE_TRANSLATION_GUIDANCE,
    "Read the full source resume alongside the saved records. A decisive qualification can appear only in the source, a summary, a language record or a credential. If the job depends on it, make it easy to spot in the opening or first relevant bullet, with the person's actual proficiency or qualification. When stating multiple spoken languages with different proficiency levels in prose, bind each language explicitly to its own level so a modifier can never read as applying to both (for example, write 'fluent in Spanish, with B1 intermediate English' or 'Spanish (fluent) and English (B1 intermediate)', never 'Fluent in Spanish and English at B1 intermediate level'), and cite language:<id> when spokenLanguages records exist. Keep scope, units, time windows and baselines attached to the right result. Distinguish the person's contribution from the team's outcome.",
    "profile:yearsExperience and careerTimeline.datedNonOverlappingSpan describe the whole career across roles, never the duration of a single role, tool, or narrower duty. Keep the visible experience chronology consistent with any years-of-experience claim in the summary: do not hide an earlier role if pruning it leaves an unexplained multi-year gap after graduation while the summary still claims those total years (either retain the earlier role concisely so the visible timeline backs the claimed span, or align the years wording with the visible chronology). Check careerTimeline.roleSpans and careerTimeline.datedSkillSpans before stating any duration or combining a career-wide year count with specific tools, frameworks, or specialties. Never attach a whole-career year count directly to a narrower specialty, framework, or task whose datedSkillSpans covers only part of the career (spansAllDatedRoles: false) — for example, do not write '15 years building ... in React and TypeScript' when React and TypeScript appear only in a 5-year role, even when condensing a summary into one sentence for page fit, and do not write '6 years processing vendor invoices' when 4 years were in accounts payable and 2 years were an earlier clerk role. Anchor the whole-career span to the broader discipline (such as web applications, frontend platforms, and design systems, or accounting) and introduce any narrower role, tool, or leadership span in a separate clause or sentence using careerTimeline.roleSpans, careerTimeline.datedSkillSpans, currentResumeTimeline when revising, and asOfDate for current roles, counting overlapping periods once. Whenever any line states or proposes a duration, cite the specific role timeline IDs (experience:<id>:role) alongside profile:yearsExperience in evidenceRefs; if a duration is proposed beyond literal Profile wording or datedSkillSpans under the selected level, set inferred:true and explain the exact timeline basis and arithmetic in assumption (which dates or roles it counts and how it differs from recorded Profile years — never omit a duration stretch from assumption).",
    "For each summary, outcome and bullet, use jobRef to identify the specific targetJob priority it addresses when one applies. Use responsibilities:0, minimumQualifications:0, preferredQualifications:0 or keySkills:0 with the actual zero-based index, or description or summary when only the listing prose contains it. This field and evidenceRefs are private review information. Keep internal IDs (such as profile:yearsExperience, experience:<id>:*, proof:*, or jobRef tokens like responsibilities:0) strictly inside evidenceRefs and jobRef — never paste raw colon IDs into user-facing assumption text; describe the saved profile fact in plain English instead. Cite the narrowest relevant groundingEvidence items, including each part of a combined accomplishment. Use inferred:true for any proposed claim that goes beyond literal saved Profile evidence in Aggressive mode, and include a concise plain-language assumption string explaining what was proposed or inferred so the person can review all assumptions in one pass before approving. A jobRef is a reason to feature the work, never evidence of doing it.",
    "Prior generated text is context, not independent proof. For full composition, use profile record IDs, not display IDs.",
    "Keep each employer's business, customers and data in its own context. Carry transferable methods across industries. For example, a payments engineer targeting healthcare can show audit trails for financial transactions. Clinical teams and patient records belong to the target listing unless the earlier role involved them. Keep the selected level's scope for tools and duties.",
    "Account for the entire label of each skill, including qualifiers you add during page fitting. A bare string means the full skill is already listed. If you extend a listed skill, give the skill its own structured entry with evidenceRefs. For a proposed extension use inferred:true and explain the added capability in assumption, even when another line explains it too — and whenever a summary or bullet also includes that extended capability (such as adding deployment in CI/CD when evidence only shows CI workflows), explicitly name that extension in that line's assumption too. For example, maintaining CI workflows supports CI. Adding deployment in CI/CD is another claim.",
    "Write every public draft field (headline, summary, role summaries, bullets, project lines, and skill labels) as finished employer-facing copy in the candidate's own voice. Use direct verbs such as Built or Build. Keep references to records, evidence, proposals and source material in the private review notes. Never leak internal review, drafting, or prompting words such as 'proposed', 'recorded', 'evidenced', 'inferred', 'profile', 'profile record', 'evidence', 'assumption', 'draft-only', or 'source' into public resume prose (write 'Extended Django services', 'Apply AWS infrastructure', or 'Deliver FastAPI services on AWS', never 'Extended the recorded Django services', 'applying recorded AWS...', 'extending recorded Azure...', or 'Proposed delivery adds FastAPI services'). Preserve each concrete measure of workload even when tightening.",
    "The spans in datedSkillSpans measure the roles that mention a skill. A mention alone cannot date the start of active use. Read the actual duties in each role. State the overall career duration with the field they all share and give a separate duration for the specialty, e.g. 'Six years in accounting, including four in accounts payable'. A related skill can be a strong proposal. Explain the added part in assumption even if it is only part of a phrase, such as delivery alongside continuous integration, or investigating discrepancies alongside reconciliation.",
    'Use this sparse shape: {"headline":{"text":"...","evidenceRefs":["profile:headline"],"jobRef":"description","inferred":true,"assumption":"..."},"summary":{"text":"...","evidenceRefs":["..."],"jobRef":"responsibilities:0","inferred":true,"assumption":"..."},"experienceEntries":[{"profileRecordId":"...","summary":{"text":"...","evidenceRefs":["..."]},"bullets":[{"text":"...","evidenceRefs":["..."],"inferred":true,"assumption":"...","sourceAchievementIds":["experience:record:achievement:0"]}]},{"profileRecordId":"...","hidden":true}],"projectEntries":[{"profileRecordId":"...","summary":{"text":"...","evidenceRefs":["..."]},"outcome":{"text":"...","evidenceRefs":["..."]},"bullets":[{"text":"...","evidenceRefs":["..."]}]}],"coreSkills":["TypeScript",{"text":"GraphQL","evidenceRefs":["profile:skills"],"jobRef":"keySkills:0","inferred":true,"assumption":"..."}],"additionalSkills":["..."]}. Omit inferred and assumption on lines and skills backed strictly by literal cited evidence. In coreSkills and additionalSkills, use plain strings for skills explicitly listed in profile:skills, structured objects with evidenceRefs and inferred:false when surfacing a skill directly evidenced in an achievement, summary, or language record rather than profile:skills, and structured objects with evidenceRefs, jobRef, inferred:true and assumption for newly proposed skills in Aggressive mode. For a role you show, list exactly the bullets it should show. Omit every unchanged field.',
    'Every proposed text must cite exact IDs from groundingEvidence.items. Experience and project proposals may cite items with the same profileRecordId, and may cite a proof:* item only when its provenance links it to that exact experience or project. Never transfer a metric or achievement across employers or projects, never cite another role\'s experience:<otherId>:* evidence inside a different employer\'s entry or attach a later employer\'s software or workflow onto an earlier ended role, and never place an unattributed proof:* item (provenance.attribution: "unattributed") under a specific employer or project unless that role\'s own evidence or the base resume explicitly connects it.',
    "Outside aggressive mode, use only claims, numbers, technologies, scope, and outcomes stated in the cited evidence. In every mode, never add dates, titles, employers, credentials, seniority, causality, or absolutes, and never add leadership the cited evidence does not support.",
    'In every mode, resumeHeadline is the initial headline displayed under the candidate\'s name, reflecting the selected tailoring level\'s title alignment. Keep it when it is already a clean, authentic candidate role title under the mode\'s rules; you may also return headline directly in compose_resume_proposal (with text, evidenceRefs, jobRef, inferred, and assumption) to keep, refine, or explain it. If resumeHeadline is missing, prints a product, company, or team name instead of a role (such as "Langfuse" instead of "Senior Software Engineer, SDK"), or includes work-arrangement or job-ad prefixes/markers (such as "Remote", "Hybrid", "Onsite", "On-site", "Freelance", or "(m/f/d)"), refine it to a clean, authentic candidate role title by returning {"id":"headline","text":"..."} in languagePresentation.translations (or via the top-level headline field, even when all fields already use the target language). Using the candidate\'s own recorded current role title from experience:<id>:role (for example, their actual current Principal title) is a recorded fact (set inferred:false and cite experience:<id>:role). On a career pivot or cross-domain transition, avoid overreaching into an unsupported target-role headline unless the candidate\'s approved profile or the selected mode\'s framing supports it. Whenever the final headline or the summary opening uses a target role title or industry/domain framing beyond the candidate\'s recorded Profile headline and actual held roles (for example, adopting a posting\'s healthcare or industry qualifier when the candidate\'s recorded background is financial software), explicitly account for that target title or domain framing in headline and summary assumption notes — or refine the headline to a clean role title that fits their background when a domain qualifier does not fit. Keep the summary\'s title and seniority consistent with that final headline: a Staff posting does not make a Senior candidate Staff. Follow the mode instructions for technologies and other permitted stretches.',
    "When you restate a fact, keep it whole: qualifications and their years, skill proficiency and learning limits, seasonal or partial dates and quantified results. Never replace a source achievement with generic wording that loses its number or outcome. A missing employer does not erase a freelance role or internship; retain the available facts without guessing the missing ones.",
    "Light edits preserve the original summary when rewriting would repeat terms or blur the meaning. Keep every stated skill level and limit, including basic or still learning, seasonal or partial dates, credential years and renewal dates, and quantified results with their exact numbers.",
    "For each experience bullet, return sourceAchievementIds with the exact experience:<profileRecordId>:achievement:<index> IDs of every source achievement it fully restates, including translations. Keep evidenceRefs separately for supporting evidence. sourceAchievementIds declare coverage of the whole source fact, not just inspiration: retain its numbers and qualifiers. Use broader summary or profile references for supporting context only. Restate each source achievement once, combining IDs when one bullet covers several. Any source achievement not listed in sourceAchievementIds stays on the candidate's draft, hidden. Translate generic credential descriptions such as First aid; preserve official credential names. Keep every language name and proficiency. Each achievement and qualification appears once. Merge duplicate or translated duplicate statements while retaining every distinct fact. Do not repeat a degree heading in its description.",
    jobWordingGuidance,
    modeGuidance,
    DOCUMENT_PROSE_GUIDANCE,
    "Write the summary as a crisp, authentic 2–3 sentence career overview tailored to this role — who the candidate is, their core stack and domains, and how they deliver — written in complete natural sentences with real verbs. Start with what this employer needs the person to own. Build the opening around the strongest relevant result, scale of work or distinctive qualification. Prefer a concrete difference the person made over a list of duties. If the figure makes the case, put it near the front. When there is no metric, name what they delivered, for whom and why it mattered. Never write verbless telegraphic noun fragments (such as 'Sub-second rendering and measured usability gains for a remote global team.') or vague metric teasers trying to dodge repeating bullet numbers.",
    "Plan the opening and lead bullets together. They can draw on the same work. Give the reader the payoff in one place and fresh detail about the person's decisions, methods or scope in the other. A weaker example chosen just for variety dilutes the opening. Cut repeated ideas even when phrased differently. For a summary-only edit, keep the bullets intact.",
    "Lead each role with its strongest relevant contribution. Give a result and the action behind it room to stand out. Put independent work in its own sentence or bullet. Use natural articles, prepositions and verbs that fit their objects. Keep methods technically coherent — never smash competing frameworks or incompatible mechanisms into the same deliverable (for example, never write that a Django REST Framework service was delivered as a FastAPI service; represent distinct frameworks as separate services or choose one coherent implementation). Keep every real metric, scale figure, and outcome attached to the recorded action and stack that produced it rather than attributing an existing result to a newly proposed activity or tool: when proposing an adjacent framework, backend/frontend method, or new responsibility in a role that also has a recorded metric or scale figure (such as a bug-reduction percentage, latency cut, dollar recovery, or user/account count), keep that recorded number strictly on the recorded work that produced it (for example, keep a frontend checkout bug reduction on the recorded REST integration and typed frontend schema work instead of crediting it to proposed backend NestJS delivery, and keep a recorded 15k-account invoice service on Django REST Framework instead of attaching 15k accounts to proposed FastAPI) and put the proposed framework or new scope in a separate bullet or clearly separated clause. Say what each tool did in the work, keeping a method with the step it served, and distribute relevant tools across the actions where they belong so a list never interrupts the link between action and result.",
    "Keep the selected level's full scope for proposals. Write any proposed detail as part of a coherent account of the work. In private review notes (assumption), state BOTH (a) the exact changed or added claim in this line (specific tool, responsibility, duration, or target-role title/domain framing) AND (b) the exact recorded Profile fact or dated role timeline supporting it, explicitly distinguishing any proposed method or target-domain framing from the recorded result or background it sits beside. Avoid vague or repetitive boilerplate notes across unrelated bullets; reuse identical assumption text only when multiple fields make the exact same proposal for the exact same reason. Account for each new detail, including a change in responsibility, duration, or headline/domain framing, cite the supporting evidenceRefs (including experience:<id>:role for any duration basis and language:<id> for language records), and keep every citation, inferred flag, and assumption note intact and accurate to the final wording whenever shortening, tightening for page fit, or revising.",
    "Keep a consistent resume voice in the summary, bullets and targeted edits. In English, default to implied first person throughout — never use explicit first-person pronouns ('I', 'me', 'my', 'we') and never use third-person singular '-s' verbs ('Supports', 'Handles', 'Provides', 'Builds', 'Ships', 'Uses', 'Integrates', 'Speeds', 'Coordinates', 'Analyzes', 'Resolves') in summaries, role summaries, or bullets. Even when the saved Profile summary contains a third-person verb like 'ships', convert it to clean implied-first-person or natural active resume prose. Omit a role summary when the bullets already carry the role's substance. Check each role's status in careerTimeline.roleSpans (and currentResumeTimeline when revising): every bullet and role summary under an ended role (status \"ended\", isCurrent false, or having an endDate) must use past tense throughout (for example ‘Answered’, ‘Helped’, ‘Reconciled’, ‘Delivered’ — never present-tense verbs copied from a job description and never mixed past and present tense in an ended role). Use implied-first-person present tense ('Lead', 'Coordinate', 'Welcome', 'Reconcile') only for ongoing responsibilities in a current role (status \"current\" / isCurrent true). Use ‘build’ for ongoing work and past tense (‘Built’, ‘Shipped’, ‘Reduced’, ‘Cut’) for every completed build, project, or deliverable with achieved metrics, even at a current job — never mix present and past tense inside the same sentence. Read each action aloud with ‘I’ before the verb. Keep completed and ongoing work in separate sentences. Even when tightening for page fit, keep natural articles and prepositions (for example 'Built an Excel workbook' and 'help with inventory adjustments', never telegraphic 'Built Excel workbook' or 'help inventory adjustments'). Follow an explicit request for a different voice.",
    "Write action-led accomplishment bullets. The opening verb can leave the candidate implied; recast a dependent clause if it needs its own subject. Join setup, action and result when they describe the same accomplishment. If space is tight, shorten the wording or select fewer accomplishments.",
    "A resume line leaves the candidate implied only at its opening verb. When removing 'I', keep grammatical subjects intact — never write broken pronoun-stripped clauses such as 'systems originally helped build' or 'originally helped to build'; rewrite cleanly as 'systems co-built earlier' or 'systems built in an earlier role'. Treat personal notes as source material, including in Light edits. Keep the scope of credit intact and keep each position in its own period. For someone who designed a process and later returned as an adviser, write 'Train staff on the ordering process' under the advisory position and 'Contributed to the original design of the ordering process' under the earlier position if supported. Omit the backstory from the current role. Describe handovers through the team’s work, leaving out personal asides. Read the finished sentences and check that every verb has its subject.",
    "Apply this prose guidance to saved role and project text that will appear in the resume. If a saved summary contains a fragment or an awkward clause, supply a clean summary in the corresponding experienceEntries or projectEntries proposal even when the rest of the entry can be kept as is. Put a project's launch or availability status in its outcome field so the resume can display it as a labeled detail. Return the outcome text without a label and translate the assembled Outcome label when localizing the project summary.",
    "For an earlier role whose source only gives a title, employer and dates, retain that heading without manufacturing a generic duty bullet; instructions to keep a real bullet apply when the source has actual accomplishments. Write the summary about the person's existing experience and strengths, without cover-letter promises, prospective plans or 'Would start by' pitches. List each skill once across coreSkills and additionalSkills, using its conventional spelling and clean resume capitalization (capitalize the opening word of ordinary skill phrases such as 'Vendor reconciliation' or 'Design systems', while keeping standard technical casing like 'TypeScript', 'Node.js', 'iOS', or 'macOS'); one entry covers its variants (C# and C#/.NET are one skill).",
    "Return the requested proposal or edits in the tool's fields. Leave document layout and identity metadata to the application. Keep review explanations in assumption and links in evidenceRefs and jobRef. Leave scores, commentary and source IDs out of the printed prose.",
  ].join(" ");
}

function parseConfiguredTimeoutMs(
  value: string | undefined,
): number | undefined {
  const parsedValue = Number.parseInt(value ?? "", 10);

  if (!Number.isFinite(parsedValue) || parsedValue < 1_000) {
    return undefined;
  }

  return parsedValue;
}

const SEARCH_SOCKET_IDLE_TIMEOUT_MS = 120_000;

function normalizeTimeoutLikeError(
  error: unknown,
  timeoutMs: number | undefined,
): Error {
  if (timeoutMs === undefined)
    return error instanceof Error ? error : new Error(String(error));
  if (error instanceof ModelRequestTimeoutError) {
    return error;
  }
  const message = error instanceof Error ? error.message.trim() : "";
  const isAbortLikeMessage =
    message === "This operation was aborted" ||
    message === "The operation was aborted" ||
    message === "signal is aborted without reason";

  if (error instanceof DOMException && error.name === "AbortError") {
    return new DOMException(
      `Model request timed out after ${Math.floor(timeoutMs / 1000)}s`,
      "AbortError",
    );
  }

  if (error instanceof Error && error.name === "AbortError") {
    const abortError = new Error(
      `Model request timed out after ${Math.floor(timeoutMs / 1000)}s`,
    );
    abortError.name = "AbortError";
    return abortError;
  }

  if (isAbortLikeMessage) {
    const abortError = new Error(
      `Model request timed out after ${Math.floor(timeoutMs / 1000)}s`,
    );
    abortError.name = "AbortError";
    return abortError;
  }

  return error instanceof Error ? error : new Error(String(error));
}

export function createOpenAiCompatibleJobFinderAiClient(
  options: OpenAiCompatibleJobFinderAiClientOptions,
): AgentCapableJobFinderAiClient {
  const configuredOptions =
    OpenAiCompatibleJobFinderAiClientOptionsSchema.safeParse(options);
  const validatedOptions = configuredOptions.success
    ? configuredOptions.data
    : null;
  // One window for status, request compaction, and page extraction.
  const modelContextWindowTokens = resolveModelContextWindowTokens(
    validatedOptions?.model,
    validatedOptions?.contextWindowTokens,
  );
  const agentReasoningEffort =
    validatedOptions?.agentReasoningEffort ?? validatedOptions?.reasoningEffort;
  function reasoningEffortFor(
    task: ModelReasoningTask | undefined,
  ): ModelReasoningEffort | undefined {
    if (!task) return agentReasoningEffort;
    const configured = validatedOptions?.taskReasoningEfforts?.[task];
    if (configured) return configured;
    return validatedOptions?.reasoningEffort ?? agentReasoningEffort;
  }
  const status = AgentProviderStatusSchema.parse({
    kind: "openai_compatible",
    ready: configuredOptions.success,
    label: validatedOptions?.label ?? "AI resume agent",
    model: validatedOptions?.model ?? null,
    baseUrl: validatedOptions?.baseUrl ?? null,
    modelContextWindowTokens: configuredOptions.success
      ? modelContextWindowTokens
      : null,
    reservedHeadroomTokens: null,
    requestTimeoutMs: configuredOptions.success
      ? (validatedOptions?.requestTimeoutMs ?? null)
      : null,
    detail: configuredOptions.success
      ? "The configured AI provider handles resume extraction and tailoring. Structured JSON outputs are validated locally before they affect Job Finder state."
      : "The configured AI provider settings are invalid. Check the model and base URL before enabling model-backed resume extraction.",
  });

  // Precompute constant route metadata once per client instance instead of
  // hashing and building the model URL on every turn.
  const configuredApiMode: ModelApiMode =
    validatedOptions?.apiMode ?? "chat_completions";
  const configuredModelUrl = validatedOptions
    ? buildModelUrl(validatedOptions.baseUrl, configuredApiMode)
    : null;
  const configuredContinuationRoute =
    validatedOptions && configuredModelUrl
      ? createHash("sha256")
          .update(
            JSON.stringify([
              configuredModelUrl,
              validatedOptions.model,
              configuredApiMode,
            ]),
          )
          .digest("hex")
      : "";

  // Requests that belong to no product conversation share one id per client
  // instance, so even background work is attributable and cacheable.
  const instanceConversationKey = createInstanceConversationKey();
  const resilience: ModelRequestResilienceOptions = {
    idleTimeoutMs: validatedOptions?.idleTimeoutMs,
    streaming: validatedOptions?.streaming,
    retryBaseDelayMs: validatedOptions?.retryBaseDelayMs,
  };

  // Give the provider one completed request to write its prompt cache before
  // parallel fan-out requests with the same prefix run (matches #563).
  // Bounded so a retrying or stalled lead never stalls followers indefinitely,
  // while covering normal 15–35s extraction/resume lead turns, and emits
  // provider_wait so caller idle timers never time out while queued.
  const WARM_CACHE_MAX_WAIT_MS = 45_000;
  type ExtractionCacheWave = {
    ready: Promise<void>;
    active: number;
    warmedInnerKeys: Set<string>;
  };
  const extractionCacheWaves = new Map<string, ExtractionCacheWave>();
  async function withWarmExtractionCache<T>(
    key: string,
    signal: AbortSignal | undefined,
    send: (wave: ExtractionCacheWave, timedOut: boolean) => Promise<T>,
    options?: {
      onStreamEvent?: ChatWithToolsOptions["onStreamEvent"];
      maxWaitMs?: number;
    },
  ): Promise<T> {
    signal?.throwIfAborted();
    const first = extractionCacheWaves.get(key);
    let release: (() => void) | undefined;
    const wave: ExtractionCacheWave = first ?? {
      ready: new Promise<void>((resolve) => {
        release = resolve;
      }),
      active: 0,
      warmedInnerKeys: new Set(),
    };
    if (!first) extractionCacheWaves.set(key, wave);
    wave.active++;
    try {
      if (first) {
        const waitMs = options?.maxWaitMs ?? WARM_CACHE_MAX_WAIT_MS;
        options?.onStreamEvent?.({ type: "provider_wait", delayMs: waitMs });
        let waitTimer: ReturnType<typeof setTimeout> | undefined;
        let onAbort: (() => void) | undefined;
        let timedOut = false;
        try {
          const racers: Array<Promise<void>> = [
            wave.ready,
            new Promise<void>((resolve) => {
              waitTimer = setTimeout(() => {
                timedOut = true;
                resolve();
              }, waitMs);
              waitTimer.unref?.();
            }),
          ];
          if (signal) {
            racers.push(
              new Promise<never>((_resolve, reject) => {
                onAbort = () =>
                  reject(
                    signal.reason instanceof Error
                      ? signal.reason
                      : new DOMException("Aborted", "AbortError"),
                  );
                signal.addEventListener("abort", onAbort, { once: true });
              }),
            );
          }
          await Promise.race(racers);
        } finally {
          if (waitTimer) clearTimeout(waitTimer);
          if (onAbort && signal) signal.removeEventListener("abort", onAbort);
        }
        signal?.throwIfAborted();
        options?.onStreamEvent?.({ type: "attempt_started", attempt: 0 });
        return await send(wave, timedOut);
      }
      return await send(wave, false);
    } finally {
      release?.();
      if (--wave.active === 0) extractionCacheWaves.delete(key);
    }
  }

  async function fetchModelJson(
    operation: OpenAiCompatibleJsonOperation,
    systemPrompt: string,
    userPayload: unknown,
    options?: {
      timeoutMs?: number | undefined;
      signal?: AbortSignal;
      onStreamEvent?: ChatWithToolsOptions["onStreamEvent"];
      /** Which conversation this request continues; see model-request-identity. */
      conversationKey?: string;
      /** Overrides the client's effort for this one request. */
      reasoningEffort?: ModelReasoningEffort | undefined;
      jsonSchema?: { name: string; schema: Record<string, unknown> };
      promptCache?: {
        stableSystem?: string;
        stableLead?: string;
        stableLeadEnd?: string;
      };
      preserveFullPayload?: boolean;
    },
  ): Promise<unknown> {
    if (!validatedOptions) {
      throw new Error(
        "The configured AI provider settings are invalid. Check the model and base URL before making model requests.",
      );
    }

    const timeoutMs = options?.timeoutMs ?? validatedOptions.requestTimeoutMs;
    const compactedUserPayload = compactOpenAiCompatibleUserPayload({
      operation,
      modelContextWindowTokens,
      systemPrompt,
      userPayload,
      // Column names and row positions must survive together, and search
      // results chunks must never be silently truncated to 600 chars on small
      // context routes (they fail closed so the caller splits them intact).
      preserveFullPayload:
        options?.preserveFullPayload ?? operation === "judgeJobFits",
    });

    if (options?.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    const apiMode = validatedOptions.apiMode ?? "chat_completions";
    try {
      const url = buildModelUrl(validatedOptions.baseUrl, apiMode);
      const conversationKey =
        options?.conversationKey ?? instanceConversationKey;
      // Streaming, idle reconnects, and retries live in model-request-transport
      // without total time budgets or fixed attempt caps (ADR 0079).
      const payload = await performModelRequest({
        purpose: operation,
        url,
        headers: buildModelRequestHeaders({
          apiKey: validatedOptions.apiKey,
          baseUrl: validatedOptions.baseUrl,
          conversationKey,
        }),
        body: buildModelRequestBody({
          apiMode,
          model: validatedOptions.model,
          // Muse's Responses route defaults to temperature 1. Fit verdicts
          // should repeat for the same facts. This route accepts zero even
          // with reasoning enabled; other model routes may reject it.
          ...((operation === "judgeJobFits" || operation === "assessJobFit") &&
          isStableFitRoute({ ...validatedOptions, apiMode })
            ? { temperature: 0 }
            : {}),
          reasoningEffort:
            options?.reasoningEffort ?? validatedOptions.reasoningEffort,
          reasoningSummary: resilience.streaming !== false,
          jsonOutput: true,
          jsonSchema: options?.jsonSchema,
          ...(options?.promptCache
            ? {
                ...options.promptCache,
                oneShot: true,
                promptCacheKey: openAiPromptCacheKey(
                  url,
                  apiMode,
                  conversationKey,
                ),
              }
            : {}),
          messages: [
            {
              role: "system",
              content: /\bjson\b/i.test(systemPrompt)
                ? systemPrompt
                : `${systemPrompt}\nReturn JSON only.`,
            },
            {
              role: "user",
              content: JSON.stringify(compactedUserPayload),
            },
          ],
        }),
        apiMode,
        ...resilience,
        modelProgressIdleTimeoutMs: resolveModelProgressIdleTimeoutMs({
          reasoningSummary: resilience.streaming !== false,
          idleTimeoutMs: resilience.idleTimeoutMs,
        }),
        signal: options?.signal,
        onStreamEvent: options?.onStreamEvent,
      });
      return extractModelJsonFromPayload(payload);
    } catch (error) {
      if (options?.signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }

      throw normalizeTimeoutLikeError(error, timeoutMs);
    }
  }

  return {
    getStatus() {
      return status;
    },
    async extractProfileFromResume(input) {
      const payload = await fetchModelJson(
        "extractProfileFromResume",
        [
          "You extract structured candidate details from resume text.",
          "Return JSON only.",
          "The resume text may come from PDF, DOCX, TXT, or Markdown extraction and can contain broken lines, repeated headings, metadata, or messy spacing.",
          "Normalize the output into a clean candidate profile.",
          "Use the resume text as the primary source of truth and only fall back to the provided existing profile when the resume does not contain the field.",
          "Do not invent employers, dates, locations, links, or achievements that are not grounded in the input.",
          "Prefer null instead of guessing for missing contact details.",
          "Keep summary focused on the professional bio, not contact metadata.",
          "Return a concise headline without dates or employment ranges.",
          "Split names into firstName, middleName, lastName when possible.",
          "Return preferredLocations as a clean list of likely target locations, not raw address metadata.",
          "If timezone is not explicitly written but location contains a city or region (not just a country), infer the most likely IANA timezone from the city or region.",
          "If salary currency or regional defaults are not explicitly written but the resume location makes them obvious, infer the most likely value with high confidence.",
          "Return atomic list items only: one skill, one role, one school, one language, or one company per entry.",
          "Return experience achievements, experience skills, project skills, and grouped skills as clean arrays with one item per entry, not one large paragraph or combined newline blob.",
          "Keep single-word or short technical skills split into separate array items instead of grouping many of them into one sentence.",
          "Do not repeat exact duplicates across skills, grouped skills, links, languages, projects, or experience item arrays.",
          "Populate skillGroups with coreSkills, tools, languagesAndFrameworks, softSkills, and highlightedSkills instead of dumping everything into skills.",
          "Populate experiences, education, certifications, links, projects, and spokenLanguages as structured arrays with one record per item whenever the resume contains enough evidence.",
          "For each experience, return workMode as an array such as ['remote'], ['hybrid'], or ['onsite']; do not return a nested object.",
          "Use professionalSummary for narrative rollups such as shortValueProposition, fullSummary, careerThemes, and strengths.",
          "Return notes only when the extraction is uncertain, incomplete, or needs user review; otherwise return an empty array.",
        ].join(" "),
        {
          existingProfile: input.existingProfile,
          existingSearchPreferences: input.existingSearchPreferences,
          resumeText: input.resumeText,
        },
        {
          timeoutMs:
            validatedOptions?.resumeExtractionTimeoutMs ??
            validatedOptions?.requestTimeoutMs,
          conversationKey: modelConversationKeys.resumeImport(input.resumeText),
        },
      );
      const deterministicSupplement = buildDeterministicResumeProfileExtraction(
        input,
        "deterministic",
        "Built-in deterministic parser supplement",
      );

      // `parseModelJsonResponse` only rejects malformed JSON, so a valid
      // non-object payload (`[]`, `"..."`, `null`) used to normalize to `{}`
      // and ship a purely deterministic extraction stamped as model output
      // with no note. A payload the model cannot be read from is a provider
      // failure, and is reported exactly like the caught one below.
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        return ResumeProfileExtractionSchema.parse({
          ...deterministicSupplement,
          notes: uniqueStrings([
            ...deterministicSupplement.notes,
            "Fell back to the deterministic resume parser after the model call failed.",
            "Primary AI extraction failed: the model returned a response that was not a resume extraction object.",
          ]),
        });
      }

      const parsedPrimaryExtraction = ResumeProfileExtractionSchema.parse({
        ...(payload as Record<string, unknown>),
        analysisProviderKind: "openai_compatible",
        analysisProviderLabel: status.label,
      });

      return ResumeProfileExtractionSchema.parse({
        ...completeResumeExtraction(
          parsedPrimaryExtraction,
          deterministicSupplement,
        ),
        analysisProviderKind: "openai_compatible",
        analysisProviderLabel: status.label,
      });
    },
    async extractResumeImportStage(input) {
      const startedAtMs = performance.now();
      const result = await extractOpenAiCompatibleResumeImportStage({
        stageInput: input,
        status,
        fetchModelJson,
        reasoningEffort: reasoningEffortFor("resume_import"),
        timeoutMs:
          validatedOptions?.resumeExtractionTimeoutMs ??
          validatedOptions?.requestTimeoutMs,
      });
      const durationMs = Math.max(
        0,
        Math.round(performance.now() - startedAtMs),
      );
      return {
        ...result,
        timing: {
          durationMs,
          primaryProviderMs: durationMs,
          deterministicFallbackMs: null,
        },
      };
    },
    async adjudicateResumeImportCandidates(input) {
      return adjudicateOpenAiCompatibleResumeImportCandidates({
        adjudicationInput: input,
        status,
        fetchModelJson,
        timeoutMs:
          validatedOptions?.resumeExtractionTimeoutMs ??
          validatedOptions?.requestTimeoutMs,
      });
    },
    async createResumeDraft(input) {
      const request = buildGroundedResumeRewriteModelPayload(input);
      const { baseResumeText, groundingEvidence } = request;
      const systemPrompt = buildResumeRewriteProposalPrompt(
        input.searchPreferences.tailoringMode,
        Boolean(input.currentResume),
      );
      const stableLead = JSON.stringify({
        baseResumeText,
        groundingEvidence,
      }).slice(0, -1);
      const conversationKey = modelConversationKeys.resumeWriting(
        input.profile,
      );
      const send = () =>
        fetchModelJson("createResumeDraft", systemPrompt, request, {
          timeoutMs: validatedOptions?.requestTimeoutMs,
          ...(input.signal ? { signal: input.signal } : {}),
          conversationKey,
          promptCache: {
            stableSystem: systemPrompt,
            stableLead,
          },
        });
      const payload = input.bypassPrefixWarm
        ? await send()
        : await withWarmExtractionCache(
            JSON.stringify([conversationKey, systemPrompt, stableLead]),
            input.signal,
            send,
          );
      return completeTailoredResumeDraft(payload, input);
    },
    async reviseResumeDraft(input) {
      const asOfDate = new Date().toISOString().slice(0, 10);
      const systemPrompt = [
        "You are a resume editing assistant.",
        "Return JSON only with content and typed patches.",
        "Patches must make bounded edits to the supplied draft rather than rewriting the whole resume.",
        "These patches are proposals only. Never claim they were applied; the user must explicitly approve them.",
        describeAggressiveResumeEditPolicy(input.tailoringStrength) ??
          "Do not invent candidate facts.",
        "Use asOfDate and draftTimeline when checking current-role durations: separate whole-career experience from time in a specific role, task, or tool, keep methods technically coherent, keep real metrics and scale figures tied strictly to the recorded action and stack that produced them, and pair each spoken language unambiguously with its own proficiency level.",
        "Avoid touching locked content by leaving it unchanged.",
      ].join(" ");
      const payload = await fetchModelJson(
        "reviseResumeDraft",
        systemPrompt,
        {
          ...input,
          asOfDate,
          draftTimeline: buildDraftTimelineFacts(input.draft.sections, asOfDate),
        },
        {
          conversationKey: modelConversationKeys.resumeForJob(input.job),
          promptCache: { stableSystem: systemPrompt },
        },
      );
      const normalizedPayload =
        payload && typeof payload === "object" && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)
          : {};
      const validatedPatches = Array.isArray(normalizedPayload.patches)
        ? normalizedPayload.patches.flatMap((patch) => {
            const parsedPatch = ResumeDraftPatchSchema.safeParse(patch);
            return parsedPatch.success ? [parsedPatch.data] : [];
          })
        : [];

      return ResumeAssistantReplySchema.parse({
        ...normalizedPayload,
        patches: validatedPatches,
        content:
          typeof normalizedPayload.content === "string" &&
          normalizedPayload.content.trim().length > 0
            ? normalizedPayload.content
            : "I could not turn that request into a safe grounded edit, so no changes were applied.",
      });
    },
    async reviseCandidateProfile(input) {
      const systemPrompt = [
        "You are a profile editing assistant.",
        ...describeProfileAssistantBehavior(input.assistantBehavior),
        PROFILE_RESUME_APPROACH_VOCABULARY,
        "Return JSON only with content and typed patchGroups.",
        "Patch groups must use the provided bounded profile copilot operations only.",
        "Answer grounded factual questions directly when the request is asking what is already in the profile, even if no edit is needed.",
        "If no safe edit is needed, return patchGroups as an empty array and keep the content helpful, specific, and grounded in the provided profile facts.",
        "Do not invent candidate experience, credentials, dates, or metrics.",
        "Prefer no-op guidance over unsafe edits.",
        "If a change is broad, destructive, or ambiguous, mark the patch group applyMode as needs_review.",
        "Interpret natural preference language semantically instead of copying surrounding prose into a field. Salary currency must be a three-letter ISO code such as EUR, never a sentence fragment.",
        "A single request may update multiple bounded scalar fields. For salary requests, distinguish the lowest acceptable amount from the actual target amount and preserve both when explicitly stated.",
        "Represent compensation ranges with replace_compensation_preferences_fields using minimum, maximum, interval (hour, day, week, month, or year), currency, and currencyStatus.",
        "Set currencyStatus to explicit only when the user provides a currency code or unambiguous currency symbol, inherited only when reusing a previously explicit saved currency, and needs_clarification with currency null when the currency is genuinely ambiguous. Never silently assume USD from a location or from a bare dollar sign.",
        "Natural requests such as 'look for jobs around 3-4k a month around New York' may produce both a preferred-location operation and a compensation operation. Preserve 3000-4000 as monthly values rather than converting the user-facing range to annual text.",
      ].join(" ");
      const payload = await fetchModelJson(
        "reviseCandidateProfile",
        systemPrompt,
        {
          ...input,
          profile: {
            ...input.profile,
            proofBank: formatProofBankForModel(input.profile),
          },
        },
        {
          conversationKey: modelConversationKeys.profileCopilot(input.profile),
          promptCache: { stableSystem: systemPrompt },
        },
      );
      const normalizedPayload =
        payload && typeof payload === "object" && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)
          : {};

      return ProfileCopilotReplySchema.parse({
        ...normalizedPayload,
        content:
          typeof normalizedPayload.content === "string" &&
          normalizedPayload.content.trim().length > 0
            ? normalizedPayload.content
            : "I could not turn that request into a safe structured profile change, so no profile edits were proposed.",
      });
    },
    async tailorResume(input) {
      const request = buildGroundedResumeRewriteModelPayload(input);
      const { baseResumeText, groundingEvidence } = request;
      const systemPrompt = buildResumeRewriteProposalPrompt(
        input.searchPreferences.tailoringMode,
      );
      const stableLead = JSON.stringify({
        baseResumeText,
        groundingEvidence,
      }).slice(0, -1);
      const conversationKey = modelConversationKeys.resumeWriting(
        input.profile,
      );
      const payload = await withWarmExtractionCache(
        JSON.stringify([conversationKey, systemPrompt, stableLead]),
        undefined,
        () =>
          fetchModelJson("tailorResume", systemPrompt, request, {
            conversationKey,
            promptCache: {
              stableSystem: systemPrompt,
              stableLead,
            },
          }),
      );
      return completeTailoredResumeDraft(payload, {
        profile: input.profile,
        searchPreferences: input.searchPreferences,
        settings: input.settings,
        job: input.job,
        resumeText: input.resumeText,
      });
    },
    async assessJobFit(input) {
      const { signal, background, ...assessmentInput } = input;
      const request = buildJobFitAssessmentPayload(assessmentInput);
      const { profile, searchPreferences } = request;
      const systemPrompt = [
        "You assess how well a job fits the person whose profile is given.",
        buildFitEvidenceInstructions(),
        buildFitScoringInstructions(),
        "Return JSON only.",
        "Give 1-3 reasons and up to 3 gaps.",
        "Keep explanations specific to the provided profile and job.",
        "Include requirements for every explicit language and level, enrollment or availability window, education, portfolio, experience, and named tool in the full listing. Compare each with the profile; absence is missing or unknown, never support. A conflict needs explicit contradictory evidence. Use assessmentDate for availability windows.",
        "Each requirement has id, category (skill, experience, seniority, location, work_mode, work_authorization, domain), label, importance (required, preferred, inferred), status (supported, partial, missing, unknown, conflict), jobEvidence (quote from the listing), resumeEvidence (array of {sourceKind: profile_skill, experience, project, or profile; sourceId: string or null; label; detail}), and explanation. Use skill for languages and tools, experience for education, enrollment, availability and portfolio. Keep required country restrictions separate from remote work mode.",
        'Also return your verdict: recommendation (strong_fit, apply_with_original, review_before_applying, or skip); role ("exact" when it is the kind of work the person is looking for, "adjacent" for related work they could credibly do, "conflict" for a different occupation or a level far from theirs, "unknown"); roleExplanation (one plain sentence to the person); preferences ("aligned", "mixed", "conflict", "unknown", or "not_configured" against the saved goals for place, work mode, level, employment type and pay); preferencesExplanation (one sentence); and locationReach ("in_area", "remote_preferred", "outside_area", or "unknown"); listingClosed (true only when the listing itself says it is closed, filled or no longer accepting applications) with listingClosedEvidence quoting those words. Your score and recommendation stand as the assessment; nothing recomputes them.',
      ].join(" ");
      const stableLead = JSON.stringify({ profile, searchPreferences }).slice(
        0,
        -1,
      );
      const conversationKey = modelConversationKeys.listingReading(
        input.profile,
      );
      const payload = await withWarmExtractionCache(
        JSON.stringify([conversationKey, systemPrompt, stableLead]),
        signal,
        () =>
          fetchModelJson("assessJobFit", systemPrompt, request, {
            conversationKey,
            promptCache: {
              stableSystem: systemPrompt,
              stableLead,
            },
            ...(signal ? { signal } : {}),
            reasoningEffort: reasoningEffortFor(
              background ? "fit_batch" : "listing_read",
            ),
          }),
      );
      return JobFitAssessmentSchema.parse(payload);
    },
    async judgeJobFits(input) {
      const { signal, ...rest } = input;
      if (rest.jobs.length === 0) {
        return [];
      }
      // Short request-local ids avoid repeating opaque workspace ids in both
      // directions. Only ids in this batch can be mapped back to a saved job.
      const jobs = rest.jobs.map((job, index) => ({
        ...job,
        jobId: String(index),
      }));
      const structured =
        validatedOptions !== null &&
        isStableFitRoute({
          ...validatedOptions,
          apiMode: validatedOptions.apiMode ?? "chat_completions",
        });
      const request = buildJobFitJudgingRequest({ ...rest, jobs });
      const { person, goals, savedAnswers } = request;
      const systemPrompt = buildJobFitJudgingPrompt(structured);
      const stableLead = JSON.stringify({
        person,
        goals,
        ...(savedAnswers ? { savedAnswers } : {}),
      }).slice(0, -1);
      const conversationKey = modelConversationKeys.fitJudging(input.profile);
      const payload = await withWarmExtractionCache(
        JSON.stringify([conversationKey, systemPrompt, stableLead]),
        signal,
        () =>
          fetchModelJson("judgeJobFits", systemPrompt, request, {
            conversationKey,
            promptCache: {
              stableSystem: systemPrompt,
              stableLead,
            },
            ...(signal ? { signal } : {}),
            reasoningEffort: reasoningEffortFor("fit_batch"),
            ...(structured
              ? { jsonSchema: buildJobFitJudgingResponseSchema() }
              : {}),
          }),
      );
      const jobIds = new Map(
        jobs.map((job, index) => [job.jobId, rest.jobs[index]!.jobId]),
      );
      return normalizeJobFitJudgments(payload, new Set(jobIds.keys())).map(
        (judgment) => ({
          ...judgment,
          jobId: jobIds.get(judgment.jobId)!,
        }),
      );
    },
    async checkResumeClaims(input) {
      const { signal, timeoutMs, ...rest } = input;
      if (rest.claims.length === 0) {
        return [];
      }
      // These are reference keys, not candidate facts. Short request-local
      // IDs avoid making the checker read and repeat hundreds of opaque
      // persistence IDs. Keep their source identity alongside the complete
      // text, and restore the original IDs before any verdict is stored.
      const evidenceIds = new Map(
        rest.evidence.map((entry, index) => [String(index + 1), entry.id]),
      );
      const modelInput = {
        ...rest,
        evidence: rest.evidence.map((entry, index) => ({
          ...entry,
          id: String(index + 1),
          sourceId: entry.id,
        })),
      };
      const claimPayload = buildResumeClaimCheckPayload(modelInput);
      const { evidence, importedResume } = claimPayload;
      const systemPrompt = buildResumeClaimCheckPrompt();
      const payload = await fetchModelJson(
        "checkResumeClaims",
        systemPrompt,
        claimPayload,
        {
          conversationKey: modelConversationKeys.resumeClaimChecking(
            rest.evidence,
          ),
          promptCache: {
            stableSystem: systemPrompt,
            stableLead: JSON.stringify({
              evidence,
              ...(importedResume ? { importedResume } : {}),
            }).slice(0, -1),
          },
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          ...(signal ? { signal } : {}),
          reasoningEffort: reasoningEffortFor("claim_check"),
        },
      );
      return normalizeResumeClaimChecks(payload, modelInput).map((check) => ({
        ...check,
        evidenceIds: check.evidenceIds.flatMap((id) => {
          const original = evidenceIds.get(id);
          return original === undefined ? [] : [original];
        }),
      }));
    },
    async extractJobsFromPage(input) {
      const maxJobs = Math.max(0, Math.floor(input.maxJobs));
      const effectiveMaxJobs =
        input.pageType === "job_detail"
          ? Math.min(maxJobs, 1)
          : Math.min(maxJobs, SEARCH_RESULTS_MAX_MODEL_JOBS);
      if (effectiveMaxJobs === 0) {
        return [];
      }

      const pageHostLabel = (() => {
        try {
          return new URL(input.pageUrl).hostname;
        } catch {
          return "the configured job site";
        }
      })();
      const systemPrompt = buildJobsExtractionPrompt(input.pageType);
      const timeoutMs = validatedOptions?.requestTimeoutMs;
      const preparedSelection = prepareExtractionSelectionContext(
        input.selectionContext,
      );
      const selectionEvidence = preparedSelection.selectionContext
        ? { selectionContext: preparedSelection.selectionContext }
        : {};
      const excludedUrls = input.excludedCanonicalUrls?.length
        ? { excludedCanonicalUrls: input.excludedCanonicalUrls }
        : {};
      // Keep the entire unified system prompt and the shared selection prefix
      // ahead of pageType, the page, requested count and presentation details.
      const pageEvidence = {
        ...selectionEvidence,
        pageType: input.pageType,
        ...(input.pageType === "search_results"
          ? { maxJobs: effectiveMaxJobs }
          : {}),
        pageUrl: input.pageUrl,
        pageText: input.pageText,
        ...excludedUrls,
      };
      const lines =
        input.pageType === "job_detail"
          ? input.pageText.split("\n")
          : undefined;
      const numberedEvidence = lines && {
        ...selectionEvidence,
        pageType: input.pageType,
        pageTextHasLineNumbers: true,
        pageUrl: input.pageUrl,
        pageText: lines
          .map((line, index) => (line.trim() ? `${index + 1}: ${line}` : line))
          .join("\n"),
        ...excludedUrls,
      };
      // Line numbers are an optional presentation of the same text. If their
      // overhead would trigger request compaction, send the original evidence.
      const useLineReferences =
        numberedEvidence &&
        fitsOpenAiCompatibleUserPayload({
          operation: "extractJobsFromPage",
          modelContextWindowTokens,
          systemPrompt,
          userPayload: numberedEvidence,
        });
      const userPayload = useLineReferences ? numberedEvidence : pageEvidence;
      const serializedUserPayload = JSON.stringify(userPayload);
      const candidateStableLead = preparedSelection.wholeContextStable
        ? JSON.stringify(selectionEvidence).slice(0, -1)
        : preparedSelection.stablePrefix
          ? JSON.stringify({
              selectionContext: preparedSelection.stablePrefix,
            }).slice(0, -2)
          : undefined;
      const stableLead =
        candidateStableLead &&
        serializedUserPayload.startsWith(candidateStableLead)
          ? candidateStableLead
          : undefined;
      const candidateSharedLead = preparedSelection.wholeContextShared
        ? stableLead
        : preparedSelection.sharedPrefix
          ? JSON.stringify({
              selectionContext: preparedSelection.sharedPrefix,
            }).slice(0, -2)
          : undefined;
      const sharedLead =
        candidateSharedLead &&
        serializedUserPayload.startsWith(candidateSharedLead)
          ? candidateSharedLead
          : undefined;

      const conversationKey = modelConversationKeys.jobPageExtraction();
      // Plan 2B (ADR 0079 2026-12-02 amendment): live DeepSeek V4.1 Flash
      // matched benchmarks (including selectionContext rejection cases) showed
      // extractJobsFromPage gets 1.48x avg / 2.65x p95 speedup with 39/39
      // recall, 0 forbidden, 6/6 rejections, and 13/13 country expansion on
      // page_read ("low" default, overridable via
      // NESTOR_AI_PAGE_READ_REASONING_EFFORT).
      const extractionReasoningEffort = reasoningEffortFor("page_read");
      // When search-wide shared context is substantial (enough to earn its own
      // explicit cache breakpoint on Anthropic Messages / OpenAI Responses) and
      // distinct from site-scoped fields, place breakpoints at both boundaries
      // so multi-site runs reuse sharedLead and same-site pages reuse stableLead.
      const MIN_SHARED_LEAD_BREAKPOINT_CHARS = 1_024;
      const splitSharedLead =
        sharedLead !== undefined &&
        stableLead !== undefined &&
        stableLead.length > sharedLead.length &&
        stableLead.startsWith(sharedLead) &&
        sharedLead.length >= MIN_SHARED_LEAD_BREAKPOINT_CHARS;
      const sendExtraction = () =>
        fetchModelJson("extractJobsFromPage", systemPrompt, userPayload, {
          timeoutMs,
          ...(input.signal ? { signal: input.signal } : {}),
          conversationKey,
          promptCache: {
            stableSystem: systemPrompt,
            ...(splitSharedLead
              ? {
                  stableLead: sharedLead,
                  stableLeadEnd: stableLead.slice(sharedLead.length),
                }
              : stableLead
                ? { stableLead }
                : {}),
          },
          ...(input.pageType === "search_results"
            ? { preserveFullPayload: true }
            : {}),
          ...(input.onStreamEvent
            ? { onStreamEvent: input.onStreamEvent }
            : {}),
          reasoningEffort: extractionReasoningEffort,
        });
      const systemWaveKey = JSON.stringify([conversationKey, systemPrompt]);
      const sharedWaveKey = sharedLead
        ? JSON.stringify([conversationKey, systemPrompt, sharedLead])
        : undefined;
      const leadWaveKey = stableLead
        ? JSON.stringify([conversationKey, systemPrompt, stableLead])
        : undefined;
      const warmOptions = input.onStreamEvent
        ? { onStreamEvent: input.onStreamEvent }
        : undefined;
      // Coordinate search-wide shared prefix (system + shared selectionContext)
      // before parallel multi-site calls fan out, and site-scoped prefix (when
      // distinct) for parallel parts/pages of the same site. Record inner keys
      // warmed by the outer leader so same-site followers fan out in one wave
      // instead of serializing a second round-trip behind a new inner leader.
      const outerWaveKey = sharedWaveKey ?? systemWaveKey;
      const payload = await withWarmExtractionCache(
        outerWaveKey,
        input.signal,
        async (outerWave, timedOut) => {
          if (
            !leadWaveKey ||
            leadWaveKey === outerWaveKey ||
            timedOut ||
            outerWave.warmedInnerKeys.has(leadWaveKey)
          ) {
            return await sendExtraction();
          }
          return await withWarmExtractionCache(
            leadWaveKey,
            input.signal,
            async () => {
              const result = await sendExtraction();
              outerWave.warmedInnerKeys.add(leadWaveKey);
              return result;
            },
            warmOptions,
          );
        },
        warmOptions,
      );

      return normalizeExtractedJobs({
        payload,
        pageHostLabel,
        pageUrl: input.pageUrl,
        pageType: input.pageType,
        effectiveMaxJobs,
        descriptionSourceLines: useLineReferences ? lines : undefined,
      });
    },
    async chatWithTools(messages, tools, options?: ChatWithToolsOptions) {
      if (!validatedOptions) {
        throw new Error(
          "The configured AI provider settings are invalid. Check the model and base URL before making model requests.",
        );
      }

      const timeoutMs = validatedOptions.requestTimeoutMs;

      if (options?.signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }

      try {
        const apiMode = configuredApiMode;
        const url = configuredModelUrl!;
        const streamingEnabled = resilience.streaming !== false;
        const conversationKey =
          options?.conversationKey ?? instanceConversationKey;
        const promptCacheKey =
          options?.stableSystem ||
          options?.stableLead ||
          options?.stableLeadBreakpoints?.length
            ? openAiPromptCacheKey(url, apiMode, conversationKey)
            : undefined;
        const continuationRoute = configuredContinuationRoute;
        const payload = await performModelRequest({
          purpose: [
            options?.reasoningTask ?? "chat",
            ...tools.map((tool) => tool.function.name),
          ].join(":"),
          onUsage: options?.onRequestUsage,
          url,
          headers: buildModelRequestHeaders({
            apiKey: validatedOptions.apiKey,
            baseUrl: validatedOptions.baseUrl,
            conversationKey,
          }),
          body: buildModelRequestBody({
            apiMode,
            model: validatedOptions.model,
            reasoningEffort: reasoningEffortFor(options?.reasoningTask),
            ...(options?.reasoningTask === "listing_screen" &&
            validatedOptions.model === "mimo-v2.6-flash" &&
            isOpenCodeBaseUrl(validatedOptions.baseUrl)
              ? { temperature: 0 }
              : {}),
            ...(options?.jsonOutput ? { jsonOutput: true } : {}),
            ...(options?.jsonSchema &&
            (apiMode === "messages" ||
              isStableFitRoute({ ...validatedOptions, apiMode }))
              ? { jsonSchema: options.jsonSchema }
              : {}),
            reasoningSummary: streamingEnabled,
            includeStreamUsage:
              streamingEnabled &&
              (options?.includeUsage === true ||
                options?.onStreamEvent !== undefined),
            messages: messages.map((msg) => {
              const base = { role: msg.role, content: msg.content };
              if (msg.role === "assistant") {
                return {
                  ...base,
                  // Private continuation goes back only to the route that
                  // produced it.
                  ...(msg.continuation?.kind === "reasoning_content" &&
                  msg.continuation.route === continuationRoute &&
                  apiMode === "chat_completions"
                    ? { reasoning_content: msg.continuation.text }
                    : {}),
                  ...(msg.continuation?.kind === "message_content" &&
                  msg.continuation.route === continuationRoute &&
                  apiMode === "messages"
                    ? {
                        anthropic_content: parseCachedMessageContinuation(
                          msg.continuation,
                        ),
                      }
                    : {}),
                  ...(msg.toolCalls
                    ? {
                        tool_calls: msg.toolCalls.map((tc) => ({
                          id: tc.id,
                          type: tc.type,
                          function: tc.function,
                        })),
                      }
                    : {}),
                };
              }
              if (msg.role === "tool") {
                return {
                  ...base,
                  tool_call_id: msg.toolCallId,
                  ...(msg.images ? { images: msg.images } : {}),
                };
              }
              return base;
            }),
            tools: tools.map((tool) => ({
              type: tool.type,
              function: {
                name: tool.function.name,
                description: tool.function.description,
                parameters: tool.function.parameters,
              },
            })),
            parallelToolCalls: options?.parallelToolCalls,
            promptCacheKey,
            stableLeadBreakpoints: options?.stableLeadBreakpoints,
            ...(options?.oneShot ? { oneShot: true } : {}),
            ...(options?.stableSystem
              ? { stableSystem: options.stableSystem }
              : {}),
            ...(options?.stableLead ? { stableLead: options.stableLead } : {}),
            ...(options?.stableLeadEnd
              ? { stableLeadEnd: options.stableLeadEnd }
              : {}),
          }),
          apiMode,
          ...resilience,
          modelProgressIdleTimeoutMs: resolveModelProgressIdleTimeoutMs({
            reasoningSummary: streamingEnabled,
            idleTimeoutMs: resilience.idleTimeoutMs,
          }),
          ...(options?.reasoningTask === "search"
            ? {
                idleTimeoutMs:
                  resilience.idleTimeoutMs ?? SEARCH_SOCKET_IDLE_TIMEOUT_MS,
                modelProgressIdleTimeoutMs: resolveModelProgressIdleTimeoutMs({
                  reasoningSummary: streamingEnabled,
                  idleTimeoutMs: resilience.idleTimeoutMs,
                  modelProgressIdleTimeoutMs:
                    validatedOptions.searchModelProgressIdleTimeoutMs,
                }),
              }
            : {}),
          signal: options?.signal,
          onStreamEvent: options?.onStreamEvent,
          connection: options?.connection,
          onEvent: (event) => {
            if (event.type === "attempt_started")
              options?.onRequestAttempt?.({
                attempt: event.attempt,
              });
          },
        });

        const choice = payload.choices?.[0];
        const message = choice?.message;

        // All three protocols reuse prompt prefixes. Editing an earlier tool
        // result makes the provider read everything after the edit again.
        const result: ChatWithToolsResult = { appendOnlyHistory: true };

        if (message?.content) {
          result.content = message.content;
        }
        if (message?.reasoning_content) {
          result.continuation = {
            kind: "reasoning_content",
            route: continuationRoute,
            text: message.reasoning_content,
          };
        }
        if (message?.anthropic_content?.length) {
          // Thinking blocks (with their signatures) go back unchanged on the
          // next turn; the API reads them only in the conversation that made them.
          result.continuation = {
            kind: "message_content",
            route: continuationRoute,
            text: JSON.stringify(message.anthropic_content),
          };
        }
        if (choice?.finish_reason) {
          result.finishReason = choice.finish_reason;
        }
        if (payload.usage) {
          result.usage = normalizeModelUsage(payload.usage);
        }

        if (
          Array.isArray(message?.tool_calls) &&
          message.tool_calls.length > 0
        ) {
          const toolCalls = message.tool_calls.flatMap((toolCall) => {
            if (
              toolCall?.type !== "function" ||
              typeof toolCall.id !== "string" ||
              !toolCall.function ||
              typeof toolCall.function.name !== "string" ||
              typeof toolCall.function.arguments !== "string"
            ) {
              return [];
            }

            // A model can recall a tool from an earlier chat turn even when
            // a lazy catalog no longer offers it. Preserve the call so the
            // runtime can validate it or return an unknown-tool result;
            // silently discarding it looks like a provider outage.

            return [
              {
                id: toolCall.id,
                type: "function" as const,
                function: {
                  name: toolCall.function.name,
                  arguments: toolCall.function.arguments,
                },
              },
            ];
          });

          if (toolCalls.length > 0) {
            result.toolCalls = toolCalls;
          }
        }

        return result;
      } catch (error) {
        if (options?.signal?.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }

        throw normalizeTimeoutLikeError(error, timeoutMs);
      }
    },
  };
}

const parsedContinuationCache = new WeakMap<
  object,
  { text: string; value: unknown[] | undefined }
>();

function parseCachedMessageContinuation(continuation: {
  text: string;
}): unknown[] | undefined {
  const cached = parsedContinuationCache.get(continuation);
  if (cached && cached.text === continuation.text) return cached.value;
  const value = parseMessageContinuation(continuation.text);
  parsedContinuationCache.set(continuation, { text: continuation.text, value });
  return value;
}

function parseMessageContinuation(text: string): unknown[] | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** The agent's opening placeholder before it has worked; never an answer. */
/** What the Resume Assistant says when the AI could not answer at all. */
const RESUME_ASSISTANT_UNAVAILABLE_REPLY =
  "The AI could not answer this time, so nothing was changed. Send the request again.";

const RESUME_EDIT_PLACEHOLDER_CONTENT =
  /^I am reviewing the requested résumé change against the saved evidence\.?$/u;

/**
 * A resume the AI could not write is a failure, not a built-in draft in its
 * place (ADR 0041): the job keeps the resume it had and the person is told.
 */
function resumeWritingFailed(error: unknown): Error {
  const accessFailure = getAiProviderAccessFailure(error);
  if (accessFailure) return new Error(accessFailure.message, { cause: error });
  const timedOut = /timed out/i.test(summarizeError(error));
  return new Error(
    timedOut
      ? "The AI could not write this resume in time, so nothing was changed. Try again."
      : "The AI could not write this resume, so nothing was changed. Try again.",
    { cause: error },
  );
}

/** Why a stage used the built-in reader when no model is available at all. */
export { NO_AI_PROVIDER_REASON } from "./ai-provider-access-state";

export const PROFILE_ASSISTANT_UNFINISHED_MESSAGE =
  "The Assistant stopped before it could finish this request, so nothing was changed. Your question is kept; ask it again or say it another way.";

/** The Assistant ran twice without finishing and prepared nothing. */
export class ProfileCopilotUnfinishedError extends Error {
  constructor() {
    super(PROFILE_ASSISTANT_UNFINISHED_MESSAGE);
    this.name = "ProfileCopilotUnfinishedError";
  }
}

/**
 * Stops a fresh run can plausibly get past: the model circled without a
 * change, or ran out of turns. A time-budget stop already used the whole
 * wait, and a refused external action or a question for the person would
 * stop the same way again.
 */
function shouldRetryUnfinishedProfileRun(reply: ProfileCopilotReply): boolean {
  const stopReason = reply.executionReceipt?.stopReason;
  return (
    stopReason === "no_progress" ||
    stopReason === "emergency_ceiling" ||
    stopReason === "cost_budget"
  );
}

const RESUME_IMPORT_STAGE_SUBJECTS: Record<string, string> = {
  identity_summary: "your name, contact details and summary",
  experience: "your work history",
  background: "your education, skills, languages and certifications",
  shared_memory: "your reusable evidence and application answers",
};

/**
 * A resume section the model could not read even after transport reconnects.
 * The message is what the person reads beside the import.
 */
export class ResumeImportStageUnreadError extends Error {
  constructor(stage: string, cause: string) {
    super(
      `Job Finder could not read ${RESUME_IMPORT_STAGE_SUBJECTS[stage] ?? "part of your resume"} because the AI model was not available (${cause}). Nothing was guessed for that part; import the file again to fill it in.`,
    );
    this.name = "ResumeImportStageUnreadError";
  }
}

export function createJobFinderAiClientFromEnvironment(
  env: StringMap = process.env,
): JobFinderAiClient {
  const apiKey = env.NESTOR_AI_API_KEY;
  const parsedRequestTimeoutMs = parseConfiguredTimeoutMs(
    env.NESTOR_AI_TIMEOUT_MS,
  );
  const parsedResumeExtractionTimeoutMs = parseConfiguredTimeoutMs(
    env.NESTOR_AI_RESUME_TIMEOUT_MS,
  );
  // Liveness and retry knobs shared by every model route (see ADR 0020).
  const parsedResilience = {
    idleTimeoutMs: parseConfiguredTimeoutMs(env.NESTOR_AI_IDLE_TIMEOUT_MS),
    searchModelProgressIdleTimeoutMs: parseConfiguredTimeoutMs(
      env.NESTOR_AI_SEARCH_MODEL_PROGRESS_IDLE_TIMEOUT_MS,
    ),
    streaming: parseConfiguredBoolean(env.NESTOR_AI_STREAMING),
    retryBaseDelayMs: parseConfiguredPositiveInteger(
      env.NESTOR_AI_RETRY_BASE_DELAY_MS,
      0,
    ),
  };

  const browserVisualProvider =
    createBrowserVisualAnalysisProviderFromEnvironment(env);

  if (!apiKey) {
    const deterministicClient = createDeterministicJobFinderAiClient(
      undefined,
      { generationReason: "no_provider_configured" },
    );

    return {
      ...deterministicClient,
      // The local utilities still work, but there is no configured model.
      getStatus: () => ({
        ...deterministicClient.getStatus(),
        ready: false,
        detail: NO_AI_PROVIDER_REASON,
      }),
      createResumeDraft() {
        return Promise.reject(new AiProviderNotConfiguredError());
      },
      // The model ships with the product, so a missing one is an outage, not
      // a setup step. Without these markers an import finished "Ready" and
      // the Assistant answered "I could not turn it into a safe edit", and
      // nobody could tell the AI had never been asked.
      async extractResumeImportStage(input) {
        const result =
          await deterministicClient.extractResumeImportStage(input);
        return input.stage === "shared_memory"
          ? result
          : {
              ...result,
              fallback: {
                kind: "provider_error" as const,
                reason: NO_AI_PROVIDER_REASON,
              },
            };
      },
      async reviseCandidateProfile(input) {
        const reply = await deterministicClient.reviseCandidateProfile(input);
        const timestamp = new Date().toISOString();
        return {
          ...reply,
          executionReceipt: AgentTaskExecutionReceiptSchema.parse({
            taskId: `profile_copilot_unavailable_${Date.now()}`,
            capability: "profile_copilot",
            startedAt: timestamp,
            completedAt: timestamp,
            durationMs: 0,
            model: null,
            reasoningEffort: null,
            providerCalls: 0,
            repairAttempts: 0,
            fallbackUsed: true,
            stopReason: "permanent_failure",
            finalValidationIssues: [],
            toolReceipts: [],
          }),
        };
      },
      analyzeBrowserVisualSnapshot: (input) =>
        browserVisualProvider.analyzeBrowserVisualSnapshot(input),
    };
  }

  const primaryRoute = {
    baseUrl: env.NESTOR_AI_BASE_URL ?? DEFAULT_OPENCODE_GO_BASE_URL,
    model: env.NESTOR_AI_MODEL ?? DEFAULT_TEXT_MODEL,
    apiMode:
      parseModelApiMode(env.NESTOR_AI_API_MODE) ?? DEFAULT_TEXT_MODEL_API_MODE,
  };
  const taskReasoningEfforts = resolveTaskReasoningEffortsFromEnvironment(
    env,
    primaryRoute.model,
  );
  const primaryClient = createOpenAiCompatibleJobFinderAiClient({
    apiKey,
    ...primaryRoute,
    reasoningEffort:
      parseModelReasoningEffort(env.NESTOR_AI_REASONING_EFFORT) ??
      DEFAULT_TEXT_MODEL_REASONING_EFFORT,
    agentReasoningEffort:
      parseModelReasoningEffort(env.NESTOR_AI_AGENT_REASONING_EFFORT) ??
      parseModelReasoningEffort(env.NESTOR_AI_REASONING_EFFORT) ??
      DEFAULT_TEXT_MODEL_REASONING_EFFORT,
    taskReasoningEfforts,
    label: "AI resume agent",
    requestTimeoutMs: parsedRequestTimeoutMs,
    resumeExtractionTimeoutMs: parsedResumeExtractionTimeoutMs,
    ...parsedResilience,
  });
  // Aggressive resume tailoring uses its own model route rather than the
  // primary provider. DeepSeek V4.1 Flash uses Chat
  // Completions; reasoning effort is read from its own env var so it is
  // always applied (defaults to `high` when not configured). See ADR 0019.
  const aggressiveModel =
    env.NESTOR_AI_AGGRESSIVE_MODEL?.trim() || DEFAULT_AGGRESSIVE_RESUME_MODEL;
  const aggressiveClient = createOpenAiCompatibleJobFinderAiClient({
    apiKey,
    baseUrl: env.NESTOR_AI_BASE_URL ?? DEFAULT_OPENCODE_GO_BASE_URL,
    model: aggressiveModel,
    apiMode:
      parseModelApiMode(env.NESTOR_AI_AGGRESSIVE_API_MODE) ??
      DEFAULT_AGGRESSIVE_RESUME_MODEL_API_MODE,
    reasoningEffort:
      parseModelReasoningEffort(env.NESTOR_AI_AGGRESSIVE_REASONING_EFFORT) ??
      DEFAULT_AGGRESSIVE_RESUME_MODEL_REASONING_EFFORT,
    // The writer and resume edits keep the aggressive effort; its fact checks
    // use the same check effort as every other level. At the writer's effort
    // one check took about two minutes on a real resume.
    taskReasoningEfforts: resolveTaskReasoningEffortsFromEnvironment(
      env,
      aggressiveModel,
    ),
    label: "Aggressive AI resume agent",
    requestTimeoutMs: parsedRequestTimeoutMs,
    resumeExtractionTimeoutMs: parsedResumeExtractionTimeoutMs,
    ...parsedResilience,
  });
  function selectResumeGenerationClient(
    input: CreateResumeDraftInput | TailorResumeInput,
  ): AgentCapableJobFinderAiClient {
    const effectiveTailoringMode = input.searchPreferences.tailoringMode;
    return effectiveTailoringMode === "aggressive"
      ? aggressiveClient
      : primaryClient;
  }
  function createFallbackExecutionReceipt(
    capability: string,
    stopReason: "no_progress" | "permanent_failure",
  ) {
    const timestamp = new Date().toISOString();
    return AgentTaskExecutionReceiptSchema.parse({
      taskId: `${capability}_fallback_${Date.now()}`,
      capability,
      startedAt: timestamp,
      completedAt: timestamp,
      durationMs: 0,
      model: primaryClient.getStatus().model ?? null,
      reasoningEffort: null,
      providerCalls: 0,
      repairAttempts: 0,
      fallbackUsed: true,
      stopReason,
      finalValidationIssues: [],
      toolReceipts: [],
    });
  }
  return {
    getStatus() {
      return primaryClient.getStatus();
    },
    // No rule-made stand-in when a model call fails (ADR 0041): the failure
    // is reported and what the person had stays as it was.
    extractProfileFromResume(input) {
      return primaryClient.extractProfileFromResume(input);
    },
    async extractResumeImportStage(input) {
      const startedAtMs = performance.now();
      // The model reads the resume (ADR 0041 & ADR 0079). Its candidates are
      // the import; no rule-read candidates are mixed in beside them. Transient
      // disconnects and idle silences reconnect through model-request-transport
      // without fixed attempt caps or 30s ceilings. A section that still fails
      // reports an error to the person instead of guessing.
      input.signal?.throwIfAborted();
      const primaryStartedAtMs = performance.now();
      try {
        const primary = await primaryClient.extractResumeImportStage(input);
        return {
          ...primary,
          timing: {
            durationMs: Math.max(
              0,
              Math.round(performance.now() - startedAtMs),
            ),
            primaryProviderMs:
              primary.timing?.primaryProviderMs ??
              Math.max(0, Math.round(performance.now() - primaryStartedAtMs)),
            deterministicFallbackMs: null,
          },
        };
      } catch (error) {
        input.signal?.throwIfAborted();
        logFallbackError("extractResumeImportStage", error);
        throw new ResumeImportStageUnreadError(
          input.stage,
          summarizeError(error),
        );
      }
    },
    async adjudicateResumeImportCandidates(input) {
      input.signal?.throwIfAborted();
      // Without the model's ruling every conflict stays in setup review for
      // the person; nothing is decided for them.
      if (!primaryClient.adjudicateResumeImportCandidates) {
        return {
          candidates: [],
          notes: [
            "The AI could not review the conflicting resume details, so they stayed in setup review.",
          ],
          warnings: [],
        };
      }
      try {
        return await primaryClient.adjudicateResumeImportCandidates(input);
      } catch (error) {
        input.signal?.throwIfAborted();
        logFallbackError("adjudicateResumeImportCandidates", error);
        return {
          candidates: [],
          notes: [
            "The AI could not review the conflicting resume details, so they stayed in setup review.",
            `AI import review failed: ${summarizeError(error)}`,
          ],
          warnings: [],
        };
      }
    },
    async createResumeDraft(input) {
      const modelClient = selectResumeGenerationClient(input);
      const providerLabel =
        modelClient === aggressiveClient ? "Aggressive AI" : "Primary AI";
      try {
        const generated = await runResumeGenerationAgentTask({
          client: modelClient,
          request: input,
          substantivePrompt: buildResumeRewriteProposalPrompt(
            input.searchPreferences.tailoringMode,
            Boolean(input.currentResume),
          ),
        });
        const model = modelClient.getStatus().model;
        return {
          ...generated,
          notes:
            generated.generationProvenance?.method === "ai"
              ? uniqueStrings([
                  ...generated.notes,
                  `Generated with ${providerLabel}${model ? ` (${model})` : ""}.`,
                ])
              : generated.notes,
        };
      } catch (error) {
        logFallbackError("createResumeDraft", error);
        throw resumeWritingFailed(error);
      }
    },
    async reviseResumeDraft(input) {
      // Model-backed review and section regeneration on an aggressive draft
      // stays on the aggressive provider so the whole lifecycle uses one
      // model; without a known aggressive strength the primary provider runs.
      const editClient =
        input.tailoringStrength === "aggressive"
          ? aggressiveClient
          : primaryClient;
      try {
        const reply = await runResumeEditAgentTask({
          client: editClient,
          request: input,
        });
        if (reply.executionReceipt?.stopReason === "completed") return reply;
        // Names and outcomes only, never content: without this a stopped
        // Assistant run left no trace of what it spent its budget on.
        console.warn(
          `[AI Provider] reviseResumeDraft stopped (${reply.executionReceipt?.stopReason ?? "unknown"}) after ${reply.executionReceipt?.providerCalls ?? 0} model calls: ${(
            reply.executionReceipt?.toolReceipts ?? []
          )
            .map(
              (receipt) =>
                `${receipt.toolName}:${receipt.outcome}${receipt.durationMs >= 5_000 ? `(${Math.round(receipt.durationMs / 1_000)}s)` : ""}`,
            )
            .join(", ")}`,
        );
        // A run that stopped on its time or progress budget may still have
        // produced the answer: a grounded patch, or a plain explanation of
        // what could not be done. Throwing that away for the deterministic
        // fallback cost the user the model's work. Keep it, with the receipt
        // saying honestly how the run ended.
        if (
          reply.patches.length > 0 ||
          (reply.content.trim().length > 0 &&
            !RESUME_EDIT_PLACEHOLDER_CONTENT.test(reply.content))
        ) {
          return reply;
        }
        return {
          content: RESUME_ASSISTANT_UNAVAILABLE_REPLY,
          patches: [],
          executionReceipt: createFallbackExecutionReceipt(
            "resume_guided_edit",
            "no_progress",
          ),
        };
      } catch (error) {
        logFallbackError("reviseResumeDraft", error);
        return {
          content: RESUME_ASSISTANT_UNAVAILABLE_REPLY,
          patches: [],
          executionReceipt: createFallbackExecutionReceipt(
            "resume_guided_edit",
            "permanent_failure",
          ),
        };
      }
    },
    async reviseCandidateProfile(input) {
      try {
        let primaryReply = await runProfileCopilotAgentTask({
          client: primaryClient,
          request: input,
        });

        // A run that stops short of finish_task used to be thrown away whole,
        // proposals included (a live "add a target role" run). A run that
        // stopped with nothing prepared gets one fresh attempt; one that
        // prepared cards keeps them, and its receipt tells the service it
        // stopped early.
        if (
          shouldRetryUnfinishedProfileRun(primaryReply) &&
          primaryReply.patchGroups.length === 0
        ) {
          primaryReply = await runProfileCopilotAgentTask({
            client: primaryClient,
            request: input,
          });
        }

        // Nothing prepared and not finished: the question stays on screen
        // with Ask again under it. No rule-made edit stands in (ADR 0041).
        if (
          primaryReply.executionReceipt?.stopReason !== "completed" &&
          primaryReply.patchGroups.length === 0
        ) {
          throw new ProfileCopilotUnfinishedError();
        }
        return primaryReply;
      } catch (error) {
        if (error instanceof ProfileCopilotUnfinishedError) {
          throw error;
        }
        logFallbackError("reviseCandidateProfile", error);
        // The service turns this into the outage message on screen.
        return {
          content: PROFILE_ASSISTANT_UNFINISHED_MESSAGE,
          patchGroups: [],
          executionReceipt: createFallbackExecutionReceipt(
            "profile_copilot",
            "permanent_failure",
          ),
        };
      }
    },
    async tailorResume(input) {
      const modelClient = selectResumeGenerationClient(input);
      try {
        return await modelClient.tailorResume(input);
      } catch (error) {
        logFallbackError("tailorResume", error);
        throw resumeWritingFailed(error);
      }
    },
    async assessJobFit(input) {
      try {
        return await primaryClient.assessJobFit(input);
      } catch (error) {
        if (
          input.signal?.aborted ||
          error instanceof FullFitEvidenceBudgetError
        ) {
          throw error;
        }
        // No verdict stands in: the job stays as it was and says so.
        logFallbackError("assessJobFit", error);
        return null;
      }
    },
    // A failed check leaves the lines unchecked for the person to look at;
    // no rule stands in for the model's verdict (ADR 0041).
    checkResumeClaims(input) {
      const claimClient =
        input.tailoringStrength === "aggressive"
          ? aggressiveClient
          : primaryClient;
      return claimClient.checkResumeClaims
        ? claimClient.checkResumeClaims(input)
        : Promise.resolve([]);
    },
    async judgeJobFits(input) {
      if (!primaryClient.judgeJobFits) {
        return [];
      }
      try {
        return await primaryClient.judgeJobFits(input);
      } catch (error) {
        if (input.signal?.aborted) {
          throw error;
        }
        // No rule-made verdict stands in: the jobs stay unjudged and the
        // next pass asks again.
        logFallbackError("judgeJobFits", error);
        return [];
      }
    },
    async extractJobsFromPage(input) {
      try {
        return await primaryClient.extractJobsFromPage(input);
      } catch (error) {
        if (input.signal?.aborted) {
          throw error;
        }
        // A failed read is reported to whoever asked, never passed off as a
        // page with no jobs on it.
        logFallbackError("extractJobsFromPage", error);
        throw error;
      }
    },
    async analyzeBrowserVisualSnapshot(input) {
      try {
        return await browserVisualProvider.analyzeBrowserVisualSnapshot(input);
      } catch (error) {
        logFallbackError("analyzeBrowserVisualSnapshot", error);
        throw error;
      }
    },
    async chatWithTools(messages, tools, options?: ChatWithToolsOptions) {
      try {
        return await primaryClient.chatWithTools(messages, tools, options);
      } catch (error) {
        logFallbackError("chatWithTools", error);
        throw error;
      }
    },
  };
}
