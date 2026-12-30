import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import {
  applicationPageUrl,
  normalizeFormQuestionPrompt,
  resumeDocumentReference,
  type ApplicationAttemptCheckpoint,
  type ApplicationResumeArtifact,
  type ApplicationReviewCard,
  type ApplyExecutionResult,
  type JobDetail,
  type RawApplyPage,
} from "@nestor/contracts";
import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import type {
  FormReplay,
  FormReplayPreparedLiveness,
  FormReplayPreparedSnapshot,
} from "@nestor/browser-agent";
import { resolveSendResume } from "./verified-upload-receipts";

/**
 * Dedicated checkpoint ID inside `application_details.execution_json.checkpoints`
 * holding the durable `Fill in for me` Prepared Application Snapshot.
 * Storing this inside existing `execution_json` preserves snapshot durability
 * across restarts with zero DB schema or contract edits.
 */
export const PREPARED_APPLICATION_SNAPSHOT_CHECKPOINT_ID =
  "prepared_application_snapshot_v1";

const SECRET_QUESTION_PATTERN =
  /\b(password|passcode|passphrase|pin|one[- ]time|otp|verification code|2fa|mfa|security code|secret|csrf|authenticity[_ ]token)\b/iu;

const PreparedSnapshotResumeRefSchema = z.object({
  id: z.string().min(1),
  filePath: z.string().min(1),
  fileName: z.string().min(1),
  sha256: z.string(),
  level: z.enum(["original", "light", "tailored", "aggressive"]),
  source: z.enum(["original_upload", "tailored_export"]),
  approvedAt: z.string().nullable(),
});

const PreparedSnapshotAnswerSchema = z.object({
  fieldKey: z.string().optional(),
  question: z.string(),
  answer: z.string(),
  source: z.string(),
  sourceId: z.string().optional(),
});

const PreparedSnapshotAttachmentSchema = z.object({
  field: z.string(),
  fieldKey: z.string().optional(),
  fileName: z.string(),
  label: z.string(),
  savedSha256: z.string().optional(),
});

export const PreparedApplicationSnapshotSchema = z.object({
  version: z.literal(1),
  jobUrl: z.string().min(1),
  formUrl: z.string().nullable(),
  resumeArtifact: PreparedSnapshotResumeRefSchema,
  fieldAnswersMap: z.record(z.string(), z.string()),
  answers: z.array(PreparedSnapshotAnswerSchema),
  attachmentReceipts: z.array(PreparedSnapshotAttachmentSchema),
  letterText: z.string().nullable(),
  preparedQuestions: z.array(z.string()),
  preparedAt: z.string().min(1),
});

export type PreparedApplicationSnapshot = z.infer<
  typeof PreparedApplicationSnapshotSchema
>;

export interface PreparedTabLivenessProbe {
  status: FormReplayPreparedLiveness;
  reason: string;
}

export interface VerifiedResumeArtifactCheck {
  ok: boolean;
  sha256?: string;
  reason?: string;
}

function isSensitiveQuestion(question: string): boolean {
  return SECRET_QUESTION_PATTERN.test(question);
}

function sanitizeSnapshotUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  return sanitizeRecordedUrl(url);
}

/**
 * Builds a durable Prepared Application Snapshot when `Fill in for me` parks
 * an application at `ready`. Never stores credentials, cookies, CSRF tokens,
 * or sensitive fields.
 */
export function buildPreparedApplicationSnapshot(input: {
  job: Pick<JobDetail, "url" | "applyUrl">;
  reviewCard: ApplicationReviewCard | null;
  resumeArtifact: ApplicationResumeArtifact;
  execution: Pick<ApplyExecutionResult, "replay">;
  preparedAt?: string;
}): PreparedApplicationSnapshot {
  const { job, reviewCard, resumeArtifact, execution } = input;
  const preparedAt = input.preparedAt ?? new Date().toISOString();
  const jobUrl =
    sanitizeSnapshotUrl(applicationPageUrl(job)) ??
    sanitizeSnapshotUrl(job.url) ??
    applicationPageUrl(job);
  const formUrl =
    sanitizeSnapshotUrl(reviewCard?.pageUrl) ??
    sanitizeSnapshotUrl(execution.replay.lastUrl) ??
    null;

  const fieldAnswersMap: Record<string, string> = {};
  const answers: PreparedApplicationSnapshot["answers"] = [];
  const preparedQuestions: string[] = [];
  const seenQuestions = new Set<string>();

  for (const entry of reviewCard?.answers ?? []) {
    const question = entry.question.trim();
    const answer = entry.answer.trim();
    if (!question || isSensitiveQuestion(question)) continue;
    answers.push({
      ...(entry.fieldKey ? { fieldKey: entry.fieldKey } : {}),
      question,
      answer,
      source: entry.source,
      ...(entry.sourceId ? { sourceId: entry.sourceId } : {}),
    });
    const mapKey = entry.fieldKey?.trim() || question;
    if (answer) {
      fieldAnswersMap[mapKey] = answer;
      if (mapKey !== question && !Object.hasOwn(fieldAnswersMap, question)) {
        fieldAnswersMap[question] = answer;
      }
    }
    const normalizedQuestion = normalizeFormQuestionPrompt(question);
    if (normalizedQuestion && !seenQuestions.has(normalizedQuestion)) {
      seenQuestions.add(normalizedQuestion);
      preparedQuestions.push(question);
    }
  }

  const { file: preparedFile } = resolveSendResume(
    resumeArtifact,
    reviewCard?.attachments,
    () => null,
  );
  const attachmentReceipts: PreparedApplicationSnapshot["attachmentReceipts"] =
    (reviewCard?.attachments ?? []).map((file) => {
      const ref = resumeDocumentReference(
        file.documentId,
        (id) => id === resumeArtifact.id,
      );
      const copy =
        ref?.format === "docx" ? resumeArtifact.docx : resumeArtifact;
      const normalizedSha =
        file.savedSha256?.toLowerCase() ??
        (!file.retained &&
        ref?.artifactId === resumeArtifact.id &&
        file.fileName === copy?.fileName
          ? copy.sha256?.toLowerCase()
          : undefined);
      return {
        field: file.field,
        ...(file.fieldKey ? { fieldKey: file.fieldKey } : {}),
        fileName: file.fileName,
        label: file.label,
        ...(normalizedSha ? { savedSha256: normalizedSha } : {}),
      };
    });

  return {
    version: 1,
    jobUrl,
    formUrl,
    resumeArtifact: {
      id: resumeArtifact.id,
      filePath: preparedFile.filePath,
      fileName: preparedFile.fileName,
      sha256: preparedFile.sha256?.toLowerCase() ?? "",
      level: resumeArtifact.level ?? "tailored",
      source: resumeArtifact.source,
      approvedAt: resumeArtifact.approvedAt,
    },
    fieldAnswersMap,
    answers,
    attachmentReceipts,
    letterText: reviewCard?.letter?.text ?? null,
    preparedQuestions,
    preparedAt,
  };
}

/**
 * Embeds the durable snapshot checkpoint inside `execution.checkpoints`
 * (persisted in `application_details.execution_json`) while replacing any older
 * snapshot checkpoint.
 */
export function embedPreparedApplicationSnapshotCheckpoint(
  checkpoints: readonly ApplicationAttemptCheckpoint[],
  snapshot: PreparedApplicationSnapshot,
): ApplicationAttemptCheckpoint[] {
  const filtered = checkpoints.filter(
    (entry) => entry.id !== PREPARED_APPLICATION_SNAPSHOT_CHECKPOINT_ID,
  );
  return [
    ...filtered,
    {
      id: PREPARED_APPLICATION_SNAPSHOT_CHECKPOINT_ID,
      at: snapshot.preparedAt,
      label: "Prepared application snapshot",
      detail: JSON.stringify(snapshot),
      state: "ready",
      visualEvidence: [],
    },
  ];
}

/**
 * Strips the raw snapshot JSON blob from `earlierActivity` before forwarding
 * checkpoints to the model (the structured `replay.preparedSnapshot` carries
 * the full data without duplicating prompt tokens).
 */
export function stripPreparedSnapshotCheckpoints<T extends { id: string }>(
  checkpoints: readonly T[] | undefined,
): T[] {
  return (checkpoints ?? []).filter(
    (entry) => entry.id !== PREPARED_APPLICATION_SNAPSHOT_CHECKPOINT_ID,
  );
}

/**
 * Reads the persisted Prepared Application Snapshot from stored work, falling
 * back deterministically to reconstructing one from legacy `reviewCard` +
 * `resumeArtifact` + `execution` rows prepared before snapshot persistence.
 */
export function readPreparedApplicationSnapshot(
  work: {
    execution: ApplyExecutionResult;
    reviewCard: ApplicationReviewCard | null;
    resumeArtifact: ApplicationResumeArtifact | null;
  } | null,
  job: Pick<JobDetail, "url" | "applyUrl">,
): PreparedApplicationSnapshot | null {
  if (!work) return null;
  const checkpoint = [...work.execution.checkpoints]
    .reverse()
    .find((entry) => entry.id === PREPARED_APPLICATION_SNAPSHOT_CHECKPOINT_ID);
  if (checkpoint?.detail) {
    try {
      const parsed = PreparedApplicationSnapshotSchema.safeParse(
        JSON.parse(checkpoint.detail),
      );
      if (parsed.success) {
        const saved = parsed.data.resumeArtifact;
        const version = work.resumeArtifact;
        if (version?.id === saved.id) {
          // The store rebases paths when a workspace moves. Older checkpoints
          // also used the PDF path for an upload of its Word companion.
          const { file } = resolveSendResume(
            version,
            work.reviewCard?.attachments,
            () => null,
          );
          if (
            file.sha256 &&
            (file.sha256.toLowerCase() === saved.sha256.toLowerCase() ||
              (file === version.docx &&
                version.sha256?.toLowerCase() === saved.sha256.toLowerCase()))
          ) {
            saved.fileName = file.fileName;
            saved.filePath = file.filePath;
            saved.sha256 = file.sha256.toLowerCase();
          }
        }
        return parsed.data;
      }
    } catch {
      // Fall through to deterministic reconstruction from reviewCard + artifact.
    }
  }
  if (!work.resumeArtifact) return null;
  if (
    !work.reviewCard &&
    !work.execution.replay.lastUrl &&
    work.execution.state !== "ready"
  ) {
    return null;
  }
  return buildPreparedApplicationSnapshot({
    job,
    reviewCard: work.reviewCard,
    resumeArtifact: work.resumeArtifact,
    execution: work.execution,
    preparedAt:
      work.reviewCard?.preparedAt ??
      work.execution.checkpoints.at(-1)?.at ??
      new Date().toISOString(),
  });
}

/**
 * Verifies that the prepared résumé file recorded in the snapshot
 * still exists on disk with its exact SHA-256 hash so stale-tab replay never
 * needs to re-tailor or regenerate the resume.
 */
export async function verifyPreparedResumeArtifact(
  snapshot: PreparedApplicationSnapshot,
): Promise<VerifiedResumeArtifactCheck> {
  const expectedSha = snapshot.resumeArtifact.sha256.toLowerCase();
  if (!expectedSha) {
    return {
      ok: false,
      reason: "Prepared resume snapshot has no recorded SHA-256 hash.",
    };
  }
  try {
    const bytes = await readFile(snapshot.resumeArtifact.filePath);
    const actualSha = createHash("sha256").update(bytes).digest("hex");
    if (actualSha !== expectedSha) {
      return {
        ok: false,
        sha256: actualSha,
        reason: "Prepared resume bytes changed on disk.",
      };
    }
    return { ok: true, sha256: actualSha };
  } catch (error) {
    return {
      ok: false,
      reason:
        error instanceof Error
          ? error.message
          : "Prepared resume is unavailable on disk.",
    };
  }
}

/**
 * Strictly mechanical browser-session liveness check run when the person clicks
 * Send on a `Fill in for me` application hours later (ADR 0079 compliant: zero
 * regex/DOM page-prose classifiers).
 *
 * Only releases/replaces a tab when no tab binding exists (`tab_missing`) or
 * the bound tab is on a blank/browser-error URL (`page_closed_or_blank`). Any
 * live HTTP/HTTPS tab stays kept so the in-app model observes the live page
 * directly and decides whether to submit as-is or open a fresh page at
 * `snapshot.jobUrl` and replay from the snapshot.
 */
export function probePreparedTabLiveness(input: {
  hasBinding: boolean;
  page: RawApplyPage | null | undefined;
}): PreparedTabLivenessProbe {
  const { hasBinding, page } = input;
  if (!hasBinding) {
    return {
      status: "tab_missing",
      reason:
        "The prepared browser tab is no longer open (tab closed or app restarted).",
    };
  }
  if (!page) {
    return {
      status: "live_unchanged",
      reason: "Retained prepared tab binding is live.",
    };
  }

  const rawUrl = page.url?.trim() ?? "";
  if (
    !rawUrl ||
    rawUrl === "about:blank" ||
    rawUrl.startsWith("chrome-error://") ||
    rawUrl.startsWith("edge-error://") ||
    rawUrl.startsWith("chrome://") ||
    rawUrl.startsWith("devtools://")
  ) {
    return {
      status: "page_closed_or_blank",
      reason: "The retained tab is blank or on a browser error page.",
    };
  }

  return {
    status: "live_unchanged",
    reason: "The retained tab binding is live.",
  };
}

/**
 * Converts a stored snapshot + liveness probe into the structured `FormReplay`
 * payload delivered to the apply agent (strips local filesystem paths; only
 * passes verified fileName + sha256 + jobUrl + fieldAnswersMap).
 */
export function toFormReplayPreparedSnapshot(
  snapshot: PreparedApplicationSnapshot,
  probe: PreparedTabLivenessProbe,
): FormReplayPreparedSnapshot {
  return {
    jobUrl: snapshot.jobUrl,
    formUrl: snapshot.formUrl,
    preparedAt: snapshot.preparedAt,
    liveness: probe.status,
    livenessReason: probe.reason,
    resumeArtifact: {
      id: snapshot.resumeArtifact.id,
      fileName: snapshot.resumeArtifact.fileName,
      sha256: snapshot.resumeArtifact.sha256,
      level: snapshot.resumeArtifact.level,
      approvedAt: snapshot.resumeArtifact.approvedAt,
    },
    fieldAnswersMap: snapshot.fieldAnswersMap,
    attachmentReceipts: snapshot.attachmentReceipts,
    letterText: snapshot.letterText,
    preparedQuestions: snapshot.preparedQuestions,
  };
}

/**
 * The person's approved letter in place of the earlier letter in what a run
 * replays, so Send, a reopened page and a post-restart replay all carry their
 * latest edit. Only exact copies of the earlier letter (the snapshot's or
 * review card's letter text) are replaced; every other replayed answer and
 * file stays as reviewed. The run is still told about any earlier letter
 * file, which it replaces through the approved letter document.
 */
export function replayWithApprovedLetter(
  replay: FormReplay | undefined,
  approvedLetterText: string | null | undefined,
  earlierLetterText?: string | null,
): FormReplay | undefined {
  const approved = approvedLetterText?.trim() ? approvedLetterText : null;
  if (!replay || approved === null) return replay;
  const earlier = new Set(
    [earlierLetterText, replay.preparedSnapshot?.letterText]
      .map((text) => text?.trim())
      .filter((text): text is string => !!text && text !== approved.trim()),
  );
  if (!earlier.size) return replay;
  const swap = (value: string) =>
    earlier.has(value.trim()) ? approved : value;
  return {
    ...replay,
    answers: replay.answers.map((entry) =>
      earlier.has(entry.answer.trim()) ? { ...entry, answer: approved } : entry,
    ),
    ...(replay.preparedSnapshot
      ? {
          preparedSnapshot: {
            ...replay.preparedSnapshot,
            letterText: approved,
            fieldAnswersMap: Object.fromEntries(
              Object.entries(replay.preparedSnapshot.fieldAnswersMap).map(
                ([field, value]) => [field, swap(value)],
              ),
            ),
          },
        }
      : {}),
  };
}

/** The person's later letter wins over whatever the snapshot recorded. */
const APPROVED_LETTER_REPLAY_NOTE =
  " If this run has an Approved application letter, it is the person's latest edit: use it instead of the snapshot's letter (letterText and any letter answer in fieldAnswersMap), and replace any letter file uploaded before that edit with documentId \"letter\".";

/**
 * Builds the source-generic send instruction paired with `PERSON_SEND_INSTRUCTION`
 * when a `Fill in for me` application has a durable Prepared Application Snapshot.
 */
export function buildPreparedSnapshotSendInstruction(
  snapshot: PreparedApplicationSnapshot,
  probe: PreparedTabLivenessProbe,
): string {
  if (probe.status === "live_unchanged") {
    return `Prepared snapshot liveness check: live_unchanged (prepared at ${snapshot.preparedAt}, verified resume ${snapshot.resumeArtifact.fileName}). Inspect the live retained tab first: if the reviewed form is still intact and ready, submit once directly. If the retained tab instead shows an expired session, login gate, reset form, or stale CSRF/form token — or if submit_application returns a confirmed not_submitted failure — do not trap the person on "session expired": call finish with applicationClosed: true and the site’s evidence in reason if the posting expired, or navigate fresh to ${snapshot.jobUrl}, replay the saved answers from replay.preparedSnapshot.fieldAnswersMap and upload the verified resume (${snapshot.resumeArtifact.fileName}) without re-tailoring or re-asking, pause with needsPerson only if the employer added or materially changed required questions beyond preparedQuestions and profile facts, and submit once with a fresh callId (never replay after outcome_uncertain or submitted).${APPROVED_LETTER_REPLAY_NOTE}`;
  }
  return `Prepared snapshot replay (${probe.status}: ${probe.reason}). A fresh page was opened at ${snapshot.jobUrl} using the durable snapshot prepared at ${snapshot.preparedAt} (verified resume ${snapshot.resumeArtifact.fileName}, no re-tailoring). First check if the posting has expired or closed — if so, call finish with applicationClosed: true and the site’s evidence in reason so it is marked closed. Otherwise transparently replay the reviewed answers from replay.preparedSnapshot.fieldAnswersMap and upload the verified resume (${snapshot.resumeArtifact.fileName}), mapping any slightly shifted form labels or layouts without re-asking the person. Pause with needsPerson (surfacing the exact diff/questions) ONLY if the employer actually added or materially changed required questions not covered by the snapshot or profile. Once replayed and verified, call submit_application once.${APPROVED_LETTER_REPLAY_NOTE}`;
}
