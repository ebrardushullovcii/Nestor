import { EMPLOYER_SUFFIXES, resumeDocumentReference } from "@nestor/contracts";
import {
  sanitizeRecordedUrl,
  stripUrlCredentials,
} from "@nestor/core/run-trace";
import {
  applicationJobFacts,
  applicationOwnerFacts,
  applicationSavedAnswers,
  serializeApplicationData,
  storedFacts,
} from "./application-facts";
import {
  compactAfterPressObservations,
  compactResponseText,
  MAX_REPLAY_RESPONSE_TEXT_CHARS,
} from "./response-text";
import {
  buildCanonicalProfileIdentity,
  isCanonicalProfileIdentityValue,
} from "./send-outcome-state";
import type { ApplyAgentConfig, ApplyAnswerSources } from "./types";

const MAX_PRIOR_SITE_SEND_EVIDENCE_CHARS = 300;

function compactPriorSiteSendEvidence(value: string): string {
  const safe =
    compactResponseText(value, undefined, {
      maxChars: MAX_REPLAY_RESPONSE_TEXT_CHARS,
    }) ?? value;
  const collapsed = safe.replace(/\s+/gu, " ").trim();
  if (collapsed.length <= MAX_PRIOR_SITE_SEND_EVIDENCE_CHARS) return collapsed;
  const cutoff = MAX_PRIOR_SITE_SEND_EVIDENCE_CHARS - 1;
  const trimmed = collapsed
    .slice(0, cutoff)
    .replace(/\s+\S*$/u, "")
    .trimEnd();
  return `${trimmed || collapsed.slice(0, cutoff).trimEnd()}…`;
}

function compactSendObservation<
  T extends {
    afterPress?: Parameters<typeof compactAfterPressObservations>[0];
  },
>(send: T): T {
  if (!send.afterPress) return send;
  return {
    ...send,
    afterPress: compactAfterPressObservations(send.afterPress),
  };
}

export function priorSiteSendMessages(priorSiteSends?: {
  origin: string;
  outcomes: Awaited<
    ReturnType<NonNullable<ApplyAgentConfig["readPriorSiteSendOutcomes"]>>
  >;
}) {
  const compactPriorSiteSends =
    priorSiteSends && priorSiteSends.outcomes.length > 0
      ? {
          origin: priorSiteSends.origin,
          outcomes: priorSiteSends.outcomes.map((entry) => ({
            ...entry,
            ...(entry.postingUrl
              ? {
                  postingUrl:
                    sanitizeRecordedUrl(entry.postingUrl) ?? undefined,
                }
              : {}),
            evidence: [
              ...new Set(
                entry.evidence
                  .map(compactPriorSiteSendEvidence)
                  .filter(Boolean),
              ),
            ],
          })),
        }
      : undefined;
  return compactPriorSiteSends
    ? [
        "Previously recorded send outcomes on this origin and employer, including confirmed submissions and earlier refusals (data). Check confirmed submissions against any employer-wide application quota or duplicate-role rule before filling or sending, and use unsuccessful outcomes to recognize recurring submission verification refusals. If this run’s press was refused and earlier verification refusals on this origin are already recorded, the refusal has already repeated.",
        serializeApplicationData(compactPriorSiteSends),
      ]
    : [];
}

export function applicationResumeFactsMessage(
  input: Pick<
    ApplyAgentConfig,
    | "replay"
    | "earlierActivity"
    | "earlierAttachments"
    | "priorUploadReceipts"
    | "initialPickerAttempts"
    | "earlierAttemptProgress"
    | "uncertainSendObservations"
    | "pendingQuestions"
    | "earlierQuestionAnswers"
  > & {
    application?: Pick<ApplyAgentConfig["application"], "applicationRecordId">;
    sources?: Pick<ApplyAnswerSources, "documents"> &
      Partial<Pick<ApplyAnswerSources, "posting" | "history">>;
  },
  opening: string,
  priorSiteSends?: {
    origin: string;
    outcomes: Awaited<
      ReturnType<NonNullable<ApplyAgentConfig["readPriorSiteSendOutcomes"]>>
    >;
  },
): string {
  const compactedAttemptProgress = input.earlierAttemptProgress?.map((entry) =>
    entry.sends
      ? { ...entry, sends: entry.sends.map(compactSendObservation) }
      : entry,
  );
  const compactedUncertainSends = input.uncertainSendObservations?.map(
    compactSendObservation,
  );
  // A site can retain a file after an edit, even under the same filename.
  // Compare the recorded byte identities of both formats. This is history,
  // not an assertion that the attachment remains on the open form.
  const selected = input.sources?.documents.filter(
    (doc) => doc.kind === "resume" && resumeDocumentReference(doc.id),
  );
  const previousResumes = new Map<string, object>();
  for (const file of [
    ...(input.earlierAttachments ?? []),
    ...(input.priorUploadReceipts ?? []),
  ]) {
    const ref = resumeDocumentReference(file.documentId);
    if (!ref || !selected?.length) continue;
    const current = selected.find(
      (doc) => resumeDocumentReference(doc.id)?.format === ref.format,
    );
    const version =
      file.savedSha256 && current?.sha256
        ? file.savedSha256.toLowerCase() === current.sha256.toLowerCase()
          ? "current"
          : "different"
        : current && current.id !== file.documentId
          ? "different"
          : "unverified";
    previousResumes.set(
      JSON.stringify([
        file.origin,
        file.fieldKey,
        file.documentId,
        file.savedSha256,
      ]),
      {
        fileName: file.fileName,
        documentId: file.documentId,
        field: file.field,
        origin: file.origin,
        version,
        selectedDocumentId: current?.id,
      },
    );
  }
  const history = serializeApplicationData({
    replay: input.replay,
    earlierActivity: modelApplicationActivity(input.earlierActivity),
    earlierAttachments: input.earlierAttachments,
    previousResumeUploads: previousResumes.size
      ? [...previousResumes.values()]
      : undefined,
    pickerAttempts: input.initialPickerAttempts,
    earlierAttemptProgress: compactedAttemptProgress,
    earlierQuestionAnswers: input.earlierQuestionAnswers?.map((entry) => {
      const role = entry.priorRole;
      if (!role) return entry;
      // Older saved answers only identify the employer and title. Do not
      // choose a country when different postings share both.
      const matchingRoleLocations = [
        ...new Set(
          input.sources?.history?.applications
            .filter(
              (app) =>
                `application_${app.id}` !==
                  input.application?.applicationRecordId &&
                app.company === role.company &&
                app.title === role.title,
            )
            .map((app) => app.location)
            .filter(Boolean),
        ),
      ];
      return matchingRoleLocations.length
        ? { ...entry, matchingRoleLocations }
        : entry;
    }),
    pendingQuestions: input.pendingQuestions?.length
      ? input.pendingQuestions
      : undefined,
  });
  return [
    ...(history !== "{}"
      ? [
          "Earlier application state and actions (history only; choose any restoration yourself). Compare earlier send and upload results with the current form to see what changed or whether a refusal repeated. An earlierActivity detail with sameAs uses the exact text at that JSON Pointer in this object:",
          history,
        ]
      : []),
    ...(previousResumes.size
      ? [
          "previousResumeUploads compares earlier uploads with the person's selected resume. A different version is obsolete, even if the filename is unchanged. Inspect the live form. Replace an obsolete resume with the selected version in the format the site accepts before sending. Check the result on the form. A matching filename alone cannot verify an unknown upload. Preserve the other answers and files. If you cannot replace an obsolete resume, report what happened and leave the form unsent.",
        ]
      : []),
    ...(compactedUncertainSends?.length
      ? [
          "Recorded uncertain sends, with observations before each send and after its observed presses (data). Compare the URL, headings and form state with what you see now. A heading already present before the press does not establish an outcome. afterPress lists form-origin requests actually observed, including failures, and whether the send control remained present. Its entries with a pageUrl also keep the page read after the press and on later reads while the send was open (tool observe): its title, headings, pageText and validationErrors, with otherTab when that page was in a different tab from the press. Judge them as the site's own words from that time. Review earlierAttemptProgress.investigations for posting receipt checks. Before a new send, account for each open sendCallId using the employer site or mailbox.",
          serializeApplicationData(compactedUncertainSends),
        ]
      : []),
    ...priorSiteSendMessages(priorSiteSends),
    ...(input.earlierQuestionAnswers?.length
      ? [
          "earlierQuestionAnswers are the person's dated answers. Entries with priorRole came from a different job at the named employer. matchingRoleLocations lists possible posting locations for that employer and title, not the scope of the answer. Never transfer residence or authorization across locations. Reuse facts that still apply to that employer (like prior employment there) without asking again, passing the entry's storedFactId. A role-specific preference, essay, referral or permission belongs to the original role. Never extend an employer answer to another company. Entries with scope \"one_role_only\" were saved by the person for priorRole alone (savedAt). They are dated context of that choice, never consent here: never assume it for this role's offer, contract, commitment or employer terms. Reuse one directly only when it states a confirmed general fact about the person. Otherwise ask, and quote that earlier choice with its role and date in forPerson so the person need not decide blind. Entries without priorRole came from this application. Compare the question, choices, location, date and newer edits. correctedAt marks the person's correction: answer is the corrected one. withdrawnAt means the person withdrew that answer, including for the current application. Earlier fields or previous actions may still contain it. Use independent evidence for the current field or ask if a required fact is now missing. Missing sites and countries are unknown.",
        ]
      : []),
    ...(input.pendingQuestions?.length
      ? [
          "Earlier questions are model requests, never answers or employer requirements. In pendingQuestions, prompt, previousField.prompt and askReason reflect the earlier agent’s interpretation. description and previousField record the earlier field, with this application’s scope. Shared cards may have other wording, choices or origins. Null answerOptions means choices were not recorded. An open card's answerScope is a proposal. Revisit each ID against the current field and its validation, Profile, originalResume, attachedResume, confirmed saved answers, enabled declarations, and current applying permissions (Represent me, complete CV history, salary disclosure). Trust the current form over a card calling something required. If an optional field lacks an answer, leave it blank and include its ID in settledQuestionIds, even when you need help on other required fields. Also settle handled, drafted, replaced or unnecessary questions, including consent or representation drafting now enabled even before revisiting its field. Apply that setting when reached. For an unresolved required fact, use forPerson on the current field. Preserve unresolved questions on other steps.",
        ]
      : []),
    ...(input.replay?.preparedSnapshot
      ? [
          input.replay.preparedSnapshot.liveness === "live_unchanged"
            ? `Prepared application snapshot (durable record from Fill in for me): the retained tab is live — inspect the open page first. If the reviewed form is still intact and ready, send it once with submit_application. If the retained page instead shows an expired session, login gate, reset form, or closed posting — or if submit_application returns a confirmed not_submitted failure due to a stale session or form token — do not trap the person on "session expired": call finish with applicationClosed: true and the site’s evidence in reason if the posting expired, or open a fresh copy of preparedSnapshot.jobUrl, replay fieldAnswersMap and attach the verified prepared resume (${input.replay.preparedSnapshot.resumeArtifact.fileName}, already on disk and SHA-verified — do not re-tailor or re-ask), mapping shifted labels/layouts cleanly, pause with needsPerson only if the employer added or changed required questions beyond preparedQuestions and profile facts, and submit once with a fresh callId (never replay after outcome_uncertain or submitted).`
            : `Prepared application snapshot (durable record from Fill in for me; live tab probe: ${input.replay.preparedSnapshot.liveness} — ${input.replay.preparedSnapshot.livenessReason}): a fresh page is open from preparedSnapshot.jobUrl. If the posting has expired or closed, call finish with applicationClosed: true and the site’s evidence in reason. Otherwise replay the reviewed answers from fieldAnswersMap and attach the verified prepared resume (${input.replay.preparedSnapshot.resumeArtifact.fileName}, already on disk and SHA-verified — do not re-tailor or re-ask), mapping slightly shifted field labels or positions cleanly. Pause with needsPerson only if the employer added or materially changed required questions not covered by preparedSnapshot or profile facts; once verified, send once with submit_application.`,
        ]
      : []),
    ...(input.earlierAttemptProgress?.length || input.replay?.formUrl
      ? [
          "Earlier attempts may have left an unsent draft on the site, even if the browser now opens the posting. The earlier page, step, filled field values, uploaded files, and receipt investigations are historical observations. Use the current page and any draft the site offers to decide where to resume. Check what already exists before adding rows or uploading files again. An own_browser handoff closes the blocked Nestor tab on settle and opens the observed public form URL in the person's own browser when available, or the posting's apply link otherwise; never say the posting, form, or tab was left open for own_browser. The Answer sheet already preserves the filled values and selected resume path for the person's own browser; do not refill wiped fields or re-upload wiped files on a rejected Nestor tab before handing off with onPage: own_browser.",
        ]
      : []),
    ...(input.sources?.posting?.company
      ? [
          `Employer for this form (data): ${JSON.stringify(input.sources.posting.company)}. For "Have you ever worked here?", check profile.applicationFacts.standingFacts and the original resume. A role there, or at a subsidiary or former name the question lists, confirms Yes. Use the person's answer about this employer or their standing instruction for unlisted employment. For example, if they say to answer No for employment history absent from their CV, answer No for an unlisted employer without asking. The rule itself is evidence. Keep its scope separate from past applications and interviews. Without such an answer, work history can be partial. Never infer No from a missing record alone. If still unknown, leave blank and ask via forPerson if required.`,
        ]
      : []),
    ...(input.earlierQuestionAnswers?.some(
      (entry) =>
        entry.priorRole &&
        entry.storedFactId &&
        entry.withdrawnAt === undefined,
    )
      ? [
          "When using an earlier employer answer, copy its exact storedFactId from earlierQuestionAnswers onto the field you write, including a Yes/No choice. This links the new role to the person's answer in Saved answers. In fill_fields put storedFactId inside the individual type, select or set_checkbox entry, alongside ref and the value or option. If you missed the link, use record_answer_source with ref and storedFactId without selecting or typing the answer again. Cite only the answer you actually use.",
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

// A growing partial block would change its cache key on every addition.
const HISTORY_ROWS_PER_BLOCK = 8;
const MAX_COMPLETE_UNRELATED_BLOCKS = 2;
const MAX_UNRELATED_TRACKER_ENTRIES = 16;

function employerTokens(name: string | null | undefined): string[] {
  if (!name) return [];
  const tokens = name
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, " ")
    .trim()
    .split(/\s+/u)
    .filter(Boolean);
  while (tokens.length > 1 && EMPLOYER_SUFFIXES.has(tokens.at(-1)!)) {
    tokens.pop();
  }
  return tokens;
}

/** Normalized employer match across common legal/regional suffixes. */
export function isSameEmployer(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const a = employerTokens(left);
  const b = employerTokens(right);
  if (!a.length || !b.length) return false;
  if (a.join(" ") === b.join(" ")) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return (
    shorter.join("").length >= 3 &&
    shorter.every((token, index) => longer[index] === token)
  );
}

const CANONICAL_POSTING_TAIL_SEGMENTS = new Set([
  "application",
  "apply",
  "confirmation",
]);
const UUID_SEGMENT =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/iu;
const TRACKING_PARAMETERS = new Set([
  "gh_src",
  "lever-source",
  "ref",
  "referrer",
  "source",
  "sourceid",
  "trackingid",
  "trk",
]);

function hasPostingIdentifierSegment(segment: string): boolean {
  if (UUID_SEGMENT.test(segment)) return true;
  if (/^\d+$/u.test(segment)) return true;
  if (/^[a-z0-9][a-z0-9_-]*$/iu.test(segment) && /\d/u.test(segment)) {
    if (/^v\d{1,2}$/iu.test(segment)) return false;
    return true;
  }
  return false;
}

function normalizedUrlKey(url: string | null | undefined): string | null {
  const parsed = URL.parse(url ?? "");
  if (!parsed) return null;
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  stripUrlCredentials(parsed);
  for (const name of [...parsed.searchParams.keys()]) {
    const lower = name.toLowerCase();
    if (lower.startsWith("utm_") || TRACKING_PARAMETERS.has(lower)) {
      parsed.searchParams.delete(name);
    }
  }
  parsed.searchParams.sort();
  const segments = parsed.pathname
    .replace(/\/+$/u, "")
    .split("/")
    .filter(Boolean);
  if (
    segments.length >= 3 &&
    CANONICAL_POSTING_TAIL_SEGMENTS.has(segments.at(-1)!.toLowerCase()) &&
    hasPostingIdentifierSegment(segments.at(-2)!)
  ) {
    segments.pop();
  }
  const normalizedSegments = segments.map((segment, index) =>
    index < segments.length - 1 || UUID_SEGMENT.test(segment)
      ? segment.toLowerCase()
      : segment,
  );
  const pathname = normalizedSegments.length
    ? `/${normalizedSegments.join("/")}`
    : "/";
  const routeHash =
    parsed.hash.startsWith("#/") || parsed.hash.startsWith("#!")
      ? parsed.hash
      : "";
  return `${parsed.origin.toLowerCase()}${pathname}${parsed.search}${routeHash}`;
}

function hasMultipleEmployers(companies: readonly string[]): boolean {
  for (let i = 0; i < companies.length; i++) {
    for (let j = i + 1; j < companies.length; j++) {
      if (!isSameEmployer(companies[i], companies[j])) return true;
    }
  }
  return false;
}

function employersKnownAndIncompatible(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  return (
    employerTokens(left).length > 0 &&
    employerTokens(right).length > 0 &&
    !isSameEmployer(left, right)
  );
}

type SanitizedHistoryApplication = Omit<
  NonNullable<ApplyAnswerSources["history"]>["applications"][number],
  "url"
> & { url?: string };

function sanitizeApplicationRecordUrls<
  T extends NonNullable<ApplyAnswerSources["history"]>["applications"][number],
>(record: T): Omit<T, "url"> & { url?: string } {
  const { url: rawUrl, ...rest } = record;
  const url = sanitizeRecordedUrl(rawUrl) ?? undefined;
  const applyUrl = record.applyUrl
    ? sanitizeRecordedUrl(record.applyUrl)
    : null;
  const recordedUrls = record.recordedUrls
    ?.map((entry) => sanitizeRecordedUrl(entry))
    .filter((entry): entry is string => Boolean(entry));
  return {
    ...rest,
    ...(url !== undefined ? { url } : {}),
    applyUrl,
    ...(record.reviewPageUrl
      ? {
          reviewPageUrl: sanitizeRecordedUrl(record.reviewPageUrl) ?? undefined,
        }
      : {}),
    ...(record.sightings
      ? {
          sightings: record.sightings.flatMap((sighting) => {
            const url = sanitizeRecordedUrl(sighting.url);
            const applyUrl = sanitizeRecordedUrl(sighting.applyUrl);
            return url || applyUrl
              ? [{ ...(url ? { url } : {}), ...(applyUrl ? { applyUrl } : {}) }]
              : [];
          }),
        }
      : {}),
    ...(record.sendForms
      ? {
          sendForms: record.sendForms.map(({ pageUrl, ...form }) => {
            const safe = sanitizeRecordedUrl(pageUrl);
            return safe ? { ...form, pageUrl: safe } : form;
          }),
        }
      : {}),
    ...(record.recordedUrls !== undefined
      ? recordedUrls?.length
        ? { recordedUrls }
        : { recordedUrls: undefined }
      : {}),
  };
}

function urlOrigin(url: string | null | undefined): string | null {
  return URL.parse(url ?? "")?.origin ?? null;
}

function firstPathSegment(url: string | null | undefined): string | null {
  const parsed = URL.parse(url ?? "");
  if (!parsed) return null;
  const segment = parsed.pathname.split("/").find(Boolean);
  return segment ? segment.toLowerCase() : null;
}

// Keep the provenance of each address. Two board listings can lead to
// the same intake, and a receipt can name a different destination again.
function recordAddresses(application: SanitizedHistoryApplication) {
  const addresses = new Map<string, Set<string>>();
  const add = (kind: string, url?: string | null) => {
    if (!url) return;
    const kinds = addresses.get(url) ?? new Set<string>();
    kinds.add(kind);
    addresses.set(url, kinds);
  };
  add("form", application.applyUrl);
  add("listing", application.url);
  for (const sighting of application.sightings ?? []) {
    add("listing", sighting.url);
    add("form", sighting.applyUrl);
  }
  add("review", application.reviewPageUrl);
  for (const form of application.sendForms ?? []) add("prePress", form.pageUrl);
  for (const url of application.recordedUrls ?? []) add("recorded", url);
  for (const outcome of [
    application.submissionOutcome,
    ...(application.otherSendOutcomes ?? []),
  ]) {
    for (const { destination } of outcome?.evidence ?? [])
      add(
        "receipt",
        sanitizeRecordedUrl(destination.origin + destination.safePath),
      );
  }
  return addresses;
}

function compactUnrelatedApplication(
  record: SanitizedHistoryApplication & {
    tracker?:
      | NonNullable<ApplyAnswerSources["history"]>["tracker"][number]
      | undefined;
  },
) {
  return {
    source: record.source,
    id: record.id,
    jobId: record.jobId,
    company: record.company,
    title: record.title,
    location: record.location,
    state: record.state,
    submittedAt: record.submittedAt,
    updatedAt: record.updatedAt,
    ...(record.url !== undefined ? { url: record.url } : {}),
    applyUrl: record.applyUrl,
    ...(record.submissionOutcome
      ? {
          submissionOutcome: {
            outcome: record.submissionOutcome.outcome,
            attemptedAt: record.submissionOutcome.attemptedAt,
            verifiedAt: record.submissionOutcome.verifiedAt,
          },
        }
      : {}),
    ...(record.tracker
      ? {
          tracker: {
            status: record.tracker.status,
            statusAt: record.tracker.statusAt,
            appliedAt: record.tracker.appliedAt,
            ...(record.tracker.events.length
              ? { events: record.tracker.events }
              : {}),
          },
        }
      : {}),
  };
}

function normalizeJobTitle(title: string | null | undefined): string {
  return (title ?? "")
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, " ")
    .trim();
}

function modelHistory(
  history: ApplyAnswerSources["history"],
  posting: ApplyAnswerSources["posting"],
  relatedPostings: ApplyAnswerSources["relatedPostings"],
  applicationRecordId: string | undefined,
  startingUrl: string | undefined,
  observedUrl: string | undefined,
  profile: ApplyAnswerSources["profile"],
) {
  // Keep the full history for these saved jobs even when the employer
  // was recorded under different wording in an earlier application.
  const relatedIds = new Set(relatedPostings?.map(({ id }) => id));
  const sharedPostingNumbers = new Map(
    (relatedPostings ?? []).flatMap(({ id, sharedPostingNumber }) =>
      sharedPostingNumber ? [[id, sharedPostingNumber] as const] : [],
    ),
  );
  const tracker = new Map(
    history?.tracker.map((entry) => [entry.jobId, entry]),
  );
  const applications = [...(history?.applications ?? [])].sort(
    (a, b) => a.id - b.id,
  );
  let currentApplication:
    | (SanitizedHistoryApplication & {
        tracker?:
          | NonNullable<ApplyAnswerSources["history"]>["tracker"][number]
          | undefined;
      })
    | undefined;
  const nonCurrent: (SanitizedHistoryApplication & {
    tracker?:
      | NonNullable<ApplyAnswerSources["history"]>["tracker"][number]
      | undefined;
  })[] = [];
  for (const application of applications) {
    const sanitized = sanitizeApplicationRecordUrls(application);
    const record = { ...sanitized, tracker: tracker.get(application.jobId) };
    tracker.delete(application.jobId);
    if (`application_${application.id}` === applicationRecordId)
      currentApplication = record;
    else nonCurrent.push(record);
  }

  // An address can match across employer labels. A shared host or tenant
  // alone doesn't establish that connection.
  const targetCompany = currentApplication?.company ?? posting.company;
  const targetAddresses = currentApplication
    ? recordAddresses(currentApplication)
    : new Map<string, Set<string>>();
  for (const url of [
    sanitizeRecordedUrl(startingUrl),
    sanitizeRecordedUrl(observedUrl),
  ]) {
    if (url && !targetAddresses.has(url))
      targetAddresses.set(url, new Set(["openPage"]));
  }
  const targetUrls = [...targetAddresses.keys()];
  const targetKeys = new Map<string, Set<string>>();
  for (const [url, kinds] of targetAddresses) {
    const key = normalizedUrlKey(url);
    if (key)
      targetKeys.set(key, new Set([...(targetKeys.get(key) ?? []), ...kinds]));
  }
  const addresses = new Map(
    nonCurrent.map((app) => [app.id, recordAddresses(app)]),
  );
  const recordUrls = (app: SanitizedHistoryApplication) => [
    ...addresses.get(app.id)!.keys(),
  ];
  const companiesByOrigin = new Map<string, Set<string>>();
  const companiesByTenant = new Map<string, Set<string>>();
  const registerOriginCompany = (
    company: string | null | undefined,
    urls: readonly string[],
  ) => {
    const trimmed = company?.trim();
    if (!trimmed || !employerTokens(trimmed).length) return;
    for (const url of urls) {
      const origin = urlOrigin(url);
      if (!origin) continue;
      let originCompanies = companiesByOrigin.get(origin);
      if (!originCompanies) {
        originCompanies = new Set();
        companiesByOrigin.set(origin, originCompanies);
      }
      originCompanies.add(trimmed);
      const segment = firstPathSegment(url);
      if (segment) {
        const tenantKey = `${origin}/${segment}`;
        let tenantCompanies = companiesByTenant.get(tenantKey);
        if (!tenantCompanies) {
          tenantCompanies = new Set();
          companiesByTenant.set(tenantKey, tenantCompanies);
        }
        tenantCompanies.add(trimmed);
      }
    }
  };
  registerOriginCompany(targetCompany, targetUrls);
  for (const app of nonCurrent)
    registerOriginCompany(app.company, recordUrls(app));

  const targetSingleEmployerOrigins = new Set<string>();
  const targetTenantKeys = new Set<string>();
  for (const url of targetUrls) {
    const origin = urlOrigin(url);
    if (!origin) continue;
    if (!hasMultipleEmployers([...(companiesByOrigin.get(origin) ?? [])])) {
      targetSingleEmployerOrigins.add(origin);
    } else {
      const segment = firstPathSegment(url);
      if (segment) {
        const tenantKey = `${origin}/${segment}`;
        if (
          !hasMultipleEmployers([...(companiesByTenant.get(tenantKey) ?? [])])
        ) {
          targetTenantKeys.add(tenantKey);
        }
      }
    }
  }

  const matches = new Map(
    nonCurrent.map((app) => [
      app.id,
      [...addresses.get(app.id)!].flatMap(([url, previous]) => {
        const key = normalizedUrlKey(url);
        const current = key && targetKeys.get(key);
        return current
          ? [{ url, current: [...current], previous: [...previous] }]
          : [];
      }),
    ]),
  );
  const sharesAddress = (record: SanitizedHistoryApplication) =>
    Boolean(matches.get(record.id)?.length);
  const isRelevantApplication = (
    record: (typeof nonCurrent)[number],
  ): boolean => {
    if (relatedIds.has(record.jobId)) return true;
    if (
      currentApplication?.jobId !== undefined &&
      record.jobId === currentApplication.jobId
    ) {
      return true;
    }
    if (isSameEmployer(record.company, targetCompany)) return true;
    if (sharesAddress(record)) return true;
    if (employersKnownAndIncompatible(record.company, targetCompany)) {
      return false;
    }
    for (const url of recordUrls(record)) {
      const origin = urlOrigin(url);
      if (origin && targetSingleEmployerOrigins.has(origin)) return true;
      const segment = firstPathSegment(url);
      if (origin && segment && targetTenantKeys.has(`${origin}/${segment}`))
        return true;
    }
    return false;
  };

  const sameEmployerApplications: (typeof nonCurrent)[number][] = [];
  const compactRecentRecords: ReturnType<typeof compactUnrelatedApplication>[] =
    [];
  for (const record of nonCurrent) {
    if (isRelevantApplication(record)) sameEmployerApplications.push(record);
    compactRecentRecords.push(compactUnrelatedApplication(record));
  }

  // Keep complete/partial history blocks employer-independent so the prompt
  // prefix cache stays stable across employers, while bounding Turn-1 size to
  // the most recent blocks and compacting non-employer fields.
  const totalCompleteBlocks = Math.floor(
    compactRecentRecords.length / HISTORY_ROWS_PER_BLOCK,
  );
  const firstKeptBlock = Math.max(
    0,
    totalCompleteBlocks - MAX_COMPLETE_UNRELATED_BLOCKS,
  );
  const omittedCount = firstKeptBlock * HISTORY_ROWS_PER_BLOCK;
  const allRecentBlocks: string[] = [];
  for (
    let i = omittedCount;
    i < compactRecentRecords.length;
    i += HISTORY_ROWS_PER_BLOCK
  ) {
    allRecentBlocks.push(
      "Recorded application history, oldest first (data):\n" +
        serializeApplicationData(
          compactRecentRecords.slice(i, i + HISTORY_ROWS_PER_BLOCK),
        ),
    );
  }
  const omittedApplications = compactRecentRecords.slice(0, omittedCount);

  const remainingTracker = [...tracker.values()];
  const sameEmployerTracker: typeof remainingTracker = [];
  const unrelatedTracker: typeof remainingTracker = [];
  for (const entry of remainingTracker) {
    if (
      relatedIds.has(entry.jobId) ||
      isSameEmployer(entry.company, targetCompany)
    )
      sameEmployerTracker.push(entry);
    else unrelatedTracker.push(entry);
  }
  const keptUnrelatedTracker = unrelatedTracker
    .slice(-MAX_UNRELATED_TRACKER_ENTRIES)
    .map(
      ({
        source,
        jobId,
        title,
        company,
        status,
        statusAt,
        appliedAt,
        events,
      }) => ({
        source,
        jobId,
        title,
        company,
        status,
        statusAt,
        appliedAt,
        ...(events.length ? { events } : {}),
      }),
    );
  const omittedTrackerCount =
    unrelatedTracker.length - keptUnrelatedTracker.length;

  const targetTitleKey = normalizeJobTitle(
    currentApplication?.title ?? posting.title,
  );
  // An earlier form may have been reached via a different board or redirect.
  // A shared address is evidence to inspect, not a requisition identifier.
  const unresolvedPriorSends = sameEmployerApplications.flatMap((record) => {
    const uncertain = [
      record.submissionOutcome,
      ...(record.otherSendOutcomes ?? []),
    ].find((receipt) => receipt?.outcome === "outcome_uncertain");
    if (
      !uncertain &&
      (record.submissionOutcome || record.state !== "uncertain")
    )
      return [];
    const samePostingUrl = sharesAddress(record);
    const sharedPostingNumber = sharedPostingNumbers.get(record.jobId);
    return [
      {
        applicationId: record.id,
        company: record.company,
        title: record.title,
        attemptedAt: uncertain?.attemptedAt ?? null,
        samePostingUrl,
        ...(sharedPostingNumber ? { sharedPostingNumber } : {}),
        urls: [...new Set(recordUrls(record))],
      },
    ];
  });
  const alreadySentToEmployer = sameEmployerApplications
    .flatMap((record) => {
      const confirmed = [
        record.submissionOutcome,
        ...(record.otherSendOutcomes ?? []),
      ].find((receipt) => receipt?.outcome === "submitted");
      if (
        !confirmed &&
        (record.submissionOutcome || record.state !== "submitted")
      )
        return [];
      if (
        employersKnownAndIncompatible(record.company, targetCompany) &&
        !sharesAddress(record)
      )
        return [];
      const samePostingUrl = sharesAddress(record);
      const sharedPostingNumber = sharedPostingNumbers.get(record.jobId);
      return {
        applicationId: record.id,
        title: record.title,
        location: record.location,
        submittedAt:
          record.submittedAt ??
          confirmed?.verifiedAt ??
          confirmed?.attemptedAt ??
          null,
        sameTitle:
          targetTitleKey.length > 0 &&
          normalizeJobTitle(record.title) === targetTitleKey,
        ...(samePostingUrl ? { samePostingUrl: true } : {}),
        ...(sharedPostingNumber ? { sharedPostingNumber } : {}),
      };
    })
    .sort((left, right) => {
      const leftUrl =
        left.samePostingUrl === true || left.sharedPostingNumber !== undefined;
      const rightUrl =
        right.samePostingUrl === true ||
        right.sharedPostingNumber !== undefined;
      if (leftUrl !== rightUrl) return leftUrl ? -1 : 1;
      if (left.sameTitle !== right.sameTitle) return left.sameTitle ? -1 : 1;
      return left.applicationId - right.applicationId;
    });

  const identity = buildCanonicalProfileIdentity(profile);
  const formChoices = (
    choices: SanitizedHistoryApplication["reviewChoices"],
    roleLocation: string,
  ) =>
    choices
      ?.filter(
        ({ answer }) => !isCanonicalProfileIdentityValue(answer, identity),
      )
      .map((choice) => ({ ...choice, roleLocation }));
  const withChoices = (record: SanitizedHistoryApplication) => ({
    ...record,
    ...(matches.has(record.id) ? { matchingUrls: matches.get(record.id) } : {}),
    reviewChoices: formChoices(record.reviewChoices, record.location),
    sendForms: record.sendForms?.map((form) => ({
      ...form,
      choices: formChoices(form.choices, record.location),
    })),
  });
  const sameEmployerHistory = [
    ...sameEmployerApplications.map(withChoices),
    ...sameEmployerTracker,
  ];
  const unrelatedHistorySummary =
    omittedCount > 0 || omittedTrackerCount > 0
      ? {
          ...(omittedCount > 0
            ? {
                omittedApplications: omittedCount,
                omittedSubmittedApplications: omittedApplications.filter(
                  (entry) =>
                    entry.submissionOutcome
                      ? entry.submissionOutcome.outcome === "submitted"
                      : entry.state === "submitted",
                ).length,
                earliestOmittedUpdatedAt: omittedApplications[0]?.updatedAt,
                latestOmittedUpdatedAt: omittedApplications.at(-1)?.updatedAt,
              }
            : {}),
          ...(omittedTrackerCount > 0
            ? { omittedTrackerEntries: omittedTrackerCount }
            : {}),
          note: "Full history for this application, posting, and employer/origin is already included in sameEmployerHistory. Older unrelated-employer records are summarized here to keep Turn-1 context compact; read_context_history / read_context_part can inspect archived earlier turns if ever needed.",
        }
      : undefined;

  return {
    completeBlocks: allRecentBlocks.slice(
      0,
      totalCompleteBlocks - firstKeptBlock,
    ),
    partialBlock: allRecentBlocks[totalCompleteBlocks - firstKeptBlock],
    alreadySentToEmployer,
    unresolvedPriorSends,
    currentApplication: currentApplication
      ? withChoices(currentApplication)
      : currentApplication,
    sameEmployerHistory,
    otherTrackerHistory: keptUnrelatedTracker,
    unrelatedHistorySummary,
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
  const history = modelHistory(
    sources.history,
    sources.posting,
    sources.relatedPostings,
    applicationRecordId,
    startingUrl,
    observedUrl,
    sources.profile,
  );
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
