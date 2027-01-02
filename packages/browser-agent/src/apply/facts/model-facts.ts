import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import {
  applicationJobFacts,
  applicationSavedAnswers,
  serializeApplicationData,
} from "./application-facts";
import type { ApplyAgentConfig, ApplyAnswerSources } from "../types";
import { modelHistory } from "./application-history";
import { storedFacts } from "./stored-facts";
import { applicationOwnerFacts } from "./owner-facts";

/** Long catalog values already present in the facts need only their exact address. */
function modelOwnerFacts(
  sources: ApplyAnswerSources,
  options: { payDisclosed: boolean },
) {
  const facts = applicationOwnerFacts(sources);
  const paths = new Map<string, string | null>();
  const escape = (key: string) =>
    key.replaceAll("~", "~0").replaceAll("/", "~1");
  const index = (value: unknown, path: string): void => {
    if (typeof value === "string")
      paths.set(value, paths.has(value) ? null : path);
    else if (value && typeof value === "object")
      for (const [key, child] of Object.entries(value))
        index(child, `${path}/${escape(key)}`);
  };
  index(facts, "");
  const recordPath = (id: string): string | undefined => {
    for (const root of ["experiences", "education"] as const) {
      const position = facts[root].findIndex((entry) =>
        id.startsWith(`profile.${root}.${entry.id}.`),
      );
      const record = facts[root][position];
      if (record) {
        const prefix = `profile.${root}.${record.id}.`;
        return `/${root}/${position}/${id.slice(prefix.length).split(".").map(escape).join("/")}`;
      }
    }
    return undefined;
  };
  const at = (path: string): unknown => {
    let value: unknown = facts;
    for (const part of path.slice(1).split("/")) {
      const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
      if (!value || typeof value !== "object" || !Object.hasOwn(value, key))
        return undefined;
      value = (value as Record<string, unknown>)[key];
    }
    return value;
  };
  return {
    ...facts,
    storedFactCatalog: storedFacts(
      { ...sources, reusableAnswers: [] },
      options,
    ).map((fact) => {
      // What the fact means and where it holds travel with it.
      const meaning = {
        label: fact.provenanceLabel,
        ...(fact.scope ? { scope: fact.scope } : {}),
      };
      const literal = { id: fact.sourceId, value: fact.value, ...meaning };
      const path = recordPath(fact.sourceId) ?? paths.get(fact.value);
      if (!path || at(path) !== fact.value) return literal;
      const reference = { id: fact.sourceId, at: path, ...meaning };
      return JSON.stringify(reference).length < JSON.stringify(literal).length
        ? reference
        : literal;
    }),
  };
}

export interface FrozenUnrelatedHistoryPrefix {
  completeBlocks: ReturnType<typeof modelHistory>["completeBlocks"];
  partialBlock: ReturnType<typeof modelHistory>["partialBlock"];
  otherTrackerHistory: ReturnType<typeof modelHistory>["otherTrackerHistory"];
  unrelatedHistorySummary: ReturnType<
    typeof modelHistory
  >["unrelatedHistorySummary"];
}

export function applicationModelFactsMessages(
  sources: ApplyAnswerSources,
  payDisclosed: boolean,
  applicationRecordId?: string,
  openNeedsYouQuestions?: ApplyAgentConfig["openNeedsYouQuestions"],
  startingUrl?: string,
  observedUrl?: string,
  frozenUnrelatedHistory?: FrozenUnrelatedHistoryPrefix,
) {
  const reusableAnswers: ApplyAnswerSources["reusableAnswers"][number][] = [];
  const applicationAnswers: typeof reusableAnswers = [];
  for (const answer of sources.reusableAnswers) {
    if (
      answer.id.startsWith("application_") ||
      answer.applicationScope?.applicationRecordId ||
      answer.applicationScope?.resultId
    )
      applicationAnswers.push(answer);
    else reusableAnswers.push(answer);
  }
  const ownerFacts = modelOwnerFacts(sources, { payDisclosed });
  const history = modelHistory({
    sources,
    applicationRecordId,
    startingUrl,
    observedUrl,
  });
  const unrelatedHistoryPrefix: FrozenUnrelatedHistoryPrefix =
    frozenUnrelatedHistory ?? {
      completeBlocks: history.completeBlocks,
      partialBlock: history.partialBlock,
      otherTrackerHistory: history.otherTrackerHistory,
      unrelatedHistorySummary: history.unrelatedHistorySummary,
    };
  const jobFacts = {
    ...applicationJobFacts(sources, { payDisclosed }),
    relatedPostings: sources.relatedPostings?.map(({ url, ...posting }) => ({
      ...posting,
      url: sanitizeRecordedUrl(url) ?? undefined,
    })),
    alreadySentToEmployer: history.alreadySentToEmployer,
    sentOutsideNestor: sources.earlierApplications?.length
      ? sources.earlierApplications
      : undefined,
    unresolvedPriorSends: history.unresolvedPriorSends,
    currentApplication: history.currentApplication,
    sameEmployerHistory: history.sameEmployerHistory,
    otherTrackerHistory: unrelatedHistoryPrefix.otherTrackerHistory,
    unrelatedHistorySummary: unrelatedHistoryPrefix.unrelatedHistorySummary,
    savedAnswers: applicationSavedAnswers(applicationAnswers),
  };
  const relevantFingerprint = serializeApplicationData({
    alreadySentToEmployer: history.alreadySentToEmployer,
    unresolvedPriorSends: history.unresolvedPriorSends,
    currentApplication: history.currentApplication,
    sameEmployerHistory: history.sameEmployerHistory,
    openNeedsYouQuestions: openNeedsYouQuestions ?? null,
  });
  const hasApplicationFacts = Boolean(
    sources.profile.applicationFacts &&
    (sources.profile.applicationFacts.noticePeriod ||
      sources.profile.applicationFacts.contractB2bPreference ||
      sources.profile.applicationFacts.aiScreeningConsent !== null ||
      sources.profile.applicationFacts.standingFacts.length > 0),
  );
  const hasStandingFacts =
    (sources.profile.applicationFacts?.standingFacts.length ?? 0) > 0;
  const hasCatalogPointers = ownerFacts.storedFactCatalog.some(
    (entry) => "at" in entry,
  );
  const hasProofBank = ownerFacts.proofBank.length > 0;
  const hasAttributionGuidance = Boolean(ownerFacts.attributionGuidance);
  const hasEmployerHistory =
    history.sameEmployerHistory.length > 0 ||
    history.alreadySentToEmployer.length > 0 ||
    history.unresolvedPriorSends.length > 0;
  const hasSavedAskedBy = reusableAnswers.some(
    (answer) => (answer.context?.askedBy?.length ?? 0) > 0,
  );
  const hasSavedTimestamp = reusableAnswers.some(
    (answer) =>
      answer.context?.savedAt !== undefined ||
      (answer.context?.askedBy?.length ?? 0) > 0,
  );
  const hasSavedSuggestions = reusableAnswers.some(
    (answer) => answer.needsConfirmation === true,
  );
  const hasOptionFallback = reusableAnswers.some(
    (answer) => !answer.needsConfirmation && answer.optionFallback,
  );
  const hasSavedFactKey = reusableAnswers.some(
    (answer) => answer.context?.factKey,
  );
  const ownerHeader = [
    "The person's facts (applicant record: saved Profile and original imported resume; saved answers are supplied separately).",
    hasApplicationFacts
      ? "Reuse applicationFacts (noticePeriod, contractB2bPreference, aiScreeningConsent, standingFacts) and workEligibility directly instead of asking again."
      : null,
    hasStandingFacts
      ? "A standingFacts line that begins \"Asked by <employer> for <role>:\" is the person's answer to that question, with its choices, for that employer. At the same employer it answers the same question again unless this role's terms differ. At another employer use it only when it is equally true there (a fact about the person, not about that employer)."
      : null,
    "Answer only the fact requested. For a city field give the city alone. A listed qualification supports that qualification; omission of another degree or credential leaves it unknown (if required, ask once). Use N/A or a negative answer only with evidence" +
      (hasStandingFacts
        ? ", including an explicit rule in standingFacts that covers this case."
        : "."),
    hasCatalogPointers
      ? "A storedFactCatalog entry with at references the unchanged scalar at that JSON Pointer in this same object; use that scalar as its value, keep id as storedFactId, and never type the pointer itself."
      : null,
    "label says what each fact is; scope, when present, says where it holds, so use the fact only within that scope.",
    hasProofBank
      ? 'Each proofBank entry carries a provenance block naming the employer, role, or project it belongs to (or attribution: "unattributed" when none is linked). Keep every metric and accomplishment bound to its own employer or project: never transfer a result from one employer to another, never attribute an unattributed proof point to an employer unless experiences or the original imported resume explicitly makes that connection.'
      : null,
    hasAttributionGuidance
      ? "Within a passage focused on one employer, name it once naturally rather than repeating it on every sentence; whenever an answer combines achievements from different employers or personal projects in the same answer, paragraph, or sentence, name each employer or project explicitly in its own clause instead of letting a prior employer opening carry across a semicolon or conjunction."
      : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" ");
  const savedAnswersHeader = [
    "The person's saved answers (data). Only confirmed answers are evidence. Confirmed answers with context.scope \"global\" apply across every site and employer (respecting context.country when set). Site answers belong only to that origin. A confirmed personal fact such as pronouns or spoken languages travels across sites. Reuse only what the original question and answer establish. For declarations, compare jurisdiction, time window, events covered and exceptions. For pay, distinguish current, desired and minimum amounts and preserve currency, period and tax basis (never paste a foreign-currency answer like EUR into a field asking for another local currency/unit such as INR/Lacs; the person's pay-currency setting in your instructions says whether to convert it at a current rate and continue or to ask once). The same currency and tax basis over another period is the same figure converted (yearly = 12 × monthly): convert it rather than ask, and show the conversion. Change tax basis only by the person's own rule. Reuse matching facts directly without asking again. An answer about a specific employer, role, offer, referral, prior employment, interview or site-specific agreement stays with its recorded employer and site. An interview or personal connection with one employer says nothing about a different employer on the same platform.",
    hasSavedAskedBy
      ? "context.askedBy, when present, lists past forms (employer, role, askedAt) for this question in the saved scope. The person may have corrected their answer since then. Use the current value."
      : null,
    hasSavedTimestamp
      ? "Compare savedAt within the applicable scope, including later edits. savedAt and askedAt are Unix time in milliseconds."
      : null,
    hasSavedSuggestions
      ? "A record with needsConfirmation=true is a suggestion."
      : null,
    hasSavedFactKey
      ? "context.factKey names the fact the question asked, with its conditions (such as currency, pay period, tax basis, country or time window), as recorded when the person answered. A question asking that fact under the same conditions, in any wording or format, is answered by the record. Other conditions make it a different fact."
      : null,
    hasOptionFallback
      ? "optionFallback is the person's rule for a choice list asking that fact, including a country or location picker that leaves out their own place: choose primary when the list offers it, otherwise choose fallback without asking. It is their chosen answer for that list, even on a residence-country field; answer separate questions about residence status or work authorization from their own facts. If a required list offers neither, whenNeitherOffered skip_application means do not send: finish with outcome declined and quote the rule."
      : null,
    "Use each record's storedFactId for its answer:",
  ]
    .filter((part): part is string => part !== null)
    .join(" ");
  const jobHeader = [
    history.unresolvedPriorSends.length
      ? "unresolvedPriorSends lists earlier applications with uncertain receipt. Compare requisitions, including redirects and recorded form URLs. Different roles may share a form. If the posting may be the same, check the employer's applied list, page or receipt before deciding to send; if received, finish without sending and cite the prior application and evidence. Never report an uncertain receipt as confirmed or use another application's sendCallId."
      : null,
    "Facts for this application.",
    sources.taskInstructions?.length
      ? "Follow the person's taskGuidance when supplied."
      : null,
    history.currentApplication
      ? "currentApplication is this run's own history."
      : null,
    hasEmployerHistory
      ? "alreadySentToEmployer lists confirmed submissions; sameEmployerHistory includes full application and tracker records for this employer, posting, site origin or related job. Prior review and send choices describe what was entered for roleLocation, never proof of residence or work authorization for this posting. Before filling or sending, compare these records and send outcomes with the employer's requisition IDs, form destinations and receipts (check samePostingUrl, sharedPostingNumber, sameTitle, and employer quotas/duplicate rules). For a confirmed prior application to the same opening, finish without sending with duplicateOfApplication."
      : null,
    sources.earlierApplications?.length
      ? "sentOutsideNestor lists applications to this employer that the person's mailbox shows they already sent from somewhere else (title null: the mail did not name the role). If one is this same opening, finish without sending with alreadyApplied, giving the role and date from that record as evidence; wording of a title can differ slightly between the mail and the posting. A different role at this employer, or an old application to a role that was clearly posted anew, is no reason to stop: carry on, and count it toward any limit this employer sets. If the form asks whether the person applied here before, this is the answer."
      : null,
    history.sameEmployerHistory.some(
      (record) => "openSteps" in record && record.openSteps?.length,
    )
      ? "An openSteps entry describes a prior form, not a submission or a quota. Check the current posting for the same issue, try the employer’s direct route if a board was blocked, work independently on distinct roles, leave parked steps and other drafts alone, and link identical missing facts to the existing question."
      : null,
    sources.relatedPostings?.length
      ? "relatedPostings lists other saved jobs under this employer and title, sharing an observed apply destination, or on the same board under the same posting number (sharedPostingNumber). Match id to history jobId. Titles, country labels, URLs, stages and scores alone prove neither identity nor receipt; a sharedPostingNumber means both addresses name the same board posting (a confirmed submission through either counts for both; uncertain stays uncertain). Treat distinct requisitions separately."
      : null,
    "In every user-facing explanation, summary, question, or eligibility conflict (finish.reason, forPerson, eligibilityConflictConfirmation), translate structured posting/JSON-LD metadata and profile fields into plain everyday sentences — never expose raw schema, API, or internal property names such as applicantLocationRequirements, jobLocationType, preferredRelocationRegions, workEligibility, or storedFactId. When pausing only for questions or an eligibility choice (no onPage step), Nestor saves filled progress and closes the browser tab on settle, then reopens and continues once answered; never claim the tab or form was left open unless an onPage step requires the person on the live tab.",
    applicationAnswers.length
      ? "Any savedAnswers here are scoped to an application; read them alongside the saved-answer library and cite storedFactId."
      : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" ");
  return {
    relevantFingerprint,
    unrelatedHistoryPrefix,
    owner: `${ownerHeader}\n${serializeApplicationData(ownerFacts)}`,
    completeHistory: unrelatedHistoryPrefix.completeBlocks,
    partialHistory: unrelatedHistoryPrefix.partialBlock,
    savedAnswers: reusableAnswers.length
      ? `${savedAnswersHeader}\n${serializeApplicationData(applicationSavedAnswers(reusableAnswers))}`
      : undefined,
    openQuestions: openNeedsYouQuestions?.length
      ? "Open Needs you questions (openNeedsYouQuestions, past agent requests, never applicant answers or proof a field is required — reuse existingQuestionId when format-compatible, or set sameAsTaskId and matching factKey when asking the same fact in another format; match country for work authorization or sponsorship):\n" +
        JSON.stringify(openNeedsYouQuestions)
      : undefined,
    job: `${jobHeader}\n${serializeApplicationData(jobFacts)}`,
  };
}
