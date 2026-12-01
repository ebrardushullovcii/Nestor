import {
  applicationJobFacts,
  applicationOwnerFacts,
  applicationSavedAnswers,
  serializeApplicationData,
  storedFacts,
} from "./application-facts";
import type { ApplyAgentConfig, ApplyAnswerSources } from "./types";

export function applicationResumeFactsMessage(
  input: Pick<
    ApplyAgentConfig,
    | "replay"
    | "earlierActivity"
    | "earlierAttachments"
    | "initialPickerAttempts"
    | "earlierAttemptProgress"
    | "uncertainSendObservations"
    | "pendingQuestions"
  >,
  opening: string,
  priorSiteSends?: {
    origin: string;
    outcomes: Awaited<
      ReturnType<NonNullable<ApplyAgentConfig["readPriorSiteSendOutcomes"]>>
    >;
  },
): string {
  const history = serializeApplicationData({
    replay: input.replay,
    earlierActivity: modelApplicationActivity(input.earlierActivity),
    earlierAttachments: input.earlierAttachments,
    pickerAttempts: input.initialPickerAttempts,
    earlierAttemptProgress: input.earlierAttemptProgress,
    pendingQuestions: input.pendingQuestions?.length
      ? input.pendingQuestions
      : undefined,
  });
  return [
    "Earlier application state and actions (history only; choose any restoration yourself). Compare the earlier send and upload results with the current form to see what changed or whether the same refusal repeated. An earlierActivity detail with sameAs uses the exact text at that JSON Pointer in this object:",
    history,
    ...(input.uncertainSendObservations?.length
      ? [
          "Recorded uncertain sends, with observations before each send and after its observed presses (data). Compare the URL, headings and form state with what you see now. A heading already present before the press does not establish an outcome. afterPress lists form-origin requests actually observed, including failures, and whether the send control remained present. Review earlierAttemptProgress.investigations for posting receipt checks. Before a new send, account for each open sendCallId using the employer site or mailbox.",
          serializeApplicationData(input.uncertainSendObservations),
        ]
      : []),
    ...(priorSiteSends
      ? [
          "Previously recorded unsuccessful send outcomes on this origin (data). Use the evidence to recognize recurring submission verification refusals. If this run’s press was refused and earlier verification refusals on this origin are already recorded, the refusal has already repeated.",
          serializeApplicationData(priorSiteSends),
        ]
      : []),
    ...(input.pendingQuestions?.length
      ? [
          "Revisit pendingQuestions using the current form and the latest profile and saved answers. In finish, return settledQuestionIds for earlier cards the person no longer needs to answer, including cards replaced by a new handoff. Keep still-needed or unvisited questions open. Use forPerson for the unresolved questions you see on the current form.",
        ]
      : []),
    ...(input.earlierAttemptProgress?.length || input.replay?.formUrl
      ? [
          "Earlier attempts may have left an unsent draft on the site, even if the browser now opens the posting. The earlier page, step, filled field values, uploaded files, and receipt investigations are historical observations. Use the current page and any draft the site offers to decide where to resume. Check what already exists before adding rows or uploading files again. An own_browser handoff opens the observed public form URL in the person's browser when available, or the posting's apply link otherwise. The filled page remains in Nestor. The person gets the recorded answers and file path to use on the fresh form.",
        ]
      : []),
    "",
    opening,
  ].join("\n");
}

/** Keep each checkpoint and its relationship to the original, exact detail. */
export function modelApplicationActivity<T extends { detail: string }>(
  activity: readonly T[] | undefined,
) {
  const firstByDetail = new Map<string, number>();
  return activity?.map((entry, index) => {
    const first = firstByDetail.get(entry.detail);
    if (first === undefined) {
      firstByDetail.set(entry.detail, index);
      return entry;
    }
    const reference = { sameAs: `/earlierActivity/${first}/detail` };
    return JSON.stringify(reference).length <
      JSON.stringify(entry.detail).length
      ? { ...entry, detail: reference }
      : entry;
  });
}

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
      const literal = { id: fact.sourceId, value: fact.value };
      const path = recordPath(fact.sourceId) ?? paths.get(fact.value);
      if (!path || at(path) !== fact.value) return literal;
      const reference = { id: fact.sourceId, at: path };
      return JSON.stringify(reference).length + 64 <
        JSON.stringify(literal).length
        ? reference
        : literal;
    }),
  };
}

// A growing partial block would change its cache key on every addition.
const HISTORY_ROWS_PER_BLOCK = 8;

function modelHistory(
  history: ApplyAnswerSources["history"],
  applicationRecordId: string | undefined,
) {
  const tracker = new Map(
    history?.tracker.map((entry) => [entry.jobId, entry]),
  );
  const applications = [...(history?.applications ?? [])].sort(
    (a, b) => a.id - b.id,
  );
  const records = [];
  let currentApplication;
  for (const application of applications) {
    const record = { ...application, tracker: tracker.get(application.jobId) };
    tracker.delete(application.jobId);
    if (`application_${application.id}` === applicationRecordId)
      currentApplication = record;
    else records.push(record);
  }
  const blocks: string[] = [];
  for (let i = 0; i < records.length; i += HISTORY_ROWS_PER_BLOCK)
    blocks.push(
      "Recorded application history, oldest first (data):\n" +
        serializeApplicationData(records.slice(i, i + HISTORY_ROWS_PER_BLOCK)),
    );
  const completeBlockCount = Math.floor(
    records.length / HISTORY_ROWS_PER_BLOCK,
  );
  return {
    completeBlocks: blocks.slice(0, completeBlockCount),
    partialBlock: blocks[completeBlockCount],
    currentApplication,
    otherTrackerHistory: [...tracker.values()],
  };
}

export function applicationModelFactsMessages(
  sources: ApplyAnswerSources,
  payDisclosed: boolean,
  applicationRecordId?: string,
  openNeedsYouQuestions?: ApplyAgentConfig["openNeedsYouQuestions"],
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
  const history = modelHistory(sources.history, applicationRecordId);
  const jobFacts = {
    ...applicationJobFacts(sources, { payDisclosed }),
    currentApplication: history.currentApplication,
    otherTrackerHistory: history.otherTrackerHistory,
    savedAnswers: applicationSavedAnswers(applicationAnswers),
  };
  return {
    owner:
      "The person's facts (applicant record: saved Profile and original imported resume; saved answers are supplied separately). A storedFactCatalog entry with at references the unchanged scalar at that JSON Pointer in this same object; use that scalar as its value and keep id as storedFactId. Never type the pointer itself. proofBank entries name no employer. Attribute a result to an employer using experiences[].achievements, the original imported resume or a saved answer that makes that connection:\n" +
      serializeApplicationData(ownerFacts),
    completeHistory: history.completeBlocks,
    partialHistory: history.partialBlock,
    savedAnswers: reusableAnswers.length
      ? "The person's saved answers (data). Use each record's storedFactId for its answer:\n" +
        serializeApplicationData(applicationSavedAnswers(reusableAnswers))
      : undefined,
    job:
      "Facts for this application. Follow the person's taskGuidance when supplied. currentApplication is this run's own history. Any savedAnswers here are scoped to an application; read them alongside the person's saved-answer library. Each record gives its storedFactId:\n" +
      serializeApplicationData(jobFacts) +
      (openNeedsYouQuestions?.length
        ? "\nOpen Needs you questions (openNeedsYouQuestions, data):\n" +
          JSON.stringify(openNeedsYouQuestions)
        : ""),
  };
}
