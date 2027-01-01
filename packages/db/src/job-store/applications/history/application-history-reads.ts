import {
  SubmissionOutcomeRecordSchema,
  type CandidateApplicationHistory,
  type TrackerEvent,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { traceSafe } from "@nestor/core/run-trace";
import {
  applicationHistoryUrls,
  applyHistorySnapshot,
} from "./application-history";
import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import { activeEmployerTasks } from "../../needs-you/cards/selection";
import { applicationSendReviews } from "../../sends/records/application-send-review";
import { toIso } from "../../shared/dates";
import { normalizeUrl } from "../../postings/urls";
import { type Row, COLUMNS } from "./application-rows";
import {
  prepareFitEvidenceText,
  finishFitEvidenceText,
  compactRedactedEvidence,
} from "./fit-evidence";
import type { ApplicationContext } from "../preparation/application-context";
import { normalizeHttpOrigin } from "../../sends/pacing/site-quota-rules";

export function applicationHistoryReads(
  context: Pick<ApplicationContext, "store" | "sql" | "toRows">,
) {
  const { store, sql, toRows } = context;
  return {
    applyHistory(this: { history(): CandidateApplicationHistory }) {
      return applyHistorySnapshot(store, () => this.history(), historyOutcome);
    },

    /** All stored application and hiring history, without list-view limits. */
    history(): CandidateApplicationHistory {
      const steps = new Map<
        number,
        NonNullable<
          CandidateApplicationHistory["applications"][number]["openSteps"]
        >
      >();
      const tasks = activeEmployerTasks(store, true);
      const prompts = traceSafe(
        tasks.map((task) => prepareFitEvidenceText(task.prompt)),
      ) as string[];
      for (const [index, task] of tasks.entries()) {
        const open = steps.get(task.applicationId) ?? [];
        open.push({
          taskId: task.taskId,
          kind: task.kind,
          siteOrigin: task.siteOrigin
            ? normalizeHttpOrigin(task.siteOrigin)
            : null,
          prompt: finishFitEvidenceText(prompts[index]!),
          openedAt: task.openedAt,
          parked: task.parked,
        });
        steps.set(task.applicationId, open);
      }
      const reviews = applicationSendReviews(sql);
      const historyUrls = applicationHistoryUrls(store);
      const appRecords =
        sql(`SELECT ${COLUMNS}, j.url, j.apply_url, a.submission_outcome_json,
          COALESCE(h.revision, 0) AS journal_revision
        FROM applications a
        JOIN jobs j ON j.id = a.job_id
        LEFT JOIN temp.history_journals h ON h.id = a.id
        ORDER BY a.id`).all() as (Row & {
          url: string;
          apply_url: string | null;
          submission_outcome_json: string | null;
          journal_revision: number;
        })[];
      historyUrls.prefetch(appRecords);
      const appRows = toRows(appRecords);
      const applications = appRecords.map((record, index) => {
        const safeUrl = sanitizeRecordedUrl(record.url) ?? "";
        const safeApplyUrl = record.apply_url
          ? (sanitizeRecordedUrl(record.apply_url) ?? null)
          : null;
        const known = new Set(
          [safeUrl, safeApplyUrl]
            .filter((value): value is string => Boolean(value))
            .map(normalizeUrl),
        );
        const recordedUrls = historyUrls(record).filter(
          (url) => !known.has(normalizeUrl(url)),
        );
        return {
          ...appRows[index]!,
          source: "applications" as const,
          ...(steps.has(record.id) ? { openSteps: steps.get(record.id)! } : {}),
          url: safeUrl,
          applyUrl: safeApplyUrl,
          ...(recordedUrls.length ? { recordedUrls } : {}),
          submissionOutcome: historyOutcome(
            reviews.get(record.id)?.receipt ??
              (record.submission_outcome_json
                ? SubmissionOutcomeRecordSchema.parse(
                    JSON.parse(record.submission_outcome_json),
                  )
                : null),
          ),
        };
      });
      const events = new Map<number, TrackerEvent[]>();
      const eventRows = sql(
        "SELECT * FROM tracker_events ORDER BY at DESC, id DESC",
      ).all() as {
        job_id: number;
        id: number;
        kind: TrackerEvent["kind"];
        at: number;
        title: string;
        body: string | null;
        due_at: number | null;
        done_at: number | null;
        place: string | null;
      }[];
      // traceSafe builds its secret matchers once per call. Batch the fields
      // on each read so newly observed mailbox text is still redacted.
      const fields = traceSafe(
        eventRows.map(({ title, body, place }) => [
          prepareFitEvidenceText(title),
          body === null
            ? null
            : prepareFitEvidenceText(body, { trackerBody: true }),
          place === null ? null : prepareFitEvidenceText(place),
        ]),
      ) as [string, string | null, string | null][];
      for (const [index, event] of eventRows.entries()) {
        const [title, body, place] = fields[index]!;
        const recorded: TrackerEvent = {
          id: event.id,
          kind: event.kind,
          at: toIso(event.at),
          title: compactRedactedEvidence(title),
          body: body === null ? null : compactRedactedEvidence(body),
          place: place === null ? null : compactRedactedEvidence(place),
          dueAt: event.due_at === null ? null : toIso(event.due_at),
          doneAt: event.done_at === null ? null : toIso(event.done_at),
        };
        const entries = events.get(event.job_id) ?? [];
        entries.push(recorded);
        events.set(event.job_id, entries);
      }
      const tracker = (
        sql(`SELECT t.job_id, j.title, j.company,
        t.status, t.status_at, t.applied_at FROM tracker t
        JOIN jobs j ON j.id = t.job_id ORDER BY t.job_id`).all() as {
          job_id: number;
          title: string;
          company: string;
          status: CandidateApplicationHistory["tracker"][number]["status"];
          status_at: number;
          applied_at: number | null;
        }[]
      ).map((record) => ({
        source: "tracker" as const,
        jobId: record.job_id,
        title: record.title,
        company: record.company,
        status: record.status,
        statusAt: toIso(record.status_at),
        appliedAt: record.applied_at === null ? null : toIso(record.applied_at),
        events: events.get(record.job_id) ?? [],
      }));
      return { applications, tracker };
    },
  };
}

function historyOutcome(
  receipt: SubmissionOutcomeRecord | null,
): CandidateApplicationHistory["applications"][number]["submissionOutcome"] {
  if (!receipt) return null;
  const { outcome, attemptedAt, verifiedAt, evidence } = receipt;
  return {
    idempotencyKey: receipt.idempotencyKey,
    outcome,
    attemptedAt,
    verifiedAt,
    evidence: evidence.map(
      ({ kind, observedAt, destination, summary, receiptCheck }) => ({
        ...(receiptCheck ? { receiptCheck } : {}),
        kind,
        observedAt,
        destination,
        summary,
      }),
    ),
  };
}
