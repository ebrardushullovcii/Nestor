import { resumeDocumentReference } from "@nestor/contracts";
import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import { serializeApplicationData } from "./application-facts";
import {
  compactAfterPressObservations,
  compactResponseText,
  MAX_REPLAY_RESPONSE_TEXT_CHARS,
} from "../sends/response-text";
import type { ApplyAgentConfig, ApplyAnswerSources } from "../types";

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
          "Earlier attempts may have left an unsent draft on the site, even if the browser now opens the posting. The earlier page, step, filled field values, uploaded files, and receipt investigations are historical observations. Use the current page and any draft the site offers to decide where to resume. Check what already exists before adding rows or uploading files again. Written answers in it are an earlier assistant's drafts, never evidence. Unless the person edited or approved one, compare it sentence by sentence with the Facts rules and the current records before keeping it or putting it back. Look for total years written as years at a title or seniority, and for things it says the person did. Rewrite any sentence the records do not support; a fluent draft that fits the question can still be wrong. An own_browser handoff closes the blocked Nestor tab on settle and opens the observed public form URL in the person's own browser when available, or the posting's apply link otherwise; never say the posting, form, or tab was left open for own_browser. The Answer sheet already preserves the filled values and selected resume path for the person's own browser; do not refill wiped fields or re-upload wiped files on a rejected Nestor tab before handing off with onPage: own_browser.",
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
function modelApplicationActivity<T extends { detail: string }>(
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
