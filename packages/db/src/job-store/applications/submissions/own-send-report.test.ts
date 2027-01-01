import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ApplyExecutionResultSchema,
  ResumeRenderProfileSchema,
  SubmissionOutcomeRecordSchema,
  type ApplicationRow,
  type FoundJob,
  type SubmissionOutcomeRecord,
  ownSendReportKey,
} from "@nestor/contracts";
import { afterEach, expect, it } from "vitest";
import { createApplicationStore } from "../application-store";
import { approveOriginalResumesForTests } from "../../job-store";
import { OWN_SEND_REPORT_UNDONE_SUMMARY } from "./own-send-report";
import {
  invalidateChangedProfileResumes,
  invalidateProfileResumes,
} from "../../profile/profile-effects";
import { createResumeStore } from "../../resumes/resumes";
import type { JobStore } from "../../shared/store";
import { openJobStore } from "../../open-job-store";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const SITE = "https://careers.replica.test";
/** A synthetic person, as a resume's header names one. */
const PERSON = {
  firstName: "Robin",
  lastName: "Test",
  fullName: "Robin Test",
};
const at = (minute: number) =>
  `2026-12-05T10:${String(minute).padStart(2, "0")}:00.000Z`;

const listing = (n: number, company: string, board: string): FoundJob => ({
  title: `Platform Engineer ${n}`,
  company,
  location: "Remote",
  workModes: ["remote"],
  url: `https://replica.test/jobs/${n}`,
  applyUrl: `${SITE}/${board}/platform-engineer-${n}`,
  sourceId: "replica",
  sourceLabel: "Replica",
  sourceJobId: String(n),
  postedAt: null,
  salaryText: null,
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  seniority: null,
  employmentType: null,
  summary: null,
  description: "Synthetic posting",
});

function open(file = ":memory:"): JobStore {
  const store = openJobStore(file);
  cleanups.push(() => {
    try {
      store.close();
    } catch {
      // Closed by the test.
    }
  });
  return store;
}

/**
 * One approved job whose application Apply is working on. Every posting is
 * on the same recruitment site: `company` says whose it is, and `board` is
 * the part of the site its postings sit under.
 */
function running(
  store: JobStore = open(),
  n = 1,
  company = `Replica ${n}`,
  board = "o",
) {
  const jobId = store.saveFoundJobs({
    searchId: null,
    jobs: [listing(n, company, board)],
  }).added[0]!;
  store.setStage([jobId], "shortlisted");
  approveOriginalResumesForTests(store, [jobId]);
  const applications = createApplicationStore(store);
  applications.applyJobs({ selection: { ids: [jobId] } });
  const app = applications.claimNext()!;
  expect(app.jobId).toBe(jobId);
  applications.saveWork(app.id, {
    attempt: app.attempt,
    resumeArtifact: {
      id: `resume_${jobId}`,
      jobId: String(jobId),
      source: "original_upload",
      fileName: "resume.pdf",
      sourceDocumentId: null,
      exportArtifactId: null,
      filePath: path.resolve(`resume-${jobId}.pdf`),
      approvedAt: new Date(0).toISOString(),
    },
    execution: ApplyExecutionResultSchema.parse({
      state: "paused",
      summary: "The form is filled in up to the last step.",
      detail: "Stopped before Send.",
      submittedAt: null,
      outcome: null,
      nextActionLabel: "Finish on the site",
      replay: { lastUrl: `${SITE}/${board}/platform-engineer-${n}/c/new` },
    }),
    reviewCard: null,
    authorityEnvelopeId: null,
    profileDigest: "digest",
  });
  return { store, applications, app, jobId, n, company, board };
}

/** Could not apply, as a browser that closed mid-form leaves it. */
function couldNotApply(run: ReturnType<typeof running>) {
  run.applications.finishPreparation({
    id: run.app.id,
    attempt: run.app.attempt,
    state: "failed",
    error: "The browser closed before the form could be sent.",
  });
}

/** The Needs you items an application's fields point at, open or closed. */
function items(store: JobStore, id: number) {
  return store
    .sql(
      `SELECT n.field_key, t.id, t.answer_key, t.prompt, t.resolved_at, t.answer,
        json_extract(n.question_context_json, '$.prompt') AS own_prompt
        FROM application_needs_you n JOIN needs_you t ON t.id = n.task_id
        WHERE n.application_id = ? ORDER BY n.field_key`,
    )
    .all(id) as {
    field_key: string;
    id: number;
    answer_key: string;
    prompt: string;
    resolved_at: number | null;
    answer: string | null;
    own_prompt: string | null;
  }[];
}

const openQuestions = (store: JobStore) =>
  (
    store
      .sql(
        "SELECT COUNT(*) AS n FROM needs_you WHERE kind = 'question' AND resolved_at IS NULL",
      )
      .get() as { n: number }
  ).n;

const stateOf = (store: JobStore, id: number) =>
  (
    store.sql("SELECT state FROM applications WHERE id = ?").get(id) as {
      state: string;
    }
  ).state;

/**
 * The person's own report, as the application service words it: on the form
 * page Apply had reached, with an earlier send's lineage when there is one.
 */
function ownSend(
  row: Pick<ApplicationRow, "id" | "jobId" | "attempt">,
  previous?: SubmissionOutcomeRecord,
  n = 1,
  board = "o",
): SubmissionOutcomeRecord {
  const key = ownSendReportKey(
    `application_${row.id}_attempt_${row.attempt}`,
    randomUUID(),
  );
  return SubmissionOutcomeRecordSchema.parse({
    id: key,
    preflightId: previous?.preflightId ?? key,
    idempotencyKey: previous?.idempotencyKey ?? key,
    authorityEnvelopeId: previous?.authorityEnvelopeId ?? key,
    authorityRevision: previous?.authorityRevision ?? 1,
    runId: `application_run_${row.id}`,
    jobId: String(row.jobId),
    resultId: `application_${row.id}_attempt_${row.attempt}`,
    applicationRecordId: `application_${row.id}`,
    outcome: "submitted",
    attemptedAt: previous?.attemptedAt ?? at(10),
    verifiedAt: at(10),
    evidence: [
      {
        id: key,
        kind: "operator_confirmation",
        observedAt: at(10),
        destination: {
          origin: SITE,
          safePath: `/${board}/platform-engineer-${n}/c/new`,
        },
        artifactRefId: null,
        summary: "You reported that this application was sent.",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
}

/** A send of ours under a real, used key, as the ledger keeps it. */
function ledgerSend(
  store: JobStore,
  row: Pick<ApplicationRow, "id" | "jobId" | "attempt">,
  outcome: "not_submitted" | "outcome_uncertain",
): SubmissionOutcomeRecord {
  const key = `send_${row.id}`;
  const receipt = SubmissionOutcomeRecordSchema.parse({
    id: `outcome_${row.id}`,
    preflightId: `pre_${row.id}`,
    idempotencyKey: key,
    authorityEnvelopeId: `application_${row.id}`,
    authorityRevision: 1,
    runId: `application_run_${row.id}`,
    jobId: String(row.jobId),
    resultId: `application_${row.id}_attempt_${row.attempt}`,
    applicationRecordId: `application_${row.id}`,
    outcome,
    attemptedAt: at(0),
    verifiedAt: outcome === "not_submitted" ? at(1) : null,
    evidence: [
      {
        id: `ev_${row.id}`,
        kind: "employer_site_state",
        observedAt: at(1),
        destination: { origin: SITE, safePath: "/apply" },
        artifactRefId: null,
        summary: "The site refused the request.",
      },
    ],
    retry:
      outcome === "not_submitted"
        ? { eligible: false, blockReason: "policy_decision" }
        : { eligible: false, blockReason: "outcome_uncertain" },
  });
  store
    .sql("INSERT INTO send_outcomes (id,job_id,value) VALUES (?,?,?)")
    .run(receipt.id, receipt.jobId, JSON.stringify(receipt));
  store
    .sql(
      "INSERT INTO send_keys (id,idempotency_key,preflight_id,value) VALUES (?,?,?,?)",
    )
    .run(
      `key_${row.id}`,
      key,
      receipt.preflightId,
      JSON.stringify({
        id: `key_${row.id}`,
        idempotencyKey: key,
        preflightId: receipt.preflightId,
        authorityEnvelopeId: receipt.authorityEnvelopeId,
        authorityRevision: 1,
        runId: receipt.runId,
        jobId: receipt.jobId,
        resultId: receipt.resultId,
        applicationRecordId: receipt.applicationRecordId,
        status: outcome === "not_submitted" ? "resolved" : "outcome_uncertain",
        revision: 1,
        createdAt: at(0),
        updatedAt: at(1),
        armedAt: at(0),
        outcomeId: receipt.id,
        outcome,
        revokedAt: null,
      }),
    );
  store
    .sql(
      "UPDATE applications SET submission_outcome_id = ?, submission_outcome_json = ? WHERE id = ?",
    )
    .run(receipt.id, JSON.stringify(receipt), row.id);
  return receipt;
}

/** Everything a person's "sent" report can move, as the store holds it. */
function picture(store: JobStore, id: number, jobId: number) {
  const all = (query: string, ...values: number[]) =>
    store.sql(query).all(...values);
  return {
    application: store.sql("SELECT * FROM applications WHERE id = ?").get(id),
    job: store
      .sql(
        "SELECT stage, stage_at, stage_note, hide_owner, closed_from_stage, fit_stale, apply_url FROM jobs WHERE id = ?",
      )
      .get(jobId),
    tracker: store
      .sql(
        `SELECT status, status_at, status_change_id, status_source, manual_status_at,
          applied_at, archived_at, status_reply_source FROM tracker WHERE job_id = ?`,
      )
      .get(jobId),
    details: store
      .sql("SELECT * FROM application_details WHERE application_id = ?")
      .get(id),
    archive: all(
      "SELECT * FROM application_resume_archive WHERE application_id = ? ORDER BY attempt",
      id,
    ),
    tasks: all(
      `SELECT t.id, t.resolved_at, t.answer, n.field_key FROM application_needs_you n
        JOIN needs_you t ON t.id = n.task_id WHERE n.application_id = ? ORDER BY t.id`,
      id,
    ),
    counts: {
      stages: all("SELECT stage, n FROM job_stage_counts ORDER BY stage"),
      tracker: all("SELECT status, n FROM tracker_counts ORDER BY status"),
      needsYou: all("SELECT kind, n FROM needs_you_counts ORDER BY kind"),
    },
  };
}

/** The send ledger, whole. */
function ledger(store: JobStore) {
  return Object.fromEntries(
    [
      "send_authorities",
      "send_preflights",
      "send_grants",
      "send_keys",
      "send_markers",
      "send_outcomes",
    ].map((table) => [
      table,
      store.sql(`SELECT * FROM ${table} ORDER BY id`).all(),
    ]),
  );
}

it("puts a Blocked application back exactly as it was: stage, reason, its Needs you step and the archive", () => {
  const { store, applications, app, jobId } = running();
  const step = applications.needsYou.request({
    applicationId: app.id,
    attempt: app.attempt,
    fieldKey: "own_browser",
    key: "own_browser",
    kind: "other",
    scope: { siteOrigin: SITE },
    prompt:
      "This site refused Nestor's browser. Finish it in your own browser.",
    input: "text",
    options: [],
    blockedUrl: `${SITE}/o/platform-engineer-1/c/new`,
    pageUrl: `${SITE}/o/platform-engineer-1/c/new`,
  });
  expect(step.status).toBe("needs_you");
  applications.block(
    app.id,
    app.attempt,
    "This site refused Nestor's browser. Finish it in your own browser.",
  );
  store
    .sql("UPDATE tracker SET archived_at = ? WHERE job_id = ?")
    .run(Date.parse(at(5)), jobId);
  const before = picture(store, app.id, jobId);
  const sends = ledger(store);
  expect(applications.getApplication(app.id)?.state).toBe("blocked");
  expect(before.job).toMatchObject({
    stage: "resume",
    apply_url: `${SITE}/o/platform-engineer-1`,
  });
  expect(before.tasks).toMatchObject([{ resolved_at: null }]);
  expect(applications.ownSendReport(app.id)).toEqual({ undoable: false });

  expect(applications.reportSendByPerson(app.id, ownSend(app))).toBe(true);

  const reported = picture(store, app.id, jobId);
  expect(reported.application).toMatchObject({
    state: "submitted",
    disposition: null,
    error: null,
  });
  // The confirmation also took over the job's application address.
  expect(reported.job).toMatchObject({
    stage: "applied",
    apply_url: `${SITE}/o/platform-engineer-1/c/new`,
  });
  // Sent now, so it waits for a reply among the active applications.
  expect(reported.tracker).toMatchObject({
    status: "applied",
    archived_at: null,
  });
  expect(reported.tasks[0]).not.toMatchObject({ resolved_at: null });
  expect(applications.ownSendReport(app.id)).toEqual({ undoable: true });

  expect(applications.undoOwnSendReport(app.id)).toEqual({ undone: true });

  expect(picture(store, app.id, jobId)).toEqual(before);
  expect(applications.getApplication(app.id)).toMatchObject({
    state: "blocked",
    error: "This site refused Nestor's browser. Finish it in your own browser.",
    submittedAt: null,
  });
  // The report was the person's word, never a send of ours: no key, marker
  // or outcome was written for it, and none is written to take it back.
  expect(ledger(store)).toEqual(sends);
  // Undo starts nothing: the row is not in the queue and nothing claims it.
  expect(applications.claimNext()).toBeNull();
  expect(applications.ownSendReport(app.id)).toEqual({ undoable: false });
  expect(applications.undoOwnSendReport(app.id)).toEqual({
    undone: false,
    reason: "not_reported",
  });
  // The report stays on record with its correction.
  const kept = store
    .sql(
      "SELECT outcome_id, undone_at, report_json, correction_json FROM application_own_send_reports WHERE application_id = ?",
    )
    .all(app.id) as {
    outcome_id: string;
    undone_at: number | null;
    report_json: string;
    correction_json: string;
  }[];
  expect(kept).toHaveLength(1);
  expect(kept[0]!.undone_at).not.toBeNull();
  expect(
    SubmissionOutcomeRecordSchema.parse(JSON.parse(kept[0]!.report_json)),
  ).toMatchObject({ id: kept[0]!.outcome_id, outcome: "submitted" });
  expect(
    SubmissionOutcomeRecordSchema.parse(JSON.parse(kept[0]!.correction_json)),
  ).toMatchObject({
    id: `${kept[0]!.outcome_id}_undone`,
    outcome: "not_submitted",
    evidence: [
      {
        kind: "operator_confirmation",
        summary: OWN_SEND_REPORT_UNDONE_SUMMARY,
      },
    ],
  });
});

it("does not arm an access recheck that was waiting when the report was made", () => {
  const { store, applications, app, jobId } = running();
  applications.needsYou.request({
    applicationId: app.id,
    attempt: app.attempt,
    fieldKey: "sign_in",
    key: "sign_in",
    kind: "sign_in",
    scope: { siteOrigin: SITE },
    prompt: "Sign in to continue.",
    input: "text",
    options: [],
  });
  applications.block(app.id, app.attempt, "The site asked for a sign-in.");
  expect(applications.retryAccessForPerson(app.id, app.attempt)).toBe(true);
  const armed = picture(store, app.id, jobId);
  expect(armed.details).toMatchObject({ access_recheck: 2 });

  applications.reportSendByPerson(app.id, ownSend(app));
  expect(applications.undoOwnSendReport(app.id)).toEqual({ undone: true });

  const back = picture(store, app.id, jobId);
  expect(back.details).toEqual({ ...armed.details!, access_recheck: 0 });
  expect({ ...back, details: null }).toEqual({ ...armed, details: null });
  expect(applications.claimNext()).toBeNull();
});

it("puts a Skipped application back with its skip and its reason, over later tracker edits", () => {
  const { store, applications, app, jobId } = running();
  applications.skip(
    app.id,
    app.attempt,
    "Your saved rule skips roles that need a US work permit.",
  );
  const before = picture(store, app.id, jobId);
  expect(applications.getApplication(app.id)?.state).toBe("skipped");
  expect(before.tracker).toMatchObject({ status: "not_sent" });

  expect(applications.reportSendByPerson(app.id, ownSend(app))).toBe(true);
  expect(applications.getApplication(app.id)?.state).toBe("submitted");
  // Filed away as withdrawn afterwards: both rest on the report.
  store
    .sql(
      `UPDATE tracker SET status = 'withdrawn', status_source = 'manual',
        status_at = ?, manual_status_at = ?, archived_at = ? WHERE job_id = ?`,
    )
    .run(Date.parse(at(30)), Date.parse(at(30)), Date.parse(at(31)), jobId);
  expect(applications.undoOwnSendReport(app.id)).toEqual({ undone: true });

  expect(picture(store, app.id, jobId)).toEqual(before);
  expect(applications.getApplication(app.id)).toMatchObject({
    state: "skipped",
    error: "Your saved rule skips roles that need a US work permit.",
  });
  expect(applications.claimNext()).toBeNull();
});

it("leaves a used send key used: Could not apply comes back with the send it already made", () => {
  const { store, applications, app, jobId } = running();
  applications.finishPreparation({
    id: app.id,
    attempt: app.attempt,
    state: "failed",
    error: "The site refused the application.",
  });
  const refused = ledgerSend(store, app, "not_submitted");
  const before = picture(store, app.id, jobId);
  const sends = ledger(store);
  expect(applications.getSubmissionReceipt(app.id)?.id).toBe(refused.id);

  // The service words the report with the earlier send's own lineage.
  expect(applications.reportSendByPerson(app.id, ownSend(app, refused))).toBe(
    true,
  );
  expect(ledger(store)).toEqual(sends);
  expect(applications.undoOwnSendReport(app.id)).toEqual({ undone: true });

  expect(picture(store, app.id, jobId)).toEqual(before);
  expect(applications.getApplication(app.id)).toMatchObject({
    state: "failed",
    error: "The site refused the application.",
  });
  expect(applications.getSubmissionReceipt(app.id)?.id).toBe(refused.id);
  // Same key, same revision, same outcome: nothing freed it for another send.
  expect(ledger(store)).toEqual(sends);
  expect(applications.claimNext()).toBeNull();
});

/** One form question, asked as an application's own run asks it. */
function ask(
  run: ReturnType<typeof running>,
  question: {
    key: string;
    prompt: string;
    input?: "text" | "boolean" | "choice";
    options?: string[];
    answerScope?: "employer";
    reusePrompt?: boolean;
  },
): number {
  const { key, ...asked } = question;
  const result = run.applications.needsYou.request({
    applicationId: run.app.id,
    attempt: run.app.attempt,
    fieldKey: key,
    key,
    kind: "question",
    scope: { siteOrigin: SITE },
    input: "text",
    options: [],
    ...asked,
  });
  if (result.status !== "needs_you")
    throw new Error(`The question was not asked: ${result.status}`);
  return result.task.id;
}

it("gives a question back as an item of its own when another employer on the site has asked its version since", () => {
  const store = open();
  const alpha = running(store, 1, "Alpha Freight");
  const bravo = running(store, 2, "Bravo Logistics");
  const { applications } = alpha;
  const workedHere = (run: typeof alpha) =>
    ask(run, {
      key: "worked_here_before",
      prompt: `Have you worked at ${run.company} before?`,
      input: "boolean",
      options: ["Yes", "No"],
      answerScope: "employer",
    });
  const alphaItem = workedHere(alpha);
  couldNotApply(alpha);
  const before = picture(store, alpha.app.id, alpha.jobId);

  applications.reportSendByPerson(alpha.app.id, ownSend(alpha.app));
  // While Alpha stands as sent, Bravo's form asks its own version of the
  // question under the same key on the same site.
  const bravoItem = workedHere(bravo);
  couldNotApply(bravo);
  expect(bravoItem).not.toBe(alphaItem);

  expect(applications.undoOwnSendReport(alpha.app.id)).toEqual({
    undone: true,
  });

  // Alpha waits on its own question again, and Bravo's is still only Bravo's.
  expect(items(store, alpha.app.id)).toMatchObject([
    {
      id: alphaItem,
      prompt: "Have you worked at Alpha Freight before?",
      resolved_at: null,
      answer: null,
    },
  ]);
  expect(items(store, bravo.app.id)).toMatchObject([
    {
      id: bravoItem,
      prompt: "Have you worked at Bravo Logistics before?",
      resolved_at: null,
    },
  ]);
  expect(openQuestions(store)).toBe(2);
  expect({
    ...picture(store, alpha.app.id, alpha.jobId),
    counts: null,
  }).toEqual({ ...before, counts: null });

  // An answer about Bravo continues Bravo alone.
  expect(
    applications.needsYou.answer({
      id: bravoItem,
      answer: "No",
      remember: false,
    }),
  ).toEqual({ resolved: true, queued: 1 });
  expect(stateOf(store, bravo.app.id)).toBe("queued");
  expect(stateOf(store, alpha.app.id)).toBe("failed");
  expect(items(store, alpha.app.id)).toMatchObject([
    { id: alphaItem, resolved_at: null, answer: null },
  ]);
  // And Alpha's own answer continues Alpha.
  expect(
    applications.needsYou.answer({
      id: alphaItem,
      answer: "Yes",
      remember: false,
    }),
  ).toEqual({ resolved: true, queued: 1 });
  expect(stateOf(store, alpha.app.id)).toBe("queued");
});

it("never joins a namesake: another company of the same name keeps its own item, and so does this one", () => {
  const store = open();
  // Two different companies called Acme on one recruitment site, each under
  // its own part of it, and a third employer.
  const acme = running(store, 1, "Acme", "acme-freight");
  const bravo = running(store, 2, "Bravo Logistics", "bravo-logistics");
  const namesake = running(store, 3, "Acme", "acme-bakery");
  const { applications } = acme;
  const notice = {
    key: "notice_period",
    prompt: "What is your notice period?",
  };
  const acmeItem = ask(acme, notice);
  couldNotApply(acme);

  applications.reportSendByPerson(
    acme.app.id,
    ownSend(acme.app, undefined, 1, "acme-freight"),
  );
  // Meanwhile the key goes to Bravo, and the name's own key to the namesake.
  const bravoItem = ask(bravo, notice);
  couldNotApply(bravo);
  const namesakeItem = ask(namesake, notice);
  couldNotApply(namesake);
  expect(new Set([acmeItem, bravoItem, namesakeItem]).size).toBe(3);

  expect(applications.undoOwnSendReport(acme.app.id)).toEqual({
    undone: true,
  });

  expect(items(store, acme.app.id)).toMatchObject([
    { id: acmeItem, resolved_at: null, answer: null },
  ]);
  expect(items(store, bravo.app.id)).toMatchObject([
    { id: bravoItem, resolved_at: null },
  ]);
  expect(items(store, namesake.app.id)).toMatchObject([
    { id: namesakeItem, resolved_at: null },
  ]);
  expect(openQuestions(store)).toBe(3);
  // With the key and the name's key both taken, it is this application's own.
  expect(items(store, acme.app.id)[0]!.answer_key).toMatch(
    new RegExp(`^notice_period:emp:[0-9a-f]+:app:${acme.app.id}$`, "u"),
  );
  expect(
    applications.needsYou.answer({
      id: namesakeItem,
      answer: "One month",
      remember: false,
    }),
  ).toEqual({ resolved: true, queued: 1 });
  expect(stateOf(store, acme.app.id)).toBe("failed");
});

it("joins the open item when another role at the same employer has asked the same thing since, keeping its own wording", () => {
  const store = open();
  const first = running(store, 1, "Replica");
  const second = running(store, 2, "Replica");
  const { applications } = first;
  const firstItem = ask(first, {
    key: "notice_period",
    prompt: "What is your notice period?",
  });
  couldNotApply(first);
  const before = picture(store, first.app.id, first.jobId);
  expect(before.tasks).toMatchObject([{ resolved_at: null }]);

  applications.reportSendByPerson(first.app.id, ownSend(first.app));
  expect(items(store, first.app.id)[0]!.resolved_at).not.toBeNull();
  // The employer's other role asks the same thing meanwhile.
  const openItem = ask(second, {
    key: "notice_period",
    prompt: "How much notice do you have to give?",
  });
  expect(openItem).not.toBe(firstItem);

  expect(applications.undoOwnSendReport(first.app.id)).toEqual({
    undone: true,
  });

  const after = picture(store, first.app.id, first.jobId);
  expect(after.tasks).toEqual([
    {
      id: openItem,
      resolved_at: null,
      answer: null,
      field_key: "notice_period",
    },
  ]);
  expect({ ...after, tasks: [], counts: null }).toEqual({
    ...before,
    tasks: [],
    counts: null,
  });
  expect(items(store, first.app.id)).toMatchObject([
    { own_prompt: "What is your notice period?" },
  ]);
  // One open question, not two, and one answer continues both roles.
  expect(openQuestions(store)).toBe(1);
  couldNotApply(second);
  expect(
    applications.needsYou.answer({
      id: openItem,
      answer: "One month",
      remember: false,
    }),
  ).toEqual({ resolved: true, queued: 2 });
});

it("gives a question back as an item of its own when its key now asks for another kind of answer", () => {
  const store = open();
  const first = running(store, 1, "Replica");
  const second = running(store, 2, "Replica");
  const { applications } = first;
  const typed = ask(first, {
    key: "notice_period",
    prompt: "What is your notice period?",
  });
  couldNotApply(first);

  applications.reportSendByPerson(first.app.id, ownSend(first.app));
  const picked = ask(second, {
    key: "notice_period",
    prompt: "What is your notice period?",
    input: "choice",
    options: ["One month", "Three months"],
  });
  couldNotApply(second);

  expect(applications.undoOwnSendReport(first.app.id)).toEqual({
    undone: true,
  });

  // A typed answer and a picked one are two items: neither fits the other.
  expect(items(store, first.app.id)).toMatchObject([
    { id: typed, resolved_at: null, answer: null },
  ]);
  expect(items(store, second.app.id)).toMatchObject([
    { id: picked, resolved_at: null },
  ]);
  expect(openQuestions(store)).toBe(2);
  expect(
    applications.needsYou.answer({
      id: picked,
      answer: "Three months",
      remember: false,
    }),
  ).toEqual({ resolved: true, queued: 1 });
  expect(stateOf(store, first.app.id)).toBe("failed");
});

it("joins a typed Yes/No question as native choices, which then take both", () => {
  const store = open();
  const first = running(store, 1, "Replica");
  const second = running(store, 2, "Replica");
  const { applications } = first;
  const visa = {
    key: "needs_visa",
    prompt: "Will you need a visa to work here?",
    reusePrompt: true,
  };
  ask(first, { ...visa, input: "boolean", options: ["Yes", "No"] });
  couldNotApply(first);

  applications.reportSendByPerson(first.app.id, ownSend(first.app));
  const openItem = ask(second, visa);

  expect(applications.undoOwnSendReport(first.app.id)).toEqual({
    undone: true,
  });

  expect(items(store, first.app.id)).toMatchObject([
    { id: openItem, resolved_at: null },
  ]);
  expect(openQuestions(store)).toBe(1);
  // The first form's own Yes/No choice is never downgraded to free text.
  expect(
    store
      .sql("SELECT input, options_json FROM needs_you WHERE id = ?")
      .get(openItem),
  ).toEqual({ input: "boolean", options_json: '["Yes","No"]' });
});

it("opens a shared question again when a later report was the one that closed it", () => {
  const store = open();
  const first = running(store, 1, "Replica");
  const second = running(store, 2, "Replica");
  const { applications } = first;
  const notice = {
    key: "notice_period",
    prompt: "What is your notice period?",
  };
  const item = ask(first, notice);
  expect(ask(second, notice)).toBe(item);
  couldNotApply(first);
  couldNotApply(second);
  const before = picture(store, first.app.id, first.jobId);

  // The first report closes nothing: the second application still waits.
  applications.reportSendByPerson(first.app.id, ownSend(first.app));
  expect(items(store, first.app.id)).toMatchObject([
    { id: item, resolved_at: null },
  ]);
  // The second report closes the question, and only it saw that happen.
  applications.reportSendByPerson(
    second.app.id,
    ownSend(second.app, undefined, 2),
  );
  expect(items(store, first.app.id)[0]!.resolved_at).not.toBeNull();

  expect(applications.undoOwnSendReport(first.app.id)).toEqual({
    undone: true,
  });

  // Could not apply again, with its question open again.
  expect(stateOf(store, first.app.id)).toBe("failed");
  expect({
    ...picture(store, first.app.id, first.jobId),
    counts: null,
  }).toEqual({ ...before, counts: null });
  expect(items(store, first.app.id)).toMatchObject([
    { id: item, resolved_at: null, answer: null },
  ]);
  expect(openQuestions(store)).toBe(1);
  // The second application still stands as sent: an answer continues the
  // first alone.
  expect(
    applications.needsYou.answer({
      id: item,
      answer: "One month",
      remember: false,
    }),
  ).toEqual({ resolved: true, queued: 1 });
  expect(stateOf(store, first.app.id)).toBe("queued");
  expect(stateOf(store, second.app.id)).toBe("submitted");
});

it("keeps the person's answer when the shared question was answered while the report stood", () => {
  const store = open();
  const first = running(store, 1, "Replica");
  const second = running(store, 2, "Replica");
  const { applications } = first;
  const notice = {
    key: "notice_period",
    prompt: "What is your notice period?",
  };
  const item = ask(first, notice);
  expect(ask(second, notice)).toBe(item);
  couldNotApply(first);
  couldNotApply(second);

  applications.reportSendByPerson(first.app.id, ownSend(first.app));
  // Answered for the application that still waited on it.
  expect(
    applications.needsYou.answer({
      id: item,
      answer: "One month",
      remember: false,
    }),
  ).toEqual({ resolved: true, queued: 1 });

  expect(applications.undoOwnSendReport(first.app.id)).toEqual({
    undone: true,
  });

  // Could not apply again, with the answer it will use: nothing is asked
  // twice, and Undo itself starts nothing.
  expect(stateOf(store, first.app.id)).toBe("failed");
  expect(items(store, first.app.id)).toMatchObject([
    { id: item, answer: "One month" },
  ]);
  expect(items(store, first.app.id)[0]!.resolved_at).not.toBeNull();
  expect(openQuestions(store)).toBe(0);
});

it("opens no question for a Stopped application that nothing else waits on", () => {
  const store = open();
  const first = running(store, 1, "Replica");
  const second = running(store, 2, "Replica");
  const { applications } = first;
  const notice = {
    key: "notice_period",
    prompt: "What is your notice period?",
  };
  const item = ask(first, notice);
  expect(ask(second, notice)).toBe(item);
  // Stopped applications wait on nothing: the question stays open for the
  // second application only.
  applications.stop(first.app.id, "You stopped Apply on this application.");
  couldNotApply(second);
  expect(openQuestions(store)).toBe(1);

  applications.reportSendByPerson(first.app.id, ownSend(first.app));
  applications.reportSendByPerson(
    second.app.id,
    ownSend(second.app, undefined, 2),
  );
  expect(openQuestions(store)).toBe(0);

  expect(applications.undoOwnSendReport(first.app.id)).toEqual({
    undone: true,
  });

  expect(stateOf(store, first.app.id)).toBe("stopped");
  expect(openQuestions(store)).toBe(0);
});

it("still takes back a report kept by the build that named only the items the report closed", () => {
  const run = running();
  const { store, applications, app, jobId } = run;
  const item = ask(run, {
    key: "notice_period",
    prompt: "What is your notice period?",
  });
  couldNotApply(run);
  const before = picture(store, app.id, jobId);

  applications.reportSendByPerson(app.id, ownSend(app));
  const kept = store
    .sql(
      "SELECT id, before_json FROM application_own_send_reports WHERE application_id = ?",
    )
    .get(app.id) as { id: number; before_json: string };
  const { openFields, ...saved } = JSON.parse(kept.before_json) as {
    openFields: string[];
  };
  expect(openFields).toEqual(["notice_period"]);
  store
    .sql("UPDATE application_own_send_reports SET before_json = ? WHERE id = ?")
    .run(
      JSON.stringify({
        ...saved,
        resolvedTasks: [{ id: item, resolvedAt: 1 }],
      }),
      kept.id,
    );

  expect(applications.undoOwnSendReport(app.id)).toEqual({ undone: true });

  expect(picture(store, app.id, jobId)).toEqual(before);
});

it("keeps a job that already stood in Applied there", () => {
  const { store, applications, app, jobId } = running();
  applications.stop(app.id, "You stopped Apply on this application.");
  // An unsent row on a job the person tracks as applied elsewhere.
  store.setStage([jobId], "applied");
  const before = picture(store, app.id, jobId);
  expect(before.job).toMatchObject({ stage: "applied" });

  applications.reportSendByPerson(app.id, ownSend(app));
  expect(applications.undoOwnSendReport(app.id)).toEqual({ undone: true });

  expect(picture(store, app.id, jobId)).toEqual(before);
});

it("keeps a send of ours that is still unconfirmed on its own checking: no Undo of that", () => {
  const { store, applications, app } = running();
  applications.finishPreparation({
    id: app.id,
    attempt: app.attempt,
    state: "failed",
    error: "The page closed after Send.",
  });
  const uncertain = ledgerSend(store, app, "outcome_uncertain");

  expect(applications.reportSendByPerson(app.id, ownSend(app, uncertain))).toBe(
    true,
  );

  expect(applications.getApplication(app.id)?.state).toBe("submitted");
  expect(applications.ownSendReport(app.id)).toEqual({ undoable: false });
  expect(applications.undoOwnSendReport(app.id)).toEqual({
    undone: false,
    reason: "not_reported",
  });
  expect(applications.getApplication(app.id)?.state).toBe("submitted");
});

it("is not offered once the employer has replied, and changes nothing", () => {
  const { store, applications, app, jobId } = running();
  applications.stop(app.id, "You stopped Apply on this application.");
  applications.reportSendByPerson(app.id, ownSend(app));
  expect(applications.ownSendReport(app.id)).toEqual({ undoable: true });

  store
    .sql(
      "UPDATE tracker SET status = 'replied', status_at = ? WHERE job_id = ?",
    )
    .run(Date.parse(at(20)), jobId);
  const replied = picture(store, app.id, jobId);

  expect(applications.ownSendReport(app.id)).toEqual({ undoable: false });
  expect(applications.undoOwnSendReport(app.id)).toEqual({
    undone: false,
    reason: "employer_replied",
  });
  expect(picture(store, app.id, jobId)).toEqual(replied);

  // A reply logged without a status change counts the same, however the
  // message itself is dated.
  store
    .sql("UPDATE tracker SET status = 'applied' WHERE job_id = ?")
    .run(jobId);
  expect(applications.ownSendReport(app.id)).toEqual({ undoable: true });
  store
    .sql(
      "INSERT INTO tracker_events (job_id, kind, at, title) VALUES (?, 'reply', ?, 'They wrote back')",
    )
    .run(jobId, Date.parse(at(1)));
  expect(applications.undoOwnSendReport(app.id)).toEqual({
    undone: false,
    reason: "employer_replied",
  });
  expect(applications.getApplication(app.id)?.state).toBe("submitted");
});

it("is not offered once the mailbox check found the employer's receipt", () => {
  const { store, applications, app } = running();
  applications.stop(app.id, "You stopped Apply on this application.");
  applications.reportSendByPerson(app.id, ownSend(app));
  store
    .sql(
      `INSERT INTO application_mailbox_receipts (application_id, attempt, send_no, result, received_at, checked_at)
        VALUES (?, ?, 0, 'receipt_observed', ?, ?)`,
    )
    .run(app.id, app.attempt, Date.parse(at(15)), Date.parse(at(16)));
  // A receipt of an earlier send says nothing about this report.
  expect(applications.ownSendReport(app.id)).toEqual({ undoable: true });
  store
    .sql(
      "UPDATE application_mailbox_receipts SET send_no = 1 WHERE application_id = ?",
    )
    .run(app.id);

  expect(applications.ownSendReport(app.id)).toEqual({ undoable: false });
  expect(applications.undoOwnSendReport(app.id)).toEqual({
    undone: false,
    reason: "employer_replied",
  });
  expect(applications.getApplication(app.id)?.state).toBe("submitted");
});

it("gives a draft that still waited to be rewritten its wait back", () => {
  const run = running();
  const { store, applications, app, jobId } = run;
  couldNotApply(run);
  // The person changed their profile, so this draft is out of date and
  // queued to be written again.
  store
    .sql(
      "UPDATE resumes SET level = 'tailored', state = 'queued', draft_json = '{}', updated_at = 77 WHERE job_id = ?",
    )
    .run(jobId);
  const resume = () =>
    store
      .sql("SELECT state, updated_at FROM resumes WHERE job_id = ?")
      .get(jobId);
  const applyTakes = () => [...createResumeStore(store).applyReadyIds([jobId])];
  expect(applyTakes()).toEqual([]);

  applications.reportSendByPerson(app.id, ownSend(app));
  // A sent job needs no rewrite.
  expect(resume()).toMatchObject({ state: "ready" });
  expect(applications.undoOwnSendReport(app.id)).toEqual({ undone: true });
  expect(resume()).toMatchObject({ state: "queued", updated_at: 77 });
  expect(applyTakes()).toEqual([]);

  // One written since the report is current, and stands.
  applications.reportSendByPerson(app.id, ownSend(app));
  store
    .sql(
      `UPDATE resumes SET draft_json = '{"rewritten":true}', updated_at = 99 WHERE job_id = ?`,
    )
    .run(jobId);
  expect(applications.undoOwnSendReport(app.id)).toEqual({ undone: true });
  expect(resume()).toMatchObject({ state: "ready", updated_at: 99 });
});

/** A job whose application failed, with a written draft of its own. */
function failedWithDraft(cells: string) {
  const run = running();
  couldNotApply(run);
  const { store, applications, app, jobId } = run;
  store
    .sql(
      `UPDATE resumes SET level = 'tailored', draft_json = '{}', ${cells} WHERE job_id = ?`,
    )
    .run(jobId);
  return {
    ...run,
    report: () => applications.reportSendByPerson(app.id, ownSend(app)),
    /** What the site or the person said since, and where that leaves it. */
    become: (state: string, outcome = "outcome_uncertain") =>
      store
        .sql(
          `UPDATE applications SET state = ?, submitted_at = NULL,
            submission_outcome_json = json_set(submission_outcome_json, '$.outcome', ?)
          WHERE id = ?`,
        )
        .run(state, outcome, app.id),
    stage: () =>
      (
        store.sql("SELECT stage FROM jobs WHERE id = ?").get(jobId) as {
          stage: string;
        }
      ).stage,
    resume: () =>
      store
        .sql("SELECT state, approved_at FROM resumes WHERE job_id = ?")
        .get(jobId),
    applyTakes: () => [...createResumeStore(store).applyReadyIds([jobId])],
  };
}

it("has a resume that waited to be rewritten wait again once nothing was sent, not while that is open", () => {
  // Waiting for any reason: a changed level, an edited Profile, a rewrite.
  const { report, become, resume, applyTakes } = failedWithDraft(
    "state = 'queued', approved_at = NULL",
  );
  report();
  expect(resume()).toMatchObject({ state: "ready" });
  // Reopened for checking: it may well have been sent, so nothing is written.
  become("uncertain");
  expect(resume()).toMatchObject({ state: "ready" });
  // A check that could not tell leaves it where it was, and so does stopping
  // before anyone knows.
  become("submitting");
  become("uncertain");
  become("stopped");
  expect(resume()).toMatchObject({ state: "ready" });
  become("stopped", "not_submitted");
  expect(resume()).toMatchObject({ state: "queued" });
  expect(applyTakes()).toEqual([]);
});

it("keeps what was written while a reopened send was checked", () => {
  const { store, jobId, report, become, resume } = failedWithDraft(
    "state = 'queued', approved_at = NULL",
  );
  report();
  become("uncertain");
  store
    .sql(
      `UPDATE resumes SET draft_json = '{"rewritten":true}', approved_at = 60 WHERE job_id = ?`,
    )
    .run(jobId);
  become("stopped", "not_submitted");
  expect(resume()).toMatchObject({ state: "ready", approved_at: 60 });
});

it.each(["Undo", "reopened, then not sent"])(
  "has an approved resume reviewed again when an edit passed it by while it counted as sent (%s)",
  (way) => {
    const run = failedWithDraft("state = 'ready', approved_at = 50");
    const { store, applications, app, jobId, report, become, resume } = run;
    store.sql("UPDATE jobs SET stage = 'resume' WHERE id = ?").run(jobId);
    report();
    invalidateProfileResumes(store);
    // As it went out, for as long as it counts as sent.
    expect(resume()).toMatchObject({ state: "ready", approved_at: 50 });
    if (way === "Undo")
      expect(applications.undoOwnSendReport(app.id)).toEqual({ undone: true });
    else {
      become("uncertain");
      become("stopped", "not_submitted");
    }
    expect(resume()).toMatchObject({ state: "queued", approved_at: null });
    // To review, the only jobs a resume is written for.
    expect(run.stage()).toBe("shortlisted");
    expect(run.applyTakes()).toEqual([]);
  },
);

it.each([
  { own: null, kept: false },
  { own: "Platform Engineer", kept: true },
])(
  "keeps an approval through Undo unless the edit shows on that resume (its own headline: $own)",
  ({ own, kept }) => {
    const run = failedWithDraft("state = 'ready', approved_at = 50");
    const { store, applications, app, jobId, report, resume } = run;
    store.sql("UPDATE jobs SET stage = 'resume' WHERE id = ?").run(jobId);
    store
      .sql("UPDATE resumes SET draft_json = ? WHERE job_id = ?")
      .run(JSON.stringify({ identity: own ? { headline: own } : null }), jobId);
    report();
    const headed = (headline: string) =>
      ResumeRenderProfileSchema.parse({ ...PERSON, headline });
    invalidateChangedProfileResumes(
      store,
      headed("Engineer"),
      headed("Senior Engineer"),
    );
    expect(applications.undoOwnSendReport(app.id)).toEqual({ undone: true });
    expect(resume()).toMatchObject(
      kept
        ? { state: "ready", approved_at: 50 }
        : { state: "queued", approved_at: null },
    );
    expect(run.stage()).toBe(kept ? "resume" : "shortlisted");
  },
);

it.each([{ reported: true }, { reported: false }])(
  "leaves a job Apply skipped out of bulk Apply once its resume is written again (reported sent and undone: $reported)",
  ({ reported }) => {
    const run = failedWithDraft("state = 'ready', approved_at = 50");
    const { store, applications, app, jobId, report } = run;
    const bulkTakes = () => [
      ...createResumeStore(store).bulkApplyReadyIds([jobId]),
    ];
    store
      .sql(
        "UPDATE applications SET state = 'stopped', disposition = 'skipped', updated_at = 100 WHERE id = ?",
      )
      .run(app.id);
    store
      .sql("UPDATE jobs SET stage = 'resume', stage_at = 60 WHERE id = ?")
      .run(jobId);
    expect(bulkTakes()).toEqual([]);

    if (reported) report();
    invalidateProfileResumes(store);
    if (reported)
      expect(applications.undoOwnSendReport(app.id)).toEqual({ undone: true });
    expect(run.stage()).toBe("shortlisted");
    // Only the person picks a skipped job again, never an edit to the Profile.
    store
      .sql(
        `UPDATE resumes SET state = 'ready', draft_json = '{"rewritten":true}' WHERE job_id = ?`,
      )
      .run(jobId);
    expect(bulkTakes()).toEqual([]);
  },
);

it("knows on upgrade which sent jobs' resumes were out of date already", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "nestor-own-send-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "job-finder.sqlite");
  const before = open(file);
  const jobIds = [1, 2].map((n) => {
    const run = running(before, n);
    couldNotApply(run);
    run.applications.reportSendByPerson(run.app.id, ownSend(run.app));
    return run.jobId;
  });
  before
    .sql(
      `UPDATE resumes SET level = 'tailored', approved_at = NULL,
        draft_json = CASE job_id WHEN ? THEN '{"staleReason":"Profile details changed."}' ELSE '{}' END`,
    )
    .run(jobIds[0]!);
  // As the build before this one left the file.
  before.db
    .exec(`DROP TRIGGER tracker_on_submit; DROP TRIGGER resumes_once_unsent;
    DROP TRIGGER resumes_written_anew;
    ALTER TABLE resumes DROP COLUMN rewrite_if_unsent;`);
  before.close();

  const marked = open(file)
    .sql("SELECT job_id FROM resumes WHERE rewrite_if_unsent = 1")
    .all();
  expect(marked).toEqual([{ job_id: jobIds[0] }]);
});

it("stands aside once the row has moved on from the report", () => {
  const { store, applications, app } = running();
  applications.stop(app.id, "You stopped Apply on this application.");
  const report = ownSend(app);
  applications.reportSendByPerson(app.id, report);

  // Reopened for checking: the row now holds a later record of the send.
  const reopened = SubmissionOutcomeRecordSchema.parse({
    ...report,
    id: `${report.id}_reopened`,
    outcome: "outcome_uncertain",
    verifiedAt: null,
    retry: { eligible: false, blockReason: "outcome_uncertain" },
  });
  store
    .sql(
      `UPDATE applications SET state = 'uncertain', submitted_at = NULL,
        submission_outcome_id = ?, submission_outcome_json = ? WHERE id = ?`,
    )
    .run(reopened.id, JSON.stringify(reopened), app.id);

  expect(applications.ownSendReport(app.id)).toEqual({ undoable: false });
  expect(applications.undoOwnSendReport(app.id)).toEqual({
    undone: false,
    reason: "moved_on",
  });
  expect(applications.getApplication(app.id)?.state).toBe("uncertain");
});

it("keeps no Undo for a row Apply was still working on", () => {
  const { applications, app } = running();
  // Still running: taking the report back would hand the row to Apply again.
  expect(applications.reportSendByPerson(app.id, ownSend(app))).toBe(true);

  expect(applications.getApplication(app.id)?.state).toBe("submitted");
  expect(applications.ownSendReport(app.id)).toEqual({ undoable: false });
  expect(applications.undoOwnSendReport(app.id)).toEqual({
    undone: false,
    reason: "not_reported",
  });
});

it("can still be taken back after the app restarts", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "nestor-own-send-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "job-finder.sqlite");
  const first = running(open(file));
  first.applications.stop(
    first.app.id,
    "You stopped Apply on this application.",
  );
  const before = picture(first.store, first.app.id, first.jobId);
  first.applications.reportSendByPerson(first.app.id, ownSend(first.app));
  first.store.close();

  const store = open(file);
  const applications = createApplicationStore(store);
  expect(applications.ownSendReport(first.app.id)).toEqual({ undoable: true });
  expect(applications.undoOwnSendReport(first.app.id)).toEqual({
    undone: true,
  });
  expect(picture(store, first.app.id, first.jobId)).toEqual(before);
});
