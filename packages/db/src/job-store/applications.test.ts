import reviewFixture from "./stored-json/application-review-card.full.json";
import {
  ApplicationListPageSchema,
  ApplyExecutionResultSchema,
  eligibilityConflictConfirmKey,
  JobFilterSchema,
  SubmissionOutcomeRecordSchema,
} from "@nestor/contracts";
import meanings from "../../../../apps/desktop/test-fixtures/job-finder/apply-replays/saved-question-meanings.json";
import type {
  ApplicationResumeArtifact,
  FitCompanyApplicationHistory,
  FoundJob,
  JobChange,
  RequestNeedsYouInput,
} from "@nestor/contracts";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { StatementSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createApplicationStore,
  createSavedAnswersStore,
  readFitCompanyApplicationHistory,
  readSameUrlSendLedgerMatches,
  readSavedApplicationAnswers,
  readSavedCountryOptionFallbacks,
  readSavedFitAnswers,
} from "./applications";
import {
  approveOriginalResumesForTests,
  createJobFinderRepository,
  createPreferencesStore,
  createProfileStore,
  createResumeStore,
  createSendGuards,
  openJobStore,
  resetJobStore,
  type JobStore,
} from "./job-store";

const stores: JobStore[] = [];
const folders: string[] = [];

it("counts recent outcomes once per normalized employer using the same rolling window as Apply", () => {
  const { jobs, applications } = open();
  const ids = add(jobs, 6);
  applications.applyJobs({ selection: { ids } });
  const now = Date.now();
  const week = 7 * 24 * 60 * 60 * 1000;
  for (const [i, id] of ids.entries()) {
    jobs.sql("UPDATE jobs SET company=? WHERE id=?").run(i % 2 ? "ACME" : "Acme", id);
    jobs.sql("UPDATE applications SET state=?, updated_at=?, submitted_at=? WHERE job_id=?").run(
      i === 5 ? "queued" : i % 2 ? "uncertain" : "submitted",
      i === 3 ? now - week - 1 : now - week,
      i === 4 ? now - week - 1 : i === 0 ? now : null,
      id,
    );
  }
  const counts = applications.recentEmployerOutcomes(now);
  expect(counts.size).toBe(1);
  const [both] = counts.values();
  expect(both).toEqual({ submittedCount: 2, totalCount: 3 });
  expect(applications.countEmployerApplicationsInWindow("Acme", week, { now })).toMatchObject(both!);
});

it("stores the model's closed-posting outcome and retires the job out of shortlisted into hidden closed_listing", () => {
  const { jobs, applications } = open();
  const [jobId] = add(jobs, 1);
  jobs.setStage([jobId!], "shortlisted");
  expect(jobs.getJob(jobId!)?.stage).toBe("shortlisted");
  applications.applyJobs({ selection: { ids: [jobId!] } });
  const row = applications.claimNext()!;
  expect(
    applications.finishPreparation({
      id: row.id,
      attempt: row.attempt,
      state: "closed",
      error: "The employer says applications are closed.",
    }),
  ).toBe(true);
  expect(applications.getApplication(row.id)?.state).toBe("closed");
  expect(applications.listApplications({ state: "closed" }).rows).toHaveLength(
    1,
  );
  expect(applications.listApplications({ state: "failed" }).rows).toHaveLength(
    0,
  );
  expect(applications.stateCounts()).toMatchObject({ closed: 1 });
  expect(applications.listWorkInState("closed")).toHaveLength(1);
  expect(jobs.getJob(jobId!)).toMatchObject({
    stage: "hidden",
    stageNote: "Closed: this vacancy is no longer accepting applications.",
  });
  expect(
    jobs.sql("SELECT hide_owner FROM jobs WHERE id = ?").get(jobId!),
  ).toEqual({ hide_owner: "closed_listing" });
});

it("projects empty ready reviews without returning form contents or changing application state", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 1) } });
  const { id, attempt } = applications.claimNext()!;
  applications.finishPreparation({ id, attempt, state: "ready" });
  const summary = () =>
    ApplicationListPageSchema.parse(
      applications.listApplications({ state: "ready" }),
    ).rows[0]!;
  expect(summary().unfilledReady).toBeUndefined();
  jobs.sql("UPDATE applications SET error='Review note' WHERE id=?").run(id);
  expect(summary().unfilledReady).toBe(true);
  jobs
    .sql(
      `INSERT INTO application_details
       (application_id,attempt,resume_artifact_json,profile_digest,execution_json,review_json)
       VALUES (?,?,'{}','','{"summary":"Review","detail":"Note"}','{}')`,
    )
    .run(id, attempt);
  jobs.sql("UPDATE applications SET error=NULL WHERE id=?").run(id);
  expect(summary()).toMatchObject({ state: "ready", unfilledReady: true });
  expect(applications.getApplication(id)?.state).toBe("ready");
  const review = jobs.sql(
    "UPDATE application_details SET review_json=? WHERE application_id=?",
  );
  for (const card of [
    { answers: reviewFixture.answers },
    { attachments: reviewFixture.attachments },
    { letter: { text: "Letter" } },
    { intermediateSaved: true },
  ]) {
    review.run(JSON.stringify(card), id);
    expect(summary()).toEqual(applications.getApplication(id));
  }
  review.run("{}", id);
  jobs
    .sql("UPDATE applications SET submission_outcome_json='{}' WHERE id=?")
    .run(id);
  expect(summary().unfilledReady).toBeUndefined();
});

it("the person's Send claims a Ready form once, keeps the send mark across a restart and clears it when the run ends", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 1) } });
  const row = applications.claimNext()!;
  applications.finishPreparation({
    id: row.id,
    attempt: row.attempt,
    state: "ready",
  });
  expect(applications.isPersonSend(row.id)).toBe(false);
  const sending = applications.claimPersonSend(row.id, row.attempt, null)!;
  expect(sending).toMatchObject({ state: "running", attempt: row.attempt + 1 });
  expect(applications.isPersonSend(row.id)).toBe(true);
  // A second press while it runs starts nothing.
  expect(applications.claimPersonSend(row.id, row.attempt, null)).toBeNull();
  expect(
    applications.claimPersonSend(row.id, sending.attempt, null),
  ).toBeNull();
  // A restart requeues the run; it is still the person's send.
  applications.recoverPreparation();
  expect(applications.isPersonSend(row.id)).toBe(true);
  const resumed = applications.claimNext()!;
  expect(applications.isPersonSend(row.id)).toBe(true);
  applications.finishPreparation({
    id: row.id,
    attempt: resumed.attempt,
    state: "ready",
  });
  expect(applications.isPersonSend(row.id)).toBe(false);
  // A sidebar call ID starts one send; the same call ID never starts another.
  const sidebar = applications.claimPersonSend(
    row.id,
    resumed.attempt,
    "call-1",
  )!;
  expect(sidebar).toMatchObject({ state: "running" });
  applications.finishPreparation({
    id: row.id,
    attempt: sidebar.attempt,
    state: "ready",
  });
  expect(
    applications.claimPersonSend(row.id, sidebar.attempt, "call-1"),
  ).toBeNull();
  expect(
    applications.claimPersonSend(row.id, sidebar.attempt, "call-2"),
  ).toMatchObject({ state: "running" });
});

it("an exact answer key wins before normalized-wording alternatives", () => {
  const { applications } = open();
  const memory = applications.needsYou;
  memory.remember({
    key: "exact",
    prompt: "Earlier wording",
    answer: "The exact stored answer",
    input: "text",
    scope: {},
    options: [],
  });
  memory.remember({
    key: "alternative",
    prompt: "Current wording",
    answer: "Another answer",
    input: "text",
    scope: {},
    options: [],
  });
  expect(
    memory.answersForQuestions(
      1,
      [{ key: "exact", prompt: "Current wording", reusePrompt: true }],
      "https://replica.test",
    )[0]?.answer,
  ).toBe("The exact stored answer");
});

it("a refill that reaches Ready closes the earlier attempt's unasked handover", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 1) } });
  const row = applications.claimNext()!;
  const handover = applications.needsYou.request(
    {
      applicationId: row.id,
      attempt: row.attempt,
      fieldKey: "step_handover",
      kind: "question",
      key: "step_handover",
      scope: {},
      prompt: 'Press "Use essential only" on the site, then continue',
      input: "text",
      options: [],
    },
    { reuseAnswers: false },
  );
  if (handover.status !== "needs_you") throw new Error("Expected a handover");
  expect(applications.forJobs([row.jobId])[0]?.state).toBe("needs_you");
  // Open lost the page: the refill gets past it without asking again.
  expect(applications.reprepareForReview(row.id, row.attempt)).toBe(true);
  const refill = applications.claimNext()!;
  expect(refill.attempt).toBe(row.attempt + 1);
  applications.finishPreparation({
    id: row.id,
    attempt: refill.attempt,
    state: "ready",
  });
  expect(applications.forJobs([row.jobId])[0]?.state).toBe("ready");
  expect(applications.needsYou.list().rows).toHaveLength(0);
});

it("a refused write preserves the answered link and an open task cannot hide it after restart", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-answer-replay-"));
  folders.push(folder);
  const file = path.join(folder, "jobs.sqlite");
  const { jobs, applications } = open(file);
  applications.applyJobs({ selection: { ids: add(jobs, 1) } });
  const row = applications.claimNext()!;
  const input = {
    applicationId: row.id,
    attempt: row.attempt,
    fieldKey: "authorization",
    kind: "question" as const,
    key: "auth",
    scope: {},
    prompt: "Can you work here?",
    input: "boolean" as const,
    options: ["Yes", "No"],
  };
  const first = applications.needsYou.request(input);
  if (first.status !== "needs_you")
    throw new Error("Expected the original question");
  applications.needsYou.answer({
    id: first.task.id,
    answer: "Yes",
    remember: false,
  });
  const next = applications.claimNext()!;
  const reason = {
    kind: "page_refused" as const,
    check: "choice_retention",
    detail: "The page cleared the selected option.",
  };
  applications.needsYou.request(
    { ...input, attempt: next.attempt, askReason: reason },
    { reuseAnswers: false },
  );
  expect(
    jobs
      .sql(
        "SELECT task_id FROM application_needs_you WHERE application_id=? ORDER BY task_id",
      )
      .all(row.id),
  ).toHaveLength(2);
  expect(
    applications.needsYou.answersForQuestions(
      row.id,
      [{ key: "auth", prompt: input.prompt, reusePrompt: false }],
      "https://replica.test",
    )[0]?.answer,
  ).toBe("Yes");
  jobs.close();
  const reopened = open(file);
  expect(reopened.applications.needsYou.list().rows[0]?.askReason).toEqual(
    reason,
  );
  expect(
    reopened.applications.needsYou.answersForQuestions(
      row.id,
      [{ key: "auth", prompt: input.prompt, reusePrompt: false }],
      "https://replica.test",
    )[0]?.answer,
  ).toBe("Yes");
});

it("an unresolved local task does not suppress a saved answer and model context includes every original site", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 1) } });
  const row = applications.claimNext()!;
  applications.needsYou.request({
    applicationId: row.id,
    attempt: row.attempt,
    fieldKey: "email",
    kind: "question",
    key: "email",
    scope: {},
    prompt: "Email",
    input: "text",
    options: [],
  });
  for (const [key, siteOrigin] of [
    ["email", ""],
    ["site", "https://replica.test"],
    ["other", "https://other.test"],
  ])
    applications.needsYou.remember({
      key: key!,
      scope: { siteOrigin },
      prompt: key!,
      answer: "alex@example.test",
      input: "text",
      options: [],
    });
  // Simulate a formerly opened unresolved task coexisting with the saved row.
  jobs
    .sql(
      "UPDATE needs_you SET answer=NULL,resolved_at=NULL WHERE answer_key='email'",
    )
    .run();
  expect(
    applications.needsYou.answersForQuestions(
      row.id,
      [{ key: "email", prompt: "Email", reusePrompt: false }],
      "https://replica.test",
    )[0]?.answer,
  ).toBe("alex@example.test");
  expect(
    readSavedApplicationAnswers(jobs, undefined, "https://replica.test")
      .map((answer) => answer.question)
      .sort(),
  ).toEqual(["email", "other", "site"]);
});

it("fit reads the person's confirmed saved answers with their scope, not unconfirmed suggestions", () => {
  const { jobs, applications } = open();
  const remember = (
    key: string,
    prompt: string,
    answer: string,
    scope: { country?: string; siteOrigin?: string } = {},
    needsConfirmation = false,
  ) =>
    applications.needsYou.remember({
      key,
      prompt,
      answer,
      input: "text",
      options: [],
      scope,
      ...(needsConfirmation ? { needsConfirmation } : {}),
    });
  remember(
    "us-authorized",
    "Are you legally authorized to work in the United States?",
    "Yes",
  );
  remember(
    "sponsorship",
    "Will you now or in the future require sponsorship?",
    "No",
    { country: "US" },
  );
  remember("guess", "Do you hold a security clearance?", "Yes", {}, true);
  remember("site-referral", "How did you hear about us?", "Company Website", {
    siteOrigin: "https://boards.greenhouse.io",
  });
  const [permission, sponsorship] = readSavedApplicationAnswers(jobs);
  expect(permission?.context?.savedAt).toEqual(expect.any(Number));
  expect(readSavedFitAnswers(jobs)).toEqual([
    {
      question: "Are you legally authorized to work in the United States?",
      answer: "Yes",
      savedAt: permission?.context?.savedAt,
    },
    {
      question: "Will you now or in the future require sponsorship?",
      savedAt: sponsorship?.context?.savedAt,
      answer: "No",
      country: "US",
    },
  ]);
});

it("search reads only confirmed global country-list rules for the person's saved country", () => {
  const { jobs, applications } = open();
  const rule = {
    primary: "Kosovo",
    fallback: "Albania",
    whenNeitherOffered: "skip_application" as const,
  };
  const remember = (
    key: string,
    scope: { country?: string; siteOrigin?: string },
  ) =>
    applications.needsYou.remember({
      key,
      prompt: "Country of residence",
      answer: "Kosovo",
      input: "choice",
      options: ["Kosovo", "Albania"],
      scope,
      optionFallback: rule,
    });
  const global = remember("country-global", {});
  applications.needsYou.remember({
    key: "country-unconfirmed",
    prompt: "Country of residence",
    answer: "Kosovo",
    input: "choice",
    options: ["Kosovo", "Albania"],
    scope: {},
    optionFallback: rule,
    needsConfirmation: true,
  });
  remember("country-site", { siteOrigin: "https://synthetic.test" });
  remember("country-hiring", { country: "US" });
  expect(readSavedCountryOptionFallbacks(jobs, " Kosovo ")).toEqual([rule]);
  expect(readSavedCountryOptionFallbacks(jobs, "Canada")).toEqual([]);
  expect(readSavedCountryOptionFallbacks(jobs, null)).toEqual([]);
  applications.needsYou.saveAnswer({ id: global.id, answer: "Albania" });
  expect(readSavedCountryOptionFallbacks(jobs, "Kosovo")).toEqual([]);
});

it("an exact country-named authorization source is read even without a preselected answer kind, and conflicts hand over", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 1) } });
  const row = applications.claimNext()!,
    memory = applications.needsYou;
  const prompt = "Are you authorized to work in the UK?";
  const target = {
    key: "current-uk-question",
    prompt,
    reusePrompt: true,
    kind: "work_authorization" as const,
  };
  memory.remember({
    key: "unscoped-saved-question",
    prompt,
    answer: "No",
    input: "boolean",
    options: [],
    scope: {},
    kind: "other",
  });
  expect(
    memory
      .answersForQuestions(row.id, [target], "https://jobs.example.test")
      .map((answer) => answer.answer),
  ).toEqual(["No"]);
  expect(
    memory.answersForQuestions(
      row.id,
      [{ ...target, prompt: "Are you authorized to work in Germany?" }],
      "https://jobs.example.test",
    ),
  ).toEqual([]);
  memory.remember({
    key: "older-job-specific-question",
    prompt,
    answer: "Yes",
    input: "boolean",
    options: [],
    scope: {},
    kind: "work_authorization",
  });
  expect(
    memory.answersForQuestions(row.id, [target], "https://jobs.example.test"),
  ).toEqual([]);
});

it("revokes retired approvals before Apply even when Profile has never been constructed", () => {
  const jobs = openJobStore(":memory:");
  stores.push(jobs);
  jobs.db
    .exec(`INSERT INTO jobs(id,stage,stage_at,title,company,location,found_at,seen_at,source_label,url)
    VALUES(1,'resume',1,'Analyst','Synthetic','Berlin',1,1,'Board','https://example.test/jobs/retired');
    INSERT INTO resumes(job_id,level,state,updated_at,approved_at,pdf_path)
    VALUES(1,'tailored','ready',1,1,'C:/synthetic/approved.pdf');`);
  const applications = createApplicationStore(jobs);
  expect(applications.applyJobs({ selection: { ids: [1] } })).toMatchObject({
    queued: 0,
    unchanged: 0,
    notReady: 1,
  });
  expect(
    jobs.sql("SELECT approved_at FROM resumes WHERE job_id=1").get()
      ?.approved_at,
  ).toBeNull();
});

it("persists a saved fallback and visible skipped application across restart without requeueing", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-saved-rule-"));
  folders.push(folder);
  const file = path.join(folder, "jobs.sqlite");
  const { jobs, applications } = open(file);
  const rule = {
    primary: "Primary territory",
    fallback: "Fallback region",
    whenNeitherOffered: "skip_application" as const,
  };
  const answer = applications.needsYou.remember({
    key: "country",
    prompt: "Country of residence",
    answer: rule.primary,
    input: "text",
    options: [],
    scope: {},
    optionFallback: rule,
  });
  expect(
    applications.needsYou.answersForQuestions(
      1,
      [{ key: "country", prompt: "Country of residence", reusePrompt: true }],
      "https://replica.test",
    )[0]?.optionFallback,
  ).toEqual(rule);
  expect(readSavedApplicationAnswers(jobs)[0]?.optionFallback).toEqual(rule);
  applications.needsYou.remember({
    key: "country",
    prompt: "Country of residence",
    answer: rule.primary,
    input: "text",
    options: [],
    scope: {},
  });
  expect(applications.needsYou.savedAnswer(answer.id)?.optionFallback).toEqual(
    rule,
  );
  applications.applyJobs({ selection: { ids: add(jobs, 1) } });
  const work = applications.claimNext()!;
  expect(
    applications.skip(
      work.id,
      work.attempt,
      "Neither saved option is offered.",
    ),
  ).toBe(true);
  expect(applications.needsYou.forApplication(work.id)).toEqual([]);
  // Apply all never undoes the skip.
  const everything = {
    selection: { filter: { stage: "resume" as const }, except: [] },
  };
  expect(applications.applyJobs(everything, "autonomous_submit")).toMatchObject(
    { queued: 0, unchanged: 1 },
  );
  expect(applications.getApplication(work.id)).toMatchObject({
    state: "skipped",
    mode: work.mode,
    attempt: work.attempt,
  });
  jobs.close();
  const reopened = open(file).applications;
  expect(reopened.getApplication(work.id)).toMatchObject({
    state: "skipped",
    error: "Neither saved option is offered.",
  });
  expect(reopened.claimNext()).toBeNull();
  expect(reopened.applyJobs(everything, "autonomous_submit")).toMatchObject({
    queued: 0,
    unchanged: 1,
  });
  expect(reopened.getApplication(work.id)).toMatchObject({
    state: "skipped",
    mode: work.mode,
    attempt: work.attempt,
  });
  // Applying to that job by name is the person's own call: it comes back.
  expect(
    reopened.applyJobs(
      { selection: { ids: [work.jobId] } },
      "autonomous_submit",
    ),
  ).toMatchObject({ queued: 1, unchanged: 0 });
  expect(reopened.getApplication(work.id)).toMatchObject({
    state: "queued",
    error: null,
  });
  expect(reopened.needsYou.savedAnswer(answer.id)?.optionFallback).toEqual(
    rule,
  );
  reopened.needsYou.saveAnswer({
    id: answer.id,
    answer: rule.primary,
    optionFallback: null,
  });
  expect(reopened.needsYou.savedAnswer(answer.id)?.optionFallback).toBeNull();
});

it("a fallback rule stays bound to the answer it was saved with", () => {
  const { applications } = open();
  const rule = {
    primary: "Primary territory",
    fallback: "Fallback region",
    whenNeitherOffered: "skip_application" as const,
  };
  const remember = (answer: string, optionFallback?: typeof rule | null) =>
    applications.needsYou.remember({
      key: "country",
      prompt: "Country of residence",
      answer,
      input: "text",
      options: [],
      scope: {},
      ...(optionFallback !== undefined ? { optionFallback } : {}),
    });
  const saved = remember(rule.primary, rule);
  // Saving the same answer again without mentioning the rule keeps it.
  remember(` ${rule.primary.toUpperCase()} `);
  expect(applications.needsYou.savedAnswer(saved.id)?.optionFallback).toEqual(
    rule,
  );
  // A changed answer does not quietly become the rule's first choice.
  remember("Other region");
  expect(
    applications.needsYou.savedAnswer(saved.id)?.optionFallback,
  ).toBeNull();
  // Editing keeps or drops the rule the same way, and refuses a mismatch.
  applications.needsYou.saveAnswer({
    id: saved.id,
    answer: rule.primary,
    optionFallback: rule,
  });
  applications.needsYou.saveAnswer({ id: saved.id, answer: "Other region" });
  expect(
    applications.needsYou.savedAnswer(saved.id)?.optionFallback,
  ).toBeNull();
  expect(() =>
    applications.needsYou.saveAnswer({
      id: saved.id,
      answer: "Other region",
      optionFallback: rule,
    }),
  ).toThrow(/start with the saved answer/u);
  // A fallback that is the answer itself is no fallback.
  expect(() =>
    applications.needsYou.saveAnswer({
      id: saved.id,
      answer: rule.primary,
      optionFallback: { ...rule, fallback: ` ${rule.primary} ` },
    }),
  ).toThrow(/different choice/u);
});

it("skipping retires only this application's questions and keeps a shared question for other applications", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 2) } });
  const a = applications.claimNext()!,
    b = applications.claimNext()!;
  applications.needsYou.request(question(a.id, a.attempt));
  applications.needsYou.request(question(b.id, b.attempt));
  applications.needsYou.request({
    ...question(a.id, a.attempt),
    key: "unique-question",
    fieldKey: "unique-question",
    prompt: "Unique question",
  });
  expect(applications.needsYou.list().total).toBe(2);
  applications.skip(a.id, a.attempt, "Saved rule says to skip.");
  expect(applications.needsYou.forApplication(a.id)).toEqual([]);
  expect(applications.needsYou.list().total).toBe(1);
  expect(applications.needsYou.forApplication(b.id)).toHaveLength(1);
});

it("consolidates three open cards and queues every application from one answer after reopening the database", () => {
  const folder = mkdtempSync(
    path.join(tmpdir(), "nestor-consolidated-questions-"),
  );
  folders.push(folder);
  const file = path.join(folder, "job-store.sqlite");
  const { jobs, applications } = open(file);
  const ids = add(jobs, 3);
  applications.applyJobs({ selection: { ids } });
  const requests = [
    "Can you do a coding interview without AI?",
    "Are you comfortable live coding without AI assistance?",
    "Would you take an unassisted coding exercise?",
  ].map((prompt, index) => {
    const row = applications.claimNext()!;
    return question(row.id, row.attempt, {
      prompt,
      key: `legacy-fact-${index}`,
      fieldKey: `interview-${index}`,
      askReason: {
        kind: "no_source",
        detail: `Original form context ${index}`,
      },
      scope: { siteOrigin: `https://employer-${index}.example.test` },
      input: index === 0 ? "text" : "boolean",
      options: index === 0 ? [] : ["Yes", "No"],
    });
  });
  const memory = applications.needsYou;
  const taskIds = requests.map((request) => {
    const result = memory.request(request, { reuseAnswers: false });
    if (result.status !== "needs_you")
      throw new Error("Expected an open question.");
    return result.task.id;
  });
  expect(memory.list().total).toBe(3);
  const [existingQuestionId, ...consolidateQuestionIds] = taskIds;
  const modelDecision: RequestNeedsYouInput = {
    ...requests[0]!,
    existingQuestionId,
    consolidateQuestionIds,
    askReason: {
      kind: "no_source",
      detail: "The latest application asks for the same fact.",
    },
  };
  expect(() =>
    memory.request(
      {
        ...modelDecision,
        consolidateQuestionIds: [consolidateQuestionIds[0]!, 999_999],
      },
      { reuseAnswers: false },
    ),
  ).toThrow("is no longer open");
  expect(memory.list().total).toBe(3);
  expect(memory.request(modelDecision, { reuseAnswers: false })).toMatchObject({
    status: "needs_you",
    task: { id: existingQuestionId, input: "boolean" },
  });
  expect(memory.list().rows.map((row) => row.id)).toEqual([existingQuestionId]);
  expect(memory.details(existingQuestionId!)?.applications).toHaveLength(3);
  for (const request of requests) {
    expect(memory.openPrompt(request.applicationId, request.fieldKey)).toBe(
      request.prompt,
    );
    expect(memory.openFactQuestions(request.applicationId)).toMatchObject([
      {
        fieldKey: request.fieldKey,
        task: {
          id: existingQuestionId,
          prompt: request.prompt,
          key: request.key,
          askReason: request.askReason,
        },
      },
    ]);
  }

  const reopened = open(file).applications;
  expect(
    reopened.needsYou.answer({
      id: existingQuestionId!,
      answer: "Yes",
      remember: false,
    }),
  ).toEqual({ resolved: true, queued: 3 });
  for (const request of requests) {
    expect(reopened.getApplication(request.applicationId)?.state).toBe(
      "queued",
    );
    expect(
      reopened.needsYou.fieldAnswer(request.applicationId, request.fieldKey),
    ).toEqual({
      answer: "Yes",
      attempt: request.attempt,
      prompt: request.prompt,
    });
    expect(
      reopened.needsYou.answersForQuestions(
        request.applicationId,
        [{ key: request.key, prompt: request.prompt, reusePrompt: false }],
        request.scope?.siteOrigin ?? "",
      ),
    ).toMatchObject([{ answer: "Yes", local: true }]);
  }
});

it("leaves all open cards and links intact when a requested duplicate has an incompatible format", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 2) } });
  const [first, second] = [
    applications.claimNext()!,
    applications.claimNext()!,
  ];
  const memory = applications.needsYou;
  const survivor = memory.request(question(first.id, first.attempt));
  const duplicate = memory.request(
    question(second.id, second.attempt, {
      key: "preferred-office",
      fieldKey: "office",
      input: "choice",
      options: ["London", "Remote"],
      prompt: "Where would you prefer to work?",
    }),
  );
  if (survivor.status !== "needs_you" || duplicate.status !== "needs_you")
    throw new Error("Expected two open questions.");
  expect(() =>
    memory.request(
      question(first.id, first.attempt, {
        existingQuestionId: survivor.task.id,
        consolidateQuestionIds: [duplicate.task.id],
      }),
    ),
  ).toThrow("incompatible answer format");
  expect(memory.list().rows.map((row) => row.id)).toEqual([
    survivor.task.id,
    duplicate.task.id,
  ]);
  expect(memory.details(survivor.task.id)?.applications).toHaveLength(1);
  expect(memory.details(duplicate.task.id)?.applications).toHaveLength(1);
});

it("degradeOnConflict preserves separate incompatible cards and tolerates stale-ID consolidation races", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 4) } });
  const [first, second, third, fourth] = [
    applications.claimNext()!,
    applications.claimNext()!,
    applications.claimNext()!,
    applications.claimNext()!,
  ];
  const memory = applications.needsYou;

  // Existing open choice card + open text card (app=298 shape).
  const choiceCard = memory.request(
    question(first.id, first.attempt, {
      key: "canonical-region-choice",
      fieldKey: "region",
      input: "choice",
      options: ["EMEA", "Americas", "APAC"],
      prompt: "Which region can you work from?",
    }),
    { reuseAnswers: false },
  );
  const textCard = memory.request(
    question(second.id, second.attempt, {
      key: "canonical-location-text",
      fieldKey: "location",
      input: "text",
      options: [],
      prompt: "Where are you located?",
    }),
    { reuseAnswers: false },
  );
  if (choiceCard.status !== "needs_you" || textCard.status !== "needs_you")
    throw new Error("Expected two open cards.");

  // Grouped text item naming incompatible choice card as survivor + open text card to merge.
  const degraded = memory.request(
    question(third.id, third.attempt, {
      key: "canonical-grouped-location",
      fieldKey: "group_location",
      input: "text",
      options: [],
      prompt: "Which region and city are you located in?",
      existingQuestionId: choiceCard.task.id,
      consolidateQuestionIds: [textCard.task.id],
    }),
    { reuseAnswers: false, degradeOnConflict: true },
  );
  expect(degraded.status).toBe("needs_you");
  if (degraded.status !== "needs_you") throw new Error("Expected needs_you.");
  expect(degraded.task.id).not.toBe(choiceCard.task.id);
  expect(degraded.task.input).toBe("text");
  expect(applications.getApplication(third.id)?.state).toBe("needs_you");
  // Both pre-existing cards remain untouched and separate.
  expect(memory.details(choiceCard.task.id)?.applications).toHaveLength(1);
  expect(memory.details(textCard.task.id)?.applications).toHaveLength(1);

  // Close textCard concurrently (stale-ID race) and request consolidation referencing it + incompatible choiceCard.
  memory.answer({ id: textCard.task.id, answer: "Berlin", remember: false });
  const staleConsolidated = memory.request(
    question(fourth.id, fourth.attempt, {
      key: "canonical-fourth-location",
      fieldKey: "location_4",
      input: "text",
      options: [],
      prompt: "Which region and city are you located in?",
      existingQuestionId: degraded.task.id,
      consolidateQuestionIds: [textCard.task.id, choiceCard.task.id],
    }),
    { reuseAnswers: false, degradeOnConflict: true },
  );
  expect(staleConsolidated).toMatchObject({
    status: "needs_you",
    task: { id: degraded.task.id, input: "text" },
  });
  expect(applications.getApplication(fourth.id)?.state).toBe("needs_you");
  expect(memory.details(degraded.task.id)?.applications).toHaveLength(2);
  expect(memory.details(choiceCard.task.id)?.applications).toHaveLength(1);

  // Shared-key format mismatch disambiguates cleanly instead of colliding on needs_you_open_key.
  const keyMismatch = memory.request(
    question(fourth.id, fourth.attempt, {
      key: "canonical-region-choice",
      fieldKey: "region_freeform",
      input: "text",
      options: [],
      prompt: "Which region can you work from?",
    }),
    { reuseAnswers: false, degradeOnConflict: true },
  );
  expect(keyMismatch.status).toBe("needs_you");
  if (keyMismatch.status !== "needs_you")
    throw new Error("Expected needs_you.");
  expect(keyMismatch.task.id).not.toBe(choiceCard.task.id);
  expect(keyMismatch.task.input).toBe("text");
  expect(memory.details(choiceCard.task.id)?.applications).toHaveLength(1);
});

it.each(meanings.cases)(
  "remembered question replay: $saved -> $asked",
  (entry) => {
    const { jobs, applications } = open();
    applications.applyJobs({ selection: { ids: add(jobs, 1) } });
    const row = applications.claimNext()!,
      memory = applications.needsYou;
    memory.remember({
      key: "source-question",
      prompt: entry.saved,
      answer: entry.answer,
      input: "text",
      options: [],
      scope: {},
    });
    const lookup = {
      key: "target-question",
      prompt: entry.asked,
      reusePrompt: true,
      kind: "other" as const,
    };
    expect(
      memory
        .answersForQuestions(row.id, [lookup], "https://jobs.example.test")
        .map((match) => match.answer),
    ).toEqual(entry.matches ? [entry.answer] : []);
    const outcome = memory.request(
      question(row.id, row.attempt, {
        key: lookup.key,
        fieldKey: lookup.key,
        prompt: entry.asked,
        input: "text",
        reusePrompt: true,
        scope: {},
      }),
    );
    expect(outcome.status).toBe(entry.matches ? "answered" : "needs_you");
    expect(memory.list().total).toBe(entry.matches ? 0 : 1);
  },
);

it("one remembered monitoring answer resolves reworded questions in parallel applications", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 2) } });
  const first = applications.claimNext()!,
    second = applications.claimNext()!,
    memory = applications.needsYou;
  const sample = meanings.cases[1]!;
  const a = memory.request(
    question(first.id, first.attempt, {
      key: "monitoring-a",
      fieldKey: "monitoring-a",
      prompt: sample.saved,
      input: "text",
      reusePrompt: true,
      scope: {},
    }),
  );
  const b = memory.request(
    question(second.id, second.attempt, {
      key: "monitoring-b",
      fieldKey: "monitoring-b",
      prompt: sample.asked,
      input: "text",
      reusePrompt: true,
      scope: {},
    }),
  );
  if (a.status !== "needs_you" || b.status !== "needs_you")
    throw Error("Expected one shared handover");
  expect(a.task.id).toBe(b.task.id);
  expect(memory.list().total).toBe(1);
  expect(
    memory.answer({ id: a.task.id, answer: sample.answer, remember: true }),
  ).toEqual({ resolved: true, queued: 2 });
  expect(memory.list().total).toBe(0);
});

it("conflicting saved meanings and duplicate current targets never pick the latest answer", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 1) } });
  const row = applications.claimNext()!,
    memory = applications.needsYou;
  const sample = meanings.cases[3]!;
  memory.remember({
    key: "notice-a",
    prompt: sample.saved,
    answer: "30 days",
    input: "text",
    options: [],
    scope: {},
  });
  const lookup = {
    key: "notice-target",
    prompt: sample.asked,
    reusePrompt: true,
  };
  expect(
    memory.answersForQuestions(
      row.id,
      [
        lookup,
        {
          ...lookup,
          key: "second-target",
          prompt: "How much notice do you need to give?",
        },
      ],
      "https://jobs.example.test",
    ),
  ).toEqual([]);
  memory.remember({
    key: "notice-b",
    prompt: "How much notice do you need to give?",
    answer: "60 days",
    input: "text",
    options: [],
    scope: {},
  });
  expect(
    memory.answersForQuestions(row.id, [lookup], "https://jobs.example.test"),
  ).toEqual([]);
  expect(
    memory.request(
      question(row.id, row.attempt, {
        key: lookup.key,
        fieldKey: lookup.key,
        prompt: sample.asked,
        input: "text",
        reusePrompt: true,
        scope: {},
      }),
    ).status,
  ).toBe("needs_you");
});

it.each(meanings.cases.slice(0, 4))(
  "restart remembers exact-key reworded $saved without waking a different key or requeueing an uncertain send",
  (entry) => {
    const folder = mkdtempSync(
      path.join(tmpdir(), "nestor-remembered-question-"),
    );
    folders.push(folder);
    const file = path.join(folder, "jobs.sqlite");
    const { jobs, applications } = open(file);
    applications.applyJobs({ selection: { ids: add(jobs, 4) } });
    const [first, differentKey, exact, uncertain] = [
      applications.claimNext()!,
      applications.claimNext()!,
      applications.claimNext()!,
      applications.claimNext()!,
    ];
    const memory = applications.needsYou;
    for (const siteOrigin of [
      "https://first.test",
      "https://other.test",
      "https://exact.test",
      "https://uncertain.test",
    ]) {
      memory.remember({
        key: "source",
        prompt: entry.saved,
        answer: entry.answer,
        input: "text",
        options: [],
        scope: { siteOrigin },
      });
    }
    for (const [row, key, siteOrigin, prompt] of [
      [first, "source", "https://first.test", entry.asked],
      [differentKey, "other-key", "https://other.test", entry.asked],
      [exact, "source", "https://exact.test", entry.saved],
      [uncertain, "source", "https://uncertain.test", entry.asked],
    ] as const)
      expect(
        memory.request(
          question(row.id, row.attempt, {
            key,
            fieldKey: "target",
            prompt,
            input: "text",
            reusePrompt: true,
            scope: { siteOrigin },
          }),
          { reuseAnswers: false },
        ).status,
      ).toBe("needs_you");
    jobs
      .sql("UPDATE applications SET state='uncertain' WHERE id=?")
      .run(uncertain.id);
    jobs.close();
    const reopened = open(file).applications;
    expect(reopened.needsYou.reconcileSavedQuestions()).toBe(1);
    expect(reopened.getApplication(first.id)?.state).toBe("queued");
    expect(reopened.getApplication(differentKey.id)?.state).toBe("needs_you");
    expect(reopened.getApplication(exact.id)?.state).toBe("needs_you");
    expect(reopened.getApplication(uncertain.id)?.state).toBe("uncertain");
    expect(reopened.needsYou.reconcileSavedQuestions()).toBe(0);
    const resumed = reopened.claimNext()!;
    expect(resumed.id).toBe(first.id);
    expect(
      reopened.needsYou.request(
        question(resumed.id, resumed.attempt, {
          key: "source",
          fieldKey: "target",
          prompt: entry.asked,
          input: "text",
          reusePrompt: true,
          scope: { siteOrigin: "https://first.test" },
        }),
      ),
    ).toEqual({ status: "answered", answer: entry.answer });
  },
);

it("restart keeps conflicting meanings, duplicate targets and unoffered answers in Needs you", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 3) } });
  const [conflict, duplicate, choice] = [
    applications.claimNext()!,
    applications.claimNext()!,
    applications.claimNext()!,
  ];
  const memory = applications.needsYou;
  const scopes = [
    "https://conflict.test",
    "https://duplicate.test",
    "https://choice.test",
  ] as const;
  for (const siteOrigin of scopes) {
    memory.remember({
      key: "notice-30",
      prompt: "What is your notice period?",
      answer: "30 days",
      input: "text",
      options: [],
      scope: { siteOrigin },
    });
    memory.remember({
      key: "notice-60",
      prompt: "Required notice period",
      answer: "60 days",
      input: "text",
      options: [],
      scope: { siteOrigin },
    });
  }
  for (const [row, key, fieldKey, siteOrigin, input, options] of [
    [conflict, "notice-30", "a", "https://conflict.test", "text", []],
    [duplicate, "notice-30", "b", "https://duplicate.test", "text", []],
    [duplicate, "notice-other", "c", "https://duplicate.test", "text", []],
    [
      choice,
      "notice-30",
      "d",
      "https://choice.test",
      "choice",
      ["60 days", "90 days"],
    ],
  ] as const)
    memory.request(
      question(row.id, row.attempt, {
        key,
        fieldKey,
        prompt: "How much notice do you need to give?",
        input,
        options: [...options],
        reusePrompt: true,
        scope: { siteOrigin },
      }),
      { reuseAnswers: false },
    );
  expect(memory.reconcileSavedQuestions()).toBe(0);
  expect(applications.getApplication(conflict.id)?.state).toBe("needs_you");
  memory.forgetAnswers({
    ids: scopes.map(
      (siteOrigin) =>
        memory.getAnswerByKey({ key: "notice-60", scope: { siteOrigin } })!.id,
    ),
  });
  expect(memory.reconcileSavedQuestions()).toBe(1);
  expect(applications.getApplication(conflict.id)?.state).toBe("queued");
  expect(applications.getApplication(duplicate.id)?.state).toBe("needs_you");
  expect(applications.getApplication(choice.id)?.state).toBe("needs_you");
});

it.each(["", "I am still deciding"])(
  "remembered answers and restart preserve the person's unfinished draft: %s",
  (draft) => {
    const { jobs, applications } = open();
    applications.applyJobs({ selection: { ids: add(jobs, 1) } });
    const row = applications.claimNext()!;
    const memory = applications.needsYou;
    const waiting = memory.request(
      question(row.id, row.attempt, {
        key: "notice-current",
        fieldKey: "notice-current",
        prompt: "How much notice do you need to give?",
        input: "text",
        reusePrompt: true,
        scope: {},
      }),
    );
    if (waiting.status !== "needs_you") throw new Error("Expected handover");
    memory.saveDraft({
      id: waiting.task.id,
      answer: draft,
      remember: false,
      revision: 0,
    });
    memory.remember({
      key: "notice-saved",
      prompt: "What is your notice period?",
      answer: "Immediately",
      input: "text",
      options: [],
      scope: {},
    });
    expect(memory.reconcileSavedQuestions()).toBe(0);
    expect(memory.details(waiting.task.id)?.draft?.answer).toBe(draft);
    expect(applications.getApplication(row.id)?.state).toBe("needs_you");
  },
);

it("saving a reworded answer never resolves two distinct questions on the same application", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 1) } });
  const row = applications.claimNext()!;
  for (const [index, prompt] of [
    "How much notice do you need to give?",
    "Required notice period",
  ].entries())
    applications.needsYou.request(
      question(row.id, row.attempt, {
        key: `notice-${index}`,
        fieldKey: `notice-${index}`,
        prompt,
        input: "text",
        reusePrompt: true,
        scope: {},
      }),
      { reuseAnswers: false },
    );
  applications.needsYou.remember({
    key: "notice-saved",
    prompt: "What is your notice period?",
    answer: "Immediately",
    input: "text",
    options: [],
    scope: {},
  });
  expect(applications.needsYou.list().total).toBe(2);
  expect(applications.getApplication(row.id)?.state).toBe("needs_you");
});

it("persists guarded answer Undo without retracting answers that released applications", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-answer-undo-"));
  folders.push(folder);
  const file = path.join(folder, "jobs.sqlite");
  const { jobs, applications } = open(file);
  applications.applyJobs({ selection: { ids: add(jobs, 2) } });
  const a = applications.claimNext()!;
  const b = applications.claimNext()!;
  applications.needsYou.request(question(a.id, a.attempt));
  applications.needsYou.request(question(b.id, b.attempt));
  const task = applications.needsYou.list().rows[0]!;
  const change = applications.needsYou.changeAnswers(() =>
    applications.needsYou.answer({ id: task.id, answer: "No", remember: true }),
  );
  expect(change.value).toEqual({ resolved: true, queued: 2 });
  expect(change.undoCount).toBe(1);
  jobs.close();
  const reopened = open(file).applications;
  expect(reopened.needsYou.undoAnswerChange(change.undoId!)).toEqual({
    changed: 1,
    skipped: 0,
  });
  expect(reopened.needsYou.listAnswers({}).total).toBe(0);
  expect(reopened.getApplication(a.id)?.state).toBe("queued");
  expect(reopened.getApplication(b.id)?.state).toBe("queued");
  expect(reopened.needsYou.list().total).toBe(0);
  const resumed = reopened.claimNext()!;
  expect(
    reopened.needsYou.request(question(resumed.id, resumed.attempt)),
  ).toEqual({
    status: "answered",
    answer: "No",
  });
});
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});

function open(file = ":memory:") {
  const jobs = openJobStore(file);
  stores.push(jobs);
  const applications = createApplicationStore(jobs);
  return { jobs, applications };
}

function add(
  jobs: JobStore,
  count: number,
  stage: "resume" | "found" = "resume",
) {
  const rows = Array.from(
    { length: count },
    (_, i): FoundJob => ({
      title: `Engineer ${i}`,
      company: `Company ${i}`,
      location: "Remote",
      workModes: ["remote"],
      url: `https://jobs.example.test/${i}`,
      applyUrl: null,
      sourceId: "replica",
      sourceLabel: "Replica",
      sourceJobId: String(i),
      postedAt: null,
      salaryText: null,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      seniority: null,
      employmentType: null,
      summary: null,
      description: "Synthetic listing",
    }),
  );
  const { added } = jobs.saveFoundJobs({ searchId: "search", jobs: rows });
  if (stage === "resume") approveOriginalResumesForTests(jobs, added);
  else jobs.setStage(added, stage);
  return added;
}

function question(
  applicationId: number,
  attempt: number,
  overrides: Partial<RequestNeedsYouInput> = {},
): RequestNeedsYouInput {
  return {
    applicationId,
    attempt,
    fieldKey: "sponsorship",
    kind: "question",
    key: "sponsorship",
    scope: { country: "US" },
    prompt: "Will you need visa sponsorship?",
    input: "boolean",
    options: [],
    ...overrides,
  };
}

/**
 * The in-app model's review after the person's facts change, here naming
 * every waiting form it is shown (what a model with no better facts does).
 */
function reviewAll(
  applications: ReturnType<typeof open>["applications"],
  settledBy: number,
) {
  const review = applications.factsRecheck.review(settledBy);
  if (review)
    applications.factsRecheck.record(
      review.revision,
      review.considered,
      review.applications.map((form) => form.applicationId),
    );
  return review;
}

it("reserves the literal eligibility confirmation prefix and reviews similarly named ordinary questions", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 2) } });
  const confirm = applications.claimNext()!;
  const ordinary = applications.claimNext()!;
  applications.needsYou.request(
    question(confirm.id, confirm.attempt, {
      key: eligibilityConflictConfirmKey(confirm.id),
    }),
  );
  applications.needsYou.request(
    question(ordinary.id, ordinary.attempt, {
      key: `eligibility-conflict-confirm:${ordinary.id}`,
    }),
  );
  createProfileStore(jobs).patch({ fields: { postalCode: "01234" } });
  const settledBy = Date.now() + 60_000;
  const review = reviewAll(applications, settledBy);
  expect(review?.considered).toEqual([ordinary.id]);
  expect(applications.claimNext(new Set(), { settledBy, activeIds: [] })?.id).toBe(ordinary.id);
  expect(applications.getApplication(confirm.id)?.state).toBe("needs_you");
});

it("publishes guided setup changes without rechecking parked questions or delaying real edits", async () => {
  const { jobs, applications } = open();
  const repository = createJobFinderRepository(jobs);
  applications.applyJobs({ selection: { ids: add(jobs, 1) } });
  const row = applications.claimNext()!;
  applications.needsYou.request(question(row.id, row.attempt));
  const before = await repository.getProfileWithRevision();
  const setup = await repository.getProfileSetupState();
  const changes: JobChange[] = [];
  jobs.onChange((change) => changes.push(change));
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    await repository.saveProfileSetupState({
      ...setup,
      status: "in_progress",
      currentStep: "essentials",
    });
    expect(changes.map((change) => change.cause)).toEqual(["profile"]);
    expect((await repository.getProfileWithRevision()).revision).toBe(
      before.revision + 1,
    );
    const settled = { settledBy: now, activeIds: [] };
    expect(applications.factsRecheck.review(now)).toBeNull();
    expect(applications.hasClaimableWork(new Set(), settled)).toBe(false);
    expect(applications.claimNext(new Set(), settled)).toBeNull();

    createProfileStore(jobs).patch({ fields: { postalCode: "01234" } });
    clock.mockReturnValue(now + 500);
    await repository.saveProfileSetupState({
      ...(await repository.getProfileSetupState()),
      currentStep: "background",
    });
    expect(reviewAll(applications, now)?.considered).toEqual([row.id]);
    expect(applications.claimNext(new Set(), settled)).toMatchObject({
      id: row.id,
      attempt: 2,
    });
  } finally {
    clock.mockRestore();
  }
});

it.each(["parked", "draft"] as const)(
  "keeps every pending question on an application with a %s question when facts change",
  (hold) => {
    const { jobs, applications } = open();
    const memory = applications.needsYou;
    applications.applyJobs({ selection: { ids: add(jobs, 2) } });
    const held = applications.claimNext()!;
    const other = applications.claimNext()!;
    const first = memory.request(question(held.id, held.attempt));
    if (first.status !== "needs_you") throw new Error("Missing question");
    const id = first.task.id;
    for (const row of [held, other]) {
      memory.request(
        question(row.id, row.attempt, {
          fieldKey: "postal",
          key: "postal",
          input: "text",
          prompt: "Postal code?",
        }),
      );
    }
    const draft = {
      id,
      answer: "No",
      remember: false,
      revision: 0,
      workbench: { applicationIds: [held.id], profileTarget: null },
    };
    if (hold === "parked") memory.park({ taskIds: [id], parked: true });
    else expect(memory.saveDraft(draft).saved).toBe(true);
    createProfileStore(jobs).patch({ fields: { postalCode: "01234" } });
    const settled = { settledBy: Date.now() + 10_000, activeIds: [] };
    const claim = () => applications.claimNext(new Set(), settled);
    // The held form is not reviewed while the person holds its work.
    expect(reviewAll(applications, settled.settledBy)?.considered).toEqual([
      other.id,
    ]);
    expect(claim()?.id).toBe(other.id);
    expect(applications.hasClaimableWork(new Set(), settled)).toBe(false);
    expect(claim()).toBeNull();
    if (hold === "parked") memory.park({ taskIds: [id], parked: false });
    else {
      expect(memory.details(id)?.draft?.answer).toBe("No");
      memory.saveDraft({ ...draft, answer: "", revision: 1 });
    }
    expect(reviewAll(applications, settled.settledBy)?.considered).toEqual([
      held.id,
    ]);
    expect(claim()).toMatchObject({ id: held.id, attempt: 2 });
    expect(claim()).toBeNull();
  },
);

it("holds grouped questions across restart until their shared draft is cleared", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-group-recheck-"));
  folders.push(folder);
  const file = path.join(folder, "jobs.sqlite");
  const { jobs, applications } = open(file);
  applications.applyJobs({ selection: { ids: add(jobs, 2) } });
  const rows = [applications.claimNext()!, applications.claimNext()!];
  const taskIds = rows.map((row) => {
    const asked = applications.needsYou.request(
      question(row.id, row.attempt, {
        key: "permission-" + row.id,
        factKey: "same-permission",
      }),
    );
    if (asked.status !== "needs_you") throw new Error("Missing question");
    return asked.task.id;
  });
  expect(taskIds[0]).not.toBe(taskIds[1]);
  const draft = {
    id: taskIds[0]!,
    answer: "No",
    remember: true,
    revision: 0,
    workbench: {
      applicationIds: rows.map((row) => row.id),
      profileTarget: null,
      taskIds,
    },
  };
  expect(applications.needsYou.saveDraft(draft).saved).toBe(true);
  createProfileStore(jobs).patch({ fields: { postalCode: "01234" } });
  jobs.close();
  stores.splice(stores.indexOf(jobs), 1);
  const restarted = open(file).applications;
  const settled = { settledBy: Date.now() + 10_000, activeIds: [] };
  const claim = () => restarted.claimNext(new Set(), settled);
  expect(restarted.factsRecheck.review(settled.settledBy)).toBeNull();
  expect(claim()).toBeNull();
  restarted.needsYou.saveDraft({ ...draft, answer: "", revision: 1 });
  expect(reviewAll(restarted, settled.settledBy)?.considered).toEqual(
    rows.map((row) => row.id),
  );
  expect([claim()?.id, claim()?.id]).toEqual(rows.map((row) => row.id));
  expect(claim()).toBeNull();
});

it("claims a waiting fact question once per settled edit, across a restart, without claiming file or access handoffs", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-fact-recheck-"));
  folders.push(folder);
  const file = path.join(folder, "job-store.sqlite");
  const first = open(file);
  const ids = add(first.jobs, 3);
  first.applications.applyJobs({ selection: { ids } });
  const fact = first.applications.claimNext()!;
  const fileWait = first.applications.claimNext()!;
  const access = first.applications.claimNext()!;
  first.applications.needsYou.request(question(fact.id, fact.attempt));
  first.applications.needsYou.request(
    question(fileWait.id, fileWait.attempt, {
      key: "attachment",
      prompt: "Upload a file",
      input: "file",
    }),
  );
  first.applications.needsYou.request(
    question(access.id, access.attempt, {
      kind: "sign_in",
      scope: { siteOrigin: "https://jobs.example.test" },
    }),
  );
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    createProfileStore(first.jobs).patch({ fields: { postalCode: "01234" } });
    clock.mockReturnValue(now + 500);
    createProfileStore(first.jobs).patch({
      fields: { streetAddress: "1 Test Street" },
    });
  } finally {
    clock.mockRestore();
    first.jobs.close();
    stores.splice(stores.indexOf(first.jobs), 1);
  }
  const { applications } = open(file);
  const eligible = { settledBy: now + 500, activeIds: [] };
  // Reviewed once the edits settle, and only the form waiting on a fact.
  expect(applications.factsRecheck.review(now)).toBeNull();
  expect(reviewAll(applications, eligible.settledBy)?.considered).toEqual([
    fact.id,
  ]);
  expect(applications.factsRecheck.review(eligible.settledBy)).toBeNull();
  expect(applications.hasClaimableWork(new Set(), eligible)).toBe(true);
  expect(
    applications.claimNext(new Set(), { ...eligible, activeIds: [fact.id] }),
  ).toBeNull();
  const resumed = applications.claimNext(new Set(), eligible)!;
  expect(resumed).toMatchObject({ id: fact.id, attempt: 2, mode: fact.mode });
  applications.needsYou.retainOpenFactQuestions(resumed.id, resumed.attempt);
  expect(applications.getApplication(fact.id)?.state).toBe("needs_you");
  expect(applications.claimNext(new Set(), eligible)).toBeNull();
});

it("keeps a saved answer with an identical key for the model to apply, and settles only its selected application's link", () => {
  const { jobs, applications } = open();
  const memory = applications.needsYou;
  applications.applyJobs({ selection: { ids: add(jobs, 2) } });
  const first = applications.claimNext()!;
  const second = applications.claimNext()!;
  const request = question(first.id, first.attempt, {
    reusePrompt: false,
    askReason: { kind: "no_source", detail: "Profile does not answer this." },
  });
  const opened = memory.request(request, { reuseAnswers: false });
  if (opened.status !== "needs_you") throw new Error("Expected an open card");
  memory.request(
    { ...request, applicationId: second.id },
    { reuseAnswers: false },
  );
  memory.remember({
    key: request.key,
    prompt: request.prompt,
    scope: request.scope,
    input: request.input,
    options: request.options,
    answer: "No",
  });
  expect(memory.details(opened.task.id)?.applications).toHaveLength(2);
  const eligible = { settledBy: Date.now(), activeIds: [] };
  const resumed = applications.claimNext(new Set(), eligible)!;
  memory.settleFactQuestions(resumed.id, resumed.attempt - 1, [opened.task.id]);
  expect(memory.openFactQuestions(resumed.id)).toHaveLength(1);
  memory.settleFactQuestions(resumed.id, resumed.attempt, [opened.task.id]);
  applications.finishPreparation({
    id: resumed.id,
    attempt: resumed.attempt,
    state: "ready",
  });
  expect(
    memory.details(opened.task.id)?.applications.map(({ id }) => id),
  ).toEqual([second.id]);
  const other = applications.claimNext(new Set(), eligible)!;
  memory.request(
    {
      ...request,
      applicationId: other.id,
      attempt: other.attempt,
      fieldKey: "new-group-ref",
    },
    { reuseAnswers: false },
  );
  memory.retainOpenFactQuestions(other.id, other.attempt);
  expect(memory.forApplication(other.id).map(({ id }) => id)).toEqual([
    opened.task.id,
  ]);
  expect(
    memory.openFactQuestions(other.id).map(({ fieldKey }) => fieldKey),
  ).toEqual(["new-group-ref"]);
  applications.finishPreparation({
    id: other.id,
    attempt: other.attempt,
    state: "failed",
  });
  expect(applications.retryPreparation(other.id, other.attempt)).toBe(true);
  const afterReask = applications.claimNext()!;
  memory.settleFactQuestions(afterReask.id, afterReask.attempt, [
    opened.task.id,
  ]);
  expect(memory.details(opened.task.id)).toBeNull();
});

it("keeps a shared card open when one application stops while the other is rechecking", () => {
  const { jobs, applications } = open();
  const memory = applications.needsYou;
  applications.applyJobs({ selection: { ids: add(jobs, 2) } });
  const first = applications.claimNext()!;
  const second = applications.claimNext()!;
  for (const row of [first, second])
    memory.request(question(row.id, row.attempt));
  createProfileStore(jobs).patch({ fields: { postalCode: "01234" } });
  const eligible = { settledBy: Date.now(), activeIds: [] };
  reviewAll(applications, eligible.settledBy);
  const rechecking = applications.claimNext(new Set(), eligible)!;
  expect(rechecking.id).toBe(first.id);
  expect(applications.stop(second.id)).toBe(true);
  const [card] = memory.openFactQuestions(first.id);
  expect(card).toBeDefined();
  memory.settleFactQuestions(first.id, rechecking.attempt, [card!.task.id]);
  expect(memory.list().total).toBe(0);
});

it("does not infer a boolean answer from other text on the same question", () => {
  const { jobs, applications } = open();
  const memory = applications.needsYou;
  applications.applyJobs({ selection: { ids: add(jobs, 1) } });
  let row = applications.claimNext()!;
  const prompt = "Are you over the age of 21?";
  const ask = (input: "text" | "boolean") =>
    memory.request({
      applicationId: row.id,
      attempt: row.attempt,
      kind: "question",
      scope: {},
      reusePrompt: true,
      prompt,
      input,
      key: `age-${input}`,
      fieldKey: `age-${input}`,
      options: input === "boolean" ? ["Yes", "No"] : [],
    });
  const first = ask("text");
  if (first.status !== "needs_you") throw new Error("Expected a question.");
  memory.answer({ id: first.task.id, answer: "21", remember: true });
  row = applications.claimNext()!;
  expect(ask("boolean").status).toBe("needs_you");
  expect(memory.list().total).toBe(1);
});

it.each([false, true])(
  "a text Yes/No answer survives the native boolean question and later text rereads (remember: %s)",
  (remember) => {
    const { jobs, applications } = open();
    const memory = applications.needsYou;
    applications.applyJobs({ selection: { ids: add(jobs, 1) } });
    let row = applications.claimNext()!;
    const ask = (input: "text" | "boolean", prompt: string, key: string) =>
      memory.request({
        applicationId: row.id,
        attempt: row.attempt,
        kind: "question",
        scope: {},
        reusePrompt: true,
        input,
        options: input === "boolean" ? ["Yes", "No"] : [],
        prompt,
        key,
        fieldKey: key,
      });
    const text = ask(
      "text",
      "Are you over the age of 21? Please choose Yes or No — required.",
      "age-text",
    );
    if (text.status !== "needs_you")
      throw new Error("Expected the first question.");
    memory.answer({ id: text.task.id, answer: "Yes", remember });
    row = applications.claimNext()!;
    expect(
      ask("boolean", "Are you over the age of 21?", "age-boolean"),
    ).toEqual({ status: "answered", answer: "Yes" });
    expect(
      ask("text", "Are you over the age of 21?", "age-text-reread"),
    ).toEqual({ status: "answered", answer: "Yes" });
    expect(memory.list().total).toBe(0);
  },
);

it.each([false, true])(
  "open text and boolean forms share one question and validate the choice (boolean first: %s)",
  (booleanFirst) => {
    const { jobs, applications } = open();
    const memory = applications.needsYou;
    applications.applyJobs({ selection: { ids: add(jobs, 2) } });
    const rows = [applications.claimNext()!, applications.claimNext()!];
    const ask = (
      index: number,
      input: "text" | "boolean",
      reuseAnswers = true,
    ) => {
      const row = rows[index]!;
      return memory.request(
        {
          applicationId: row.id,
          attempt: row.attempt,
          kind: "question",
          scope: {},
          reusePrompt: true,
          key: `age-${input}`,
          fieldKey: `age-${input}`,
          input,
          options: input === "boolean" ? ["No", "Yes"] : [],
          prompt: "Are you over the age of 21?",
        },
        { reuseAnswers },
      );
    };
    const first = ask(0, booleanFirst ? "boolean" : "text");
    if (first.status !== "needs_you")
      throw new Error("Expected the first question.");
    memory.saveDraft({
      id: first.task.id,
      answer: "No",
      remember: true,
      revision: 0,
    });
    const second = ask(1, booleanFirst ? "text" : "boolean");
    expect(second.status).toBe("needs_you");
    if (second.status !== "needs_you")
      throw new Error("Expected a shared question.");
    expect(second.task.id).toBe(first.task.id);
    expect(second.task.input).toBe("boolean");
    const otherRendering = ask(0, booleanFirst ? "text" : "boolean");
    expect(otherRendering.status).toBe("needs_you");
    if (otherRendering.status === "needs_you")
      expect(otherRendering.task.id).toBe(first.task.id);
    for (let reread = 0; reread < 2; reread++) {
      const again = ask(0, booleanFirst ? "text" : "boolean", false);
      expect(again.status).toBe("needs_you");
      if (again.status === "needs_you")
        expect(again.task.id).toBe(first.task.id);
    }
    expect(memory.list().total).toBe(1);
    expect(memory.details(first.task.id)?.draft?.answer).toBe("No");
    expect(memory.findAnswer(first.task.key)).toBeNull();
    expect(() =>
      memory.answer({ id: first.task.id, answer: "21", remember: true }),
    ).toThrow("valid answer");
    expect(
      memory.answer({ id: first.task.id, answer: "No", remember: true }),
    ).toEqual({ resolved: true, queued: 2 });
    expect(memory.list().total).toBe(0);
  },
);

describe("applications on the job store", () => {
  it("keeps a one-application pay answer local, and reuses only an explicitly remembered answer on other forms", () => {
    const { jobs, applications } = open();
    applications.applyJobs({ selection: { ids: add(jobs, 3) } });
    const [first, second, later] = [
      applications.claimNext()!,
      applications.claimNext()!,
      applications.claimNext()!,
    ] as const;
    const memory = applications.needsYou;
    const query = {
      key: "salary",
      prompt: "Annual salary expectation",
      reusePrompt: true,
      kind: "salary_expectation" as const,
    };
    const ask = (row: typeof first) =>
      memory.request(
        question(row.id, row.attempt, {
          scope: {},
          key: query.key,
          fieldKey: query.key,
          prompt: query.prompt,
          input: "number",
          reusePrompt: true,
        }),
      );
    const read = (id: number) =>
      memory
        .answersForQuestions(id, [query], "https://jobs.example.test")
        .map((answer) => answer.answer);
    const local = ask(first);
    if (local.status !== "needs_you") throw new Error("Missing pay question");
    memory.answer({ id: local.task.id, answer: "50000", remember: false });
    expect(read(first.id)).toEqual(["50000"]);
    expect(memory.listAnswers({}).total).toBe(0);
    expect(readSavedApplicationAnswers(jobs)).toEqual([]);
    expect(read(second.id)).toEqual([]);
    const next = ask(second);
    if (next.status !== "needs_you")
      throw new Error("Local pay answer leaked to another application");
    expect(next.task.id).not.toBe(local.task.id);
    memory.answer({ id: next.task.id, answer: "52000", remember: true });
    expect(ask(later)).toEqual({ status: "answered", answer: "52000" });
    expect(read(later.id)).toEqual(["52000"]);
    expect(read(first.id)).toEqual(["50000"]);
  });

  it("reuses saved pay answers when a wizard wraps the same questions in progress headings", () => {
    const { jobs, applications } = open();
    applications.applyJobs({ selection: { ids: add(jobs, 1) } });
    const row = applications.claimNext()!;
    const memory = applications.needsYou;
    for (const [prompt, answer] of [
      ["Annual salary expectation", "50000"],
      ["Salary currency", "GBP"],
      ["Notice period", "One month"],
    ]) {
      memory.remember({
        key: prompt!,
        prompt: `Step 1 of 4: Compensation — ${prompt}`,
        answer: answer!,
        input: "text",
        scope: {},
        options: [],
      });
      const wrapped = `Step 3 of 6: Compensation — ${prompt} *`;
      expect(
        memory
          .answersForQuestions(
            row.id,
            [{ key: prompt!, prompt: wrapped, reusePrompt: true }],
            "https://jobs.example.test",
          )
          .map((found) => found.answer),
      ).toEqual([answer]);
      expect(
        memory.request(
          question(row.id, row.attempt, {
            key: prompt!,
            prompt: wrapped,
            reusePrompt: true,
            scope: {},
            input: "text",
          }),
        ),
      ).toEqual({ status: "answered", answer });
    }
    expect(memory.list().total).toBe(0);
  });

  it("keeps equal labels in different wizard sections in separate tasks and never reuses the other section's answer", () => {
    const { jobs, applications } = open();
    applications.applyJobs({ selection: { ids: add(jobs, 1) } });
    const row = applications.claimNext()!;
    const memory = applications.needsYou;
    const pairs = [
      [
        "Step 2 of 6: Employment — Start date",
        "Step 3 of 6: Education — Start date",
        "2020-01-01",
      ],
      [
        "Step 4 of 7: Reference 1 — Email address",
        "Step 5 of 7: Reference 2 — Email address",
        "first@example.test",
      ],
      [
        "Step 2 of 6: Terms — I agree",
        "Step 4 of 6: Marketing — I agree",
        "Yes",
      ],
    ];
    for (const [first, second, answer] of pairs) {
      memory.remember({
        key: first!,
        prompt: first!,
        answer: answer!,
        input: "text",
        scope: {},
        options: [],
      });
      expect(
        memory
          .answersForQuestions(
            row.id,
            [
              { key: first!, prompt: first!, reusePrompt: true },
              { key: second!, prompt: second!, reusePrompt: true },
            ],
            "https://jobs.example.test",
          )
          .map((found) => found.key),
      ).toEqual([first]);
      for (const prompt of [first!, second!])
        memory.request(
          question(row.id, row.attempt, {
            key: prompt,
            fieldKey: prompt,
            prompt,
            reusePrompt: true,
            scope: {},
            input: "text",
          }),
          { reuseAnswers: false },
        );
    }
    expect(memory.list().total).toBe(6);
    expect(new Set(memory.list().rows.map((task) => task.key)).size).toBe(6);
    expect(new Set(memory.list().rows.map((task) => task.prompt)).size).toBe(6);
  });

  it("returns an unusable remembered answer to one shared question and waits for its correction", () => {
    const { jobs, applications } = open();
    applications.applyJobs({ selection: { ids: add(jobs, 2) } });
    const rows = [applications.claimNext()!, applications.claimNext()!];
    const ask = (id: number, reuseAnswers = true) =>
      applications.needsYou.request(
        question(id, 1, {
          scope: {},
          key: "salary",
          fieldKey: "salary",
          prompt: "Annual salary expectation",
          input: "number",
        }),
        { reuseAnswers },
      );
    const first = ask(rows[0]!.id);
    if (first.status !== "needs_you") throw new Error("Missing question");
    ask(rows[1]!.id);
    applications.needsYou.answer({
      id: first.task.id,
      answer: "50000",
      remember: true,
    });
    const retry = applications.claimNext()!;
    const again = applications.needsYou.request(
      question(retry.id, retry.attempt, {
        scope: {},
        key: "salary",
        fieldKey: "salary",
        prompt: "Annual salary expectation",
        input: "number",
      }),
      { reuseAnswers: false },
    );
    if (again.status !== "needs_you") throw new Error("Missing correction");
    expect(again.task.id).not.toBe(first.task.id);
    expect(
      applications.needsYou.answersForQuestions(
        retry.id,
        [
          {
            key: "salary",
            prompt: "Annual salary expectation",
            reusePrompt: false,
          },
        ],
        "https://jobs.example.test",
      ),
    ).toEqual([expect.objectContaining({ answer: "50000" })]);
    expect(applications.getApplication(retry.id)?.state).toBe("needs_you");
    applications.needsYou.answer({
      id: again.task.id,
      answer: "52000",
      remember: true,
    });
    expect(
      applications.needsYou
        .answersForQuestions(
          retry.id,
          [
            {
              key: "salary",
              prompt: "Annual salary expectation",
              reusePrompt: false,
            },
          ],
          "https://jobs.example.test",
        )
        .map((row) => row.answer),
    ).toEqual(["52000"]);
    expect(applications.getApplication(retry.id)?.state).toBe("queued");
  });
  it("binds confirmed receipts to one attempt and never requeues a confirmed or uncertain send", () => {
    const { jobs, applications } = open();
    const ids = add(jobs, 2);
    applications.applyJobs({ selection: { ids } });
    const first = applications.claimNext()!;
    const second = applications.claimNext()!;
    const at = new Date().toISOString();
    const receipt = SubmissionOutcomeRecordSchema.parse({
      id: "receipt",
      preflightId: "preflight",
      idempotencyKey: "send",
      authorityEnvelopeId: "permission",
      authorityRevision: 1,
      jobId: String(first.jobId),
      applicationRecordId: `application_${first.id}`,
      runId: `application_run_${first.id}`,
      resultId: `application_${first.id}_attempt_${first.attempt}`,
      outcome: "submitted",
      attemptedAt: at,
      verifiedAt: at,
      evidence: [
        {
          id: "employer",
          kind: "employer_site_state",
          observedAt: at,
          destination: {
            origin: "https://jobs.example.test",
            safePath: "/thanks",
          },
          artifactRefId: null,
          summary: "The employer confirmed receipt.",
        },
      ],
      retry: { eligible: false, blockReason: "submission_confirmed" },
    });
    expect(
      applications.recordSubmission(first.id, first.attempt, receipt),
    ).toBe(false);
    applications.beginSubmission(first.id, first.attempt);
    expect(() =>
      applications.recordSubmission(first.id, first.attempt, {
        ...receipt,
        applicationRecordId: "another_application",
      }),
    ).toThrow("another application attempt");
    expect(jobs.getJob(first.jobId)?.stage).toBe("resume");
    expect(
      applications.recordSubmission(first.id, first.attempt, receipt),
    ).toBe(true);
    expect(
      applications.recordSubmission(first.id, first.attempt, receipt),
    ).toBe(false);
    expect(jobs.getJob(first.jobId)?.stage).toBe("applied");
    applications.beginSubmission(second.id, second.attempt);
    applications.submissionUnknown(second.id, second.attempt);
    expect(applications.applyJobs({ selection: { ids } }).queued).toBe(0);
    expect(applications.stop(second.id)).toBe(false);
    // Only the person's check moves an uncertain send, and only that one.
    expect(applications.resolveUncertainSend(first.id, receipt)).toBe(false);
    // The outcome must name this row's own job, application and attempt.
    expect(() =>
      applications.resolveUncertainSend(second.id, {
        ...receipt,
        id: "resolution",
        outcome: "not_submitted",
      }),
    ).toThrow("another application attempt");
    // The same check, asked first, so nothing else records a resolution
    // the row would refuse.
    const own = {
      jobId: String(second.jobId),
      applicationRecordId: `application_${second.id}`,
      runId: `application_run_${second.id}`,
      resultId: `application_${second.id}_attempt_${second.attempt}`,
    };
    expect(applications.canResolveUncertainSend(second.id, receipt)).toBe(
      false,
    );
    expect(applications.canResolveUncertainSend(second.id, own)).toBe(true);
    expect(applications.canResolveUncertainSend(first.id, own)).toBe(false);
    expect(
      applications.resolveUncertainSend(second.id, {
        ...receipt,
        id: "resolution",
        outcome: "not_submitted",
        jobId: String(second.jobId),
        applicationRecordId: `application_${second.id}`,
        runId: `application_run_${second.id}`,
        resultId: `application_${second.id}_attempt_${second.attempt}`,
      }),
    ).toBe(true);
    expect(applications.getApplication(second.id)).toMatchObject({
      state: "stopped",
      error: "You reported that this application was not sent.",
    });
    expect(jobs.getJob(second.jobId)?.stage).toBe("resume");
  });

  it.each([false, true])(
    "lets the person settle a handed-off unconfirmed press across attempts (%s)",
    (resumed) => {
      const { jobs, applications } = open();
      const ids = add(jobs, 2);
      applications.applyJobs({ selection: { ids } });
      const row = applications.claimNext()!;
      const at = new Date().toISOString();
      const own = {
        jobId: String(row.jobId),
        applicationRecordId: `application_${row.id}`,
        runId: `application_run_${row.id}`,
        resultId: `application_${row.id}_attempt_${row.attempt}`,
      };
      const uncertain = SubmissionOutcomeRecordSchema.parse({
        id: "uncertain",
        preflightId: "preflight",
        idempotencyKey: "send",
        authorityEnvelopeId: "permission",
        authorityRevision: 1,
        ...own,
        outcome: "outcome_uncertain",
        attemptedAt: at,
        verifiedAt: null,
        evidence: [],
        retry: { eligible: false, blockReason: "outcome_uncertain" },
      });
      expect(
        applications.recordUnsettledSend(row.id, row.attempt, uncertain),
      ).toBe(true);
      if (resumed) applications.recoverPreparation();
      const handoff = resumed ? applications.claimNext()! : row;
      const other = applications.claimNext()!;
      expect(handoff.id).toBe(row.id);
      expect(
        applications.block(
          handoff.id,
          handoff.attempt,
          "The site blocked Nestor's browser.",
        ),
      ).toBe(true);
      expect(applications.getApplication(row.id)?.state).toBe("blocked");
      // A handed-off step with no unconfirmed send is not this check's to settle.
      expect(
        applications.block(
          other.id,
          other.attempt,
          "Sign in on the open page.",
        ),
      ).toBe(true);
      expect(
        applications.canResolveUncertainSend(other.id, {
          jobId: String(other.jobId),
          applicationRecordId: `application_${other.id}`,
          runId: `application_run_${other.id}`,
          resultId: `application_${other.id}_attempt_${other.attempt}`,
        }),
      ).toBe(false);
      expect(applications.canResolveUncertainSend(row.id, own)).toBe(true);
      expect(
        applications.canResolveUncertainSend(row.id, {
          ...own,
          resultId: `application_${row.id}_attempt_${handoff.attempt + 1}`,
        }),
      ).toBe(false);
      expect(
        applications.resolveUncertainSend(row.id, {
          ...uncertain,
          id: "resolution",
          outcome: "submitted",
          verifiedAt: at,
          evidence: [
            {
              id: "person",
              kind: "operator_confirmation",
              observedAt: at,
              destination: {
                origin: "https://jobs.example.test",
                safePath: "/apply",
              },
              artifactRefId: null,
              summary: "You reported that this application was sent.",
            },
          ],
          retry: { eligible: false, blockReason: "submission_confirmed" },
        }),
      ).toBe(true);
      expect(applications.getApplication(row.id)?.state).toBe("submitted");
      expect(jobs.getJob(row.jobId)?.stage).toBe("applied");
    },
  );

  it("reads remembered answers only for the questions visible on the current form", () => {
    const { jobs, applications } = open();
    applications.applyJobs({ selection: { ids: add(jobs, 2) } });
    const first = applications.claimNext()!;
    const second = applications.claimNext()!;
    const requested = applications.needsYou.request(
      question(first.id, first.attempt, { scope: {} }),
    );
    if (requested.status !== "needs_you") throw new Error("Missing question");
    applications.needsYou.answer({
      id: requested.task.id,
      answer: "No",
      remember: true,
    });
    expect(
      applications.needsYou
        .answersForQuestions(
          second.id,
          [
            {
              key: "sponsorship",
              prompt: "Will you need visa sponsorship?",
              reusePrompt: false,
            },
          ],
          "https://jobs.example.test",
        )
        .map((answer) => answer.answer),
    ).toEqual(["No"]);
    expect(
      applications.needsYou.answersForQuestions(
        second.id,
        [
          {
            key: "different-question",
            prompt: "Different",
            reusePrompt: false,
          },
        ],
        "https://jobs.example.test",
      ),
    ).toEqual([]);
  });

  it("retains the mode chosen at Apply and accepts a changed mode only on an explicit retry", () => {
    const { jobs, applications } = open();
    const ids = add(jobs, 1);
    applications.applyJobs({ selection: { ids } }, "confirm_before_submit");
    const original = applications.listApplications().rows[0]!;
    expect(original.mode).toBe("confirm_before_submit");
    expect(
      applications.applyJobs({ selection: { ids } }, "autonomous_submit")
        .queued,
    ).toBe(0);
    expect(applications.getApplication(original.id)?.mode).toBe(
      "confirm_before_submit",
    );
    applications.stop(original.id);
    expect(
      applications.applyJobs({ selection: { ids } }, "autonomous_submit")
        .queued,
    ).toBe(1);
    expect(applications.getApplication(original.id)?.mode).toBe(
      "autonomous_submit",
    );
  });
  it("applies to every shortlisted job whose resume is ready, approved or not", () => {
    const { jobs, applications } = open();
    const [approved, unapproved, writing, noResume, found] = add(jobs, 5);
    // To review: written at the chosen level, never approved.
    jobs
      .sql("UPDATE resumes SET approved_at = NULL WHERE job_id = ?")
      .run(unapproved!);
    jobs.setStage([unapproved!], "shortlisted");
    jobs
      .sql(
        "UPDATE resumes SET approved_at = NULL, state = 'writing' WHERE job_id = ?",
      )
      .run(writing!);
    jobs.setStage([writing!], "shortlisted");
    jobs.sql("DELETE FROM resumes WHERE job_id = ?").run(noResume!);
    jobs.setStage([found!], "found");

    expect(
      applications.selectedJobIds({
        filter: { stage: "shortlisted" },
        except: [],
      }),
    ).toEqual([unapproved]);
    expect(
      applications.applyJobs({
        selection: {
          ids: [approved!, unapproved!, writing!, noResume!, found!],
        },
      }),
    ).toMatchObject({ queued: 2, unchanged: 0, notReady: 3 });
    expect(
      applications.applyJobs({
        selection: { filter: { stage: "shortlisted" }, except: [] },
      }),
    ).toMatchObject({ queued: 0, unchanged: 1, notReady: 1 });
    expect(
      applications.applyJobs({
        selection: { filter: { stage: "resume" }, except: [] },
      }),
    ).toMatchObject({ queued: 0, unchanged: 1, notReady: 1 });
    expect(
      new Set([
        applications.claimNext()?.jobId,
        applications.claimNext()?.jobId,
      ]),
    ).toEqual(new Set([approved, unapproved]));
  });

  it("uses the same ready count and Apply selection across the whole filtered tab", () => {
    const { jobs, applications } = open();
    const [first, second, approved, writing, failed] = add(jobs, 5);
    const review = [first!, second!, writing!, failed!];
    jobs.setStage(review, "shortlisted");
    jobs
      .sql(
        "UPDATE resumes SET approved_at = NULL WHERE job_id IN (SELECT value FROM json_each(?))",
      )
      .run(JSON.stringify(review));
    jobs
      .sql("UPDATE resumes SET state = 'writing' WHERE job_id = ?")
      .run(writing!);
    jobs
      .sql("UPDATE resumes SET state = 'failed', error = ? WHERE job_id = ?")
      .run("Could not read the source file.", failed!);
    const resumes = createResumeStore(jobs);
    const filter = JobFilterSchema.parse({
      stage: "shortlisted",
      text: "Engineer",
    });

    expect(resumes.countReady(filter)).toBe(2);
    expect(resumes.countReady({ ...filter, stage: "resume" })).toBe(1);
    const result = applications.applyJobs({ selection: { filter } });
    expect(result).toMatchObject({
      queued: 2,
      unchanged: 0,
      notReady: 2,
      skipped: [
        { jobId: writing, reason: "resume_waiting" },
        {
          jobId: failed,
          reason: "resume_failed",
          detail: "Could not read the source file.",
        },
      ],
    });
    expect(
      applications
        .forJobs(review)
        .map((row) => row.jobId)
        .sort(),
    ).toEqual([first, second]);
    expect(applications.forJobs([approved!])).toEqual([]);
  });

  it("claims a job whose approval was taken away, and waits while its resume is written again", () => {
    const { jobs, applications } = open();
    const [kept, unapproved, rewriting] = add(jobs, 3);
    applications.applyJobs({
      selection: { ids: [kept!, unapproved!, rewriting!] },
    });
    jobs
      .sql("UPDATE resumes SET approved_at = NULL WHERE job_id = ?")
      .run(unapproved!);
    jobs.setStage([unapproved!], "shortlisted");
    jobs
      .sql(
        "UPDATE resumes SET approved_at = NULL, state = 'queued' WHERE job_id = ?",
      )
      .run(rewriting!);
    jobs.setStage([rewriting!], "shortlisted");

    expect(
      applications.selectedJobIds({ filter: { stage: "resume" }, except: [] }),
    ).toEqual([kept]);
    expect(
      [applications.claimNext()?.jobId, applications.claimNext()?.jobId].sort(),
    ).toEqual([kept, unapproved].sort());
    expect(applications.claimNext()).toBeNull();
    jobs
      .sql("UPDATE resumes SET state = 'ready' WHERE job_id = ?")
      .run(rewriting!);
    expect(applications.claimNext()?.jobId).toBe(rewriting);
  });

  it("queues ids or the complete Approved filter once, skips jobs outside Shortlisted, and pages the queue", () => {
    const { jobs, applications } = open();
    const ids = add(jobs, 7);
    jobs.setStage([ids[0]!], "found");
    expect(
      applications.applyJobs({
        selection: { ids: [ids[0]!, ids[1]!, ids[1]!, 999] },
      }),
    ).toMatchObject({ queued: 1, unchanged: 0, notReady: 2 });
    expect(
      applications.applyJobs({
        selection: {
          filter: { stage: "resume", text: "Engineer" },
          except: [ids[6]!],
        },
      }),
    ).toMatchObject({ queued: 4, unchanged: 1, notReady: 0 });
    expect(() =>
      applications.applyJobs({ selection: { filter: { stage: "found" } } }),
    ).toThrow("To review or Approved");
    const first = applications.listApplications({ state: "queued", limit: 2 });
    const next = applications.listApplications({
      state: "queued",
      limit: 2,
      cursor: first.nextCursor,
    });
    const last = applications.listApplications({
      state: "queued",
      limit: 2,
      cursor: next.nextCursor,
    });
    expect(
      new Set(
        [...first.rows, ...next.rows, ...last.rows].map((row) => row.jobId),
      ).size,
    ).toBe(5);
    expect(last.nextCursor).toBeNull();
    expect(() =>
      applications.listApplications({
        state: "stopped",
        cursor: first.nextCursor,
      }),
    ).toThrow("position");
  });

  it("stops a running application, retains its identity on retry, and rejects the old attempt's callback", () => {
    const { jobs, applications } = open();
    const ids = add(jobs, 1);
    applications.applyJobs({ selection: { ids } });
    const first = applications.claimNext()!;
    expect(applications.stop(first.id)).toBe(true);
    expect(applications.getApplication(first.id)?.state).toBe("stopped");
    expect(
      applications.applyJobs({ selection: { ids: [first.jobId] } }).queued,
    ).toBe(1);
    const retry = applications.claimNext()!;
    expect(retry).toMatchObject({ id: first.id, attempt: 2, state: "running" });
    expect(
      applications.finishPreparation({
        id: first.id,
        attempt: first.attempt,
        state: "ready",
      }),
    ).toBe(false);
    expect(
      applications.finishPreparation({
        id: retry.id,
        attempt: retry.attempt,
        state: "ready",
      }),
    ).toBe(true);
    expect(
      applications.applyJobs({ selection: { ids: [retry.jobId] } }).unchanged,
    ).toBe(1);
    // Taking the approval away moves it to To review and leaves Apply on it;
    // taking the job out of Shortlisted stops it.
    jobs.setStage([retry.jobId], "shortlisted");
    expect(applications.getApplication(retry.id)?.state).toBe("ready");
    jobs.setStage([retry.jobId], "found");
    expect(applications.getApplication(retry.id)?.state).toBe("stopped");
    expect(
      applications.applyJobs({ selection: { ids: [retry.jobId] } }).notReady,
    ).toBe(1);
  });

  it("asks a shared question once, wakes every matching application, and remembers No only in its scope", () => {
    const { jobs, applications } = open();
    applications.applyJobs({ selection: { ids: add(jobs, 4) } });
    const a = applications.claimNext()!;
    const b = applications.claimNext()!;
    const requested = applications.needsYou.request(question(a.id, a.attempt));
    expect(requested.status).toBe("needs_you");
    const same = applications.needsYou.request(
      question(b.id, b.attempt, { fieldKey: "visa", scope: { country: "us" } }),
    );
    expect(same).toEqual(requested);
    const taskId = applications.needsYou.list().rows[0]!.id;
    expect(
      applications.needsYou.answer({
        id: taskId,
        answer: "No",
        remember: true,
      }),
    ).toEqual({ resolved: true, queued: 2 });
    expect(applications.needsYou.list().rows).toEqual([]);
    const c = applications.claimNext()!;
    expect(applications.needsYou.request(question(c.id, c.attempt))).toEqual({
      status: "answered",
      answer: "No",
    });
    expect(() =>
      applications.needsYou.request(
        question(c.id, c.attempt, { input: "text" }),
      ),
    ).toThrow("answer format");
    expect(
      applications.needsYou.request(
        question(c.id, c.attempt, { scope: { country: "DE" } }),
      ).status,
    ).toBe("needs_you");
    expect(
      applications.needsYou.findAnswer("sponsorship", { country: "US" }),
    ).toBe("No");
    expect(() =>
      applications.needsYou.findAnswer("sponsorship", {
        country: "United States",
      }),
    ).toThrow("country code");
    expect(
      applications.needsYou.findAnswer("sponsorship", { country: "DE" }),
    ).toBeNull();
    expect(
      applications.needsYou.forgetAnswer("sponsorship", { country: "us" }),
    ).toBe(true);
    // Saving globally is optional; the original application's own answer persists.
    let resumed = applications.claimNext();
    while (resumed && resumed.id !== a.id) resumed = applications.claimNext();
    expect(resumed?.id).toBe(a.id);
    expect(
      applications.needsYou.request(question(resumed!.id, resumed!.attempt)),
    ).toEqual({ status: "answered", answer: "No" });
  });

  it("keeps new cards after existing cards, answers the named card, and waits for all questions before resuming", () => {
    const { jobs, applications } = open();
    applications.applyJobs({ selection: { ids: add(jobs, 2) } });
    const a = applications.claimNext()!;
    const b = applications.claimNext()!;
    applications.needsYou.request(question(a.id, a.attempt));
    const first = applications.needsYou.list({ limit: 1 }).rows[0]!;
    applications.needsYou.request(
      question(a.id, a.attempt, {
        key: "start-date",
        fieldKey: "start",
        prompt: "When can you start?",
        input: "text",
      }),
    );
    applications.needsYou.request(
      question(b.id, b.attempt, { scope: { country: "DE" } }),
    );
    expect(applications.needsYou.list({ limit: 1 }).rows[0]).toEqual(first);
    expect(
      applications.needsYou.answer({
        id: first.id,
        answer: "No",
        remember: false,
      }).queued,
    ).toBe(0);
    expect(applications.getApplication(a.id)?.state).toBe("needs_you");
    expect(applications.getApplication(b.id)?.state).toBe("needs_you");
    const start = applications.needsYou
      .list()
      .rows.find((task) => task.key === "start-date")!;
    expect(
      applications.needsYou.answer({
        id: start.id,
        answer: "Next month",
        remember: false,
      }).queued,
    ).toBe(1);
    expect(applications.stop(b.id)).toBe(true);
    expect(applications.needsYou.list().rows).toEqual([]);
    expect(
      applications.needsYou.answer({
        id: first.id,
        answer: "Yes",
        remember: true,
      }).resolved,
    ).toBe(false);
    expect(
      applications.needsYou.findAnswer("sponsorship", { country: "US" }),
    ).toBeNull();
  });

  it("persists rows beside jobs and emits changes only after a committed transaction", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "nestor-applications-"));
    folders.push(directory);
    const file = path.join(directory, "job-finder.sqlite");
    const { jobs, applications } = open(file);
    const ids = add(jobs, 1);
    const changes: JobChange[] = [];
    jobs.onChange((change) => changes.push(change));
    expect(() =>
      jobs.transaction(() => {
        applications.applyJobs({ selection: { ids } });
        expect(changes).toEqual([]);
        throw new Error("abort");
      }),
    ).toThrow("abort");
    expect(applications.listApplications().rows).toEqual([]);
    expect(changes).toEqual([]);
    applications.applyJobs({ selection: { ids } });
    expect(changes).toHaveLength(1);
    const app = applications.claimNext()!;
    applications.needsYou.request(question(app.id, app.attempt));
    jobs.close();
    const reopened = open(file);
    expect(reopened.applications.getApplication(app.id)?.state).toBe(
      "needs_you",
    );
    expect(reopened.applications.needsYou.list().rows).toHaveLength(1);
    expect(reopened.jobs.stageCounts().resume).toBe(1);
  });
  it("keeps task drafts on their exact IDs and rejects out-of-order saves", () => {
    const { jobs, applications } = open();
    applications.applyJobs({ selection: { ids: add(jobs, 2) } });
    const first = applications.claimNext()!;
    const second = applications.claimNext()!;
    const original = applications.needsYou.request(
      question(first.id, first.attempt),
    );
    const later = applications.needsYou.request(
      question(second.id, second.attempt, {
        key: "notice",
        fieldKey: "notice",
        prompt: "What is your notice period?",
        input: "text",
      }),
    );
    if (original.status !== "needs_you" || later.status !== "needs_you")
      throw new Error("Missing task");
    const memory = applications.needsYou;
    expect(
      memory.saveDraft({
        id: original.task.id,
        answer: "No",
        remember: true,
        revision: 0,
      }),
    ).toEqual({ saved: true, revision: 1 });
    expect(
      memory.saveDraft({
        id: original.task.id,
        answer: "Yes",
        remember: false,
        revision: 0,
      }),
    ).toEqual({ saved: false, revision: 1 });
    expect(memory.details(original.task.id)?.draft).toEqual({
      answer: "No",
      remember: true,
      revision: 1,
    });
    expect(memory.details(later.task.id)?.draft).toBeNull();
    expect(memory.list({ limit: 1 }).rows.map((task) => task.id)).toEqual([
      original.task.id,
    ]);
    expect(
      memory
        .list({ after: original.task.id, limit: 1 })
        .rows.map((task) => task.id),
    ).toEqual([later.task.id]);
    expect(memory.list({ text: "notice" }).rows.map((task) => task.id)).toEqual(
      [later.task.id],
    );
    expect(memory.counts().question).toBe(2);
    memory.answer({ id: original.task.id, answer: "No", remember: true });
    expect(memory.details(original.task.id)).toBeNull();
    expect(
      memory.saveDraft({
        id: original.task.id,
        answer: "Yes",
        remember: true,
        revision: 1,
      }).saved,
    ).toBe(false);
    expect(memory.counts()).toEqual({
      question: 1,
      sign_in: 0,
      captcha: 0,
      mfa: 0,
      other: 0,
      saved: 1,
      cards: 1,
      blocked: 1,
    });
  });

  it("pages, edits and forgets saved answers without changing a previous answer or another scope", () => {
    const { jobs, applications } = open();
    applications.applyJobs({ selection: { ids: add(jobs, 2) } });
    const first = applications.claimNext()!;
    const second = applications.claimNext()!;
    const memory = applications.needsYou;
    for (const [application, country] of [
      [first, "US"],
      [second, "DE"],
    ] as const) {
      const request = memory.request(
        question(application.id, application.attempt, { scope: { country } }),
      );
      if (request.status !== "needs_you") throw new Error("Missing task");
      memory.answer({ id: request.task.id, answer: "No", remember: true });
    }
    const page = memory.listAnswers({ limit: 1 });
    expect(page.total).toBe(2);
    expect(page.nextCursor).toBe(page.rows[0]!.id);
    const us = memory.savedAnswer(
      memory.listAnswers({}).rows.find((row) => row.scope.country === "US")!.id,
    )!;
    expect(us.scope.country).toBe("US");
    expect(() => memory.saveAnswer({ id: us.id, answer: "Maybe" })).toThrow(
      "valid answer",
    );
    expect(memory.saveAnswer({ id: us.id, answer: "Yes" })).toBe(true);
    expect(memory.findAnswer("sponsorship", { country: "US" })).toBe("Yes");
    expect(memory.findAnswer("sponsorship", { country: "DE" })).toBe("No");
    expect(
      memory.listAnswers({ text: "Yes" }).rows.map((row) => row.id),
    ).toEqual([us.id]);
    expect(
      memory.forgetAnswers({
        filter: { text: "sponsorship" },
        except: [us.id],
      }),
    ).toBe(1);
    expect(memory.counts().saved).toBe(1);
    expect(memory.listAnswers({ after: us.id }).rows).toEqual([]);
    expect(memory.forgetAnswers({ ids: [us.id] })).toBe(1);
    expect(memory.counts().saved).toBe(0);
    expect(memory.listAnswers({ text: "Yes" }).total).toBe(0);
  });

  it("one saved fact releases text and numeric versions, while country-dependent questions keep their scope", () => {
    const { jobs, applications } = open();
    applications.applyJobs({ selection: { ids: add(jobs, 3) } });
    const first = applications.claimNext()!,
      second = applications.claimNext()!,
      third = applications.claimNext()!;
    const memory = applications.needsYou;
    for (const [row, input, key] of [
      [first, "number", "numeric"],
      [second, "text", "textual"],
    ] as const)
      memory.request(
        question(row.id, row.attempt, {
          key,
          fieldKey: key,
          scope: {},
          prompt: "Years of analysis experience",
          input,
          reusePrompt: true,
        }),
      );
    const geographic = memory.request(
      question(third.id, third.attempt, {
        key: "sponsorship-for-specific-country",
        scope: {},
        reusePrompt: false,
      }),
    );
    memory.remember({
      key: "saved-analysis",
      scope: {},
      prompt: "Years of analysis experience",
      answer: "5",
      input: "number",
      options: [],
    });
    expect(applications.getApplication(first.id)?.state).toBe("queued");
    expect(applications.getApplication(second.id)?.state).toBe("queued");
    expect(memory.counts().question).toBe(1);
    memory.remember({
      key: "saved-sponsorship",
      scope: {},
      prompt: "Will you need visa sponsorship?",
      answer: "No",
      input: "boolean",
      options: [],
    });
    expect(applications.getApplication(third.id)?.state).toBe("needs_you");
    expect(geographic.status).toBe("needs_you");
    expect(
      memory.answersForQuestions(
        third.id,
        [
          {
            key: "sponsorship-for-specific-country",
            prompt: "Will you need visa sponsorship?",
            reusePrompt: false,
          },
        ],
        "https://jobs.example.test",
      ),
    ).toEqual([]);
  });
});

it("shares stable-key answers, kinds and proof references with Needs you and ignores unconfirmed suggestions", () => {
  const { jobs, applications } = open();
  const answers = createSavedAnswersStore(jobs);
  const first = answers.upsert({
    key: "analysis-years",
    prompt: "Years of analysis experience",
    answer: "5",
    input: "number",
    roleFamilies: ["Analysis"],
    proofEntryIds: ["proof_1"],
  });
  answers.upsert({
    key: "notice_period",
    kind: "notice_period",
    prompt: "My notice period",
    answer: "Two weeks",
  });
  answers.upsert({
    key: "suggestion",
    prompt: "Unconfirmed",
    answer: "Not mine yet",
    needsConfirmation: true,
  });
  expect(answers.get({ key: "analysis-years" })).toMatchObject({
    id: first.id,
    answer: "5",
    input: "number",
    roleFamilies: ["Analysis"],
    proofEntryIds: ["proof_1"],
  });
  expect(answers.list({ limit: 2 }).rows).toHaveLength(2);
  const matches = applications.needsYou.answersForQuestions(
    123,
    [
      {
        key: "new-question",
        prompt: "When can you start after giving notice?",
        reusePrompt: true,
        kind: "notice_period",
      },
      {
        key: "numeric",
        prompt: "Years of analysis experience",
        reusePrompt: true,
      },
    ],
    "https://replica.test",
  );
  expect(matches.map((value) => value.answer)).toEqual(["Two weeks", "5"]);
  expect(
    readSavedApplicationAnswers(jobs).map((value) => value.answer),
  ).toEqual(["5", "Two weeks", "Not mine yet"]);
  expect(
    answers.upsert({
      key: "analysis-years",
      prompt: "Years of analysis experience",
      answer: "6",
      input: "number",
    }).id,
  ).toBe(first.id);
  expect(applications.needsYou.savedAnswer(first.id)?.answer).toBe("6");
});

it("updates a posting's own handoff without changing another handoff on the same site", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 2) } });
  const first = applications.claimNext()!;
  const second = applications.claimNext()!;
  const memory = applications.needsYou;
  const request = (
    row: typeof first,
    prompt: string,
    kind: "sign_in" | "captcha" | "mfa",
  ) => {
    const requested = memory.request({
      applicationId: row.id,
      attempt: row.attempt,
      fieldKey: "site_access",
      key: "site_access",
      kind,
      scope: { siteOrigin: "https://jobs.example.test" },
      prompt,
      input: "text",
      options: [],
    });
    if (requested.status !== "needs_you")
      throw new Error("Missing access task");
    return requested.task;
  };
  const firstTask = request(first, "Sign in for the first posting", "sign_in");
  const secondTask = request(
    second,
    "Solve the second posting's challenge",
    "captcha",
  );
  const latest = request(first, "Enter the code on the first posting", "mfa");
  expect(latest.id).toBe(firstTask.id);
  expect(memory.list().rows).toMatchObject([latest, secondTask]);
  expect(memory.counts()).toMatchObject({ sign_in: 0, captcha: 1, mfa: 1 });
  expect(memory.applicationsToCheckForAccess(secondTask.id)).toEqual([
    { id: second.id, attempt: second.attempt },
  ]);
  expect(memory.completeAccess(firstTask.id, second.id)).toBe(false);
  expect(memory.completeAccess(firstTask.id, first.id)).toBe(true);
  expect(applications.getApplication(first.id)?.state).toBe("queued");
  expect(applications.getApplication(second.id)?.state).toBe("needs_you");
  expect(memory.details(secondTask.id)?.applications).toMatchObject([
    { id: second.id },
  ]);
});

it("marks each application's own page check pending until Apply claims it", () => {
  const { jobs, applications } = open();
  const ids = add(jobs, 2);
  applications.applyJobs({ selection: { ids } });
  const memory = applications.needsYou;
  const rows = ids.map((jobId) => {
    const row = applications.claimNext()!;
    applications.saveWork(row.id, {
      attempt: row.attempt,
      resumeArtifact: {
        id: `resume_${row.jobId}`,
        jobId: String(row.jobId),
        source: "original_upload",
        fileName: "resume.pdf",
        sourceDocumentId: null,
        exportArtifactId: null,
        filePath: path.resolve(`resume-${jobId}.pdf`),
        approvedAt: new Date(0).toISOString(),
      },
      execution: ApplyExecutionResultSchema.parse({
        state: "paused",
        summary: "Paused on sign-in.",
        detail: "Synthetic.",
        submittedAt: null,
        outcome: null,
        nextActionLabel: null,
      }),
      reviewCard: null,
      authorityEnvelopeId: null,
      profileDigest: "digest",
    });
    const requested = memory.request({
      applicationId: row.id,
      attempt: row.attempt,
      fieldKey: "site_access",
      key: "site_access",
      kind: "sign_in",
      scope: { siteOrigin: "https://jobs.example.test" },
      prompt: "Sign in",
      input: "text",
      options: [],
    });
    if (requested.status !== "needs_you") throw new Error("No sign-in task");
    return { ...row, taskId: requested.task.id };
  });
  const [first, second] = rows as [(typeof rows)[0], (typeof rows)[0]];
  const pending = (taskId: number) =>
    memory
      .details(taskId)!
      .applications.filter((application) => application.checkPending)
      .map((application) => application.id);
  expect(pending(first.taskId)).toEqual([]);
  expect(memory.details(first.taskId)?.checkPending).toBeUndefined();
  expect(applications.retryAccessForPerson(first.id, first.attempt)).toBe(
    true,
  );
  // Only the application handed back waits on Apply's read.
  expect(pending(first.taskId)).toEqual([first.id]);
  expect(memory.details(first.taskId)?.checkPending).toBe(true);
  expect(pending(second.taskId)).toEqual([]);
  expect(memory.details(second.taskId)?.checkPending).toBeUndefined();
  // Claimed: the page is Apply's to read now, no longer a pending hand-back.
  const claimed = applications.claimNext()!;
  expect(claimed).toMatchObject({ id: first.id, state: "running" });
  expect(memory.details(first.taskId)?.applications).toEqual([
    expect.objectContaining({ id: first.id, state: "running" }),
  ]);
  expect(pending(first.taskId)).toEqual([]);
  expect(memory.details(first.taskId)?.checkPending).toBeUndefined();
  expect(applications.claimNext()).toBeNull();
});

it("recovers each posting's instructions from a saved run linked to an old site card", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 2) } });
  const rows = [applications.claimNext()!, applications.claimNext()!];
  const origin = "https://jobs.example.test";
  const oldTask = jobs
    .sql(
      `INSERT INTO needs_you
    (kind,answer_key,country,site_origin,prompt,input,options_json,opened_at)
    VALUES ('captcha',?,'',?,'Only the first posting instructions','text','[]',1)`,
    )
    .run(`access:${origin}`, origin).lastInsertRowid;

  for (const [index, row] of rows.entries()) {
    jobs
      .sql("UPDATE applications SET state='needs_you' WHERE id=?")
      .run(row.id);
    jobs
      .sql(
        `INSERT INTO application_needs_you (application_id,attempt,field_key,task_id)
      VALUES (?,?,'site_access',?)`,
      )
      .run(row.id, row.attempt, oldTask);
    jobs
      .sql(
        `INSERT INTO application_details
      (application_id,attempt,resume_artifact_json,execution_json,profile_digest) VALUES (?,?,'{}',?,'digest')`,
      )
      .run(
        row.id,
        row.attempt,
        JSON.stringify({
          blocker: {
            userActionKind: "captcha",
            detail: `Instructions for posting ${index}`,
          },
        }),
      );
  }

  const memory = createApplicationStore(jobs).needsYou;
  expect(memory.details(Number(oldTask))).toBeNull();
  expect(memory.list().rows.map((task) => task.prompt)).toEqual(
    rows.map((_, index) => `Instructions for posting ${index}`),
  );
  for (const [index, row] of rows.entries()) {
    const [task] = memory.accessForApplication(row.id);
    expect(task?.prompt).toBe(`Instructions for posting ${index}`);
    expect(memory.details(task!.id)?.applications).toMatchObject([
      { id: row.id },
    ]);
  }
  expect(createApplicationStore(jobs).needsYou.list().rows).toEqual(
    memory.list().rows,
  );
});

it("recovers each missing CAPTCHA URL from its own blocked link or posting on restart", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 2) } });
  const rows = [applications.claimNext()!, applications.claimNext()!];
  for (const [index, row] of rows.entries()) {
    jobs.sql("UPDATE jobs SET apply_url=? WHERE id=?").run(
      `https://careers.example.test/job?id=${index}&token=expired`, row.jobId,
    );
    applications.needsYou.request({
      applicationId: row.id,
      attempt: row.attempt,
      fieldKey: "site_access",
      key: "site_access",
      kind: "captcha",
      scope: { siteOrigin: "https://careers.example.test" },
      prompt: "Complete verification.",
      input: "text",
      options: [],
      ...(index === 0 ? { blockedUrl: "https://careers.example.test/apply/first?token=expired" } : {}),
    });
  }
  const restarted = createApplicationStore(jobs).needsYou;
  const urls = rows.map((row) => restarted.accessForApplication(row.id)[0]?.pageUrl);
  expect(urls).toEqual([
    "https://careers.example.test/apply/first",
    "https://careers.example.test/job?id=1",
  ]);
  const before = restarted.list().rows;
  expect(restarted.accessForApplication(rows[0]!.id)[0]?.blockedUrl).toBe(urls[0]);
  expect(createApplicationStore(jobs).needsYou.list().rows).toEqual(before);
});

it("keeps access checks scoped to a site and does not skip another unanswered question", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 2) } });
  const rows = [applications.claimNext()!, applications.claimNext()!];
  const memory = applications.needsYou;
  const tasks = rows.map((row, index) =>
    memory.request({
      applicationId: row.id,
      attempt: row.attempt,
      fieldKey: "site_access",
      key: "access",
      kind: "captcha",
      scope: { siteOrigin: `https://site${index}.example.test` },
      prompt: "Complete the CAPTCHA",
      input: "text",
      options: [],
    }),
  );
  memory.request(question(rows[0]!.id, rows[0]!.attempt));
  expect(memory.list().total).toBe(3);
  const task = tasks[0]!;
  if (task.status !== "needs_you") throw new Error("Missing access task");
  memory.completeAccess(task.task.id, rows[0]!.id);
  expect(applications.getApplication(rows[0]!.id)?.state).toBe("needs_you");
  expect(memory.list().rows.map((task) => task.kind)).toEqual([
    "captcha",
    "question",
  ]);
  const pending = memory.list().rows.find((task) => task.kind === "question")!;
  memory.answer({ id: pending.id, answer: "No", remember: true });
  expect(applications.getApplication(rows[0]!.id)?.state).toBe("queued");
  expect(applications.getApplication(rows[1]!.id)?.state).toBe("needs_you");
});

it("knows the page of an unsent prepared form after a restart, and forgets it once sent", () => {
  const { jobs, applications } = open();
  const [id] = add(jobs, 1);
  applications.applyJobs({ selection: { ids: [id!] } });
  const row = applications.claimNext()!;
  const pageUrl = "https://jobs.example.test/apply/1";
  jobs
    .sql(
      `INSERT INTO application_details (application_id, attempt, resume_artifact_json, review_json, profile_digest)
       VALUES (?, ?, '{}', ?, 'digest')`,
    )
    .run(row.id, row.attempt, JSON.stringify({ siteLabel: "Jobs", pageUrl }));
  expect(applications.holdsFormAt(pageUrl)).toBe(true);
  expect(applications.holdsFormAt("https://jobs.example.test/other")).toBe(
    false,
  );
  jobs
    .sql("UPDATE applications SET state = 'submitted' WHERE id = ?")
    .run(row.id);
  expect(applications.holdsFormAt(pageUrl)).toBe(false);
});

it("clears a refused standalone letter, preserves an intervening edit, and is idempotent", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 1) } });
  const row = applications.claimNext()!;
  const card = {
    ...reviewFixture,
    answers: [],
    letter: {
      ...reviewFixture.letter,
      text: "Old refused text",
      fields: ["Cover letter"],
    },
  };
  jobs
    .sql(
      "INSERT INTO application_details(application_id,attempt,resume_artifact_json,review_json,profile_digest) VALUES(?,?,'{}',?,'digest')",
    )
    .run(row.id, row.attempt, JSON.stringify(card));
  const read = () =>
    JSON.parse(
      String(
        jobs
          .sql(
            "SELECT review_json FROM application_details WHERE application_id=?",
          )
          .get(row.id)?.review_json,
      ),
    ) as { letter: unknown };
  expect(
    applications.discardReviewAnswers(
      row.id,
      row.attempt + 1,
      ["Cover letter"],
      "Old refused text",
    ),
  ).toBe(false);
  expect(read().letter).not.toBeNull();
  expect(
    applications.discardReviewAnswers(
      row.id,
      row.attempt,
      ["Cover letter"],
      "Earlier snapshot",
    ),
  ).toBe(true);
  expect(read().letter).not.toBeNull();
  applications.discardReviewAnswers(
    row.id,
    row.attempt,
    ["Cover letter"],
    "Old refused text",
  );
  expect(read().letter).toBeNull();
  applications.discardReviewAnswers(
    row.id,
    row.attempt,
    ["Cover letter"],
    "Old refused text",
  );
  expect(read().letter).toBeNull();
});

it("a select-all-that-apply question takes, saves and reuses a list of options", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 2) } });
  const days = ["Monday", "Tuesday", "Wednesday"];
  const question = (row: { id: number; attempt: number }) => ({
    applicationId: row.id,
    attempt: row.attempt,
    fieldKey: "onsite",
    kind: "question" as const,
    key: "onsite-days",
    scope: {},
    prompt: "Which days could you work on site?",
    input: "multi_choice" as const,
    options: days,
  });
  const first = applications.claimNext()!;
  const asked = applications.needsYou.request(question(first));
  if (asked.status !== "needs_you") throw new Error("Expected a question");
  expect(asked.task.input).toBe("multi_choice");
  expect(applications.needsYou.list().rows[0]?.input).toBe("multi_choice");
  expect(() =>
    applications.needsYou.answer({
      id: asked.task.id,
      answer: JSON.stringify(["Monday", "Sunday"]),
      remember: true,
    }),
  ).toThrow("Choose a valid answer");
  expect(() =>
    applications.needsYou.answer({
      id: asked.task.id,
      answer: "[]",
      remember: true,
    }),
  ).toThrow("Choose a valid answer");
  applications.needsYou.answer({
    id: asked.task.id,
    answer: JSON.stringify(["Wednesday", "Monday"]),
    remember: true,
  });
  // One stored form, in the form's own order.
  const [saved] = applications.needsYou.listAnswers().rows;
  expect(saved).toMatchObject({
    input: "multi_choice",
    preview: "Monday, Wednesday",
  });
  expect(applications.needsYou.savedAnswer(saved!.id)?.answer).toBe(
    '["Monday","Wednesday"]',
  );
  const second = applications.claimNext()!;
  expect(applications.needsYou.request(question(second))).toEqual({
    status: "answered",
    answer: '["Monday","Wednesday"]',
  });
  // A single choice with the same options is another format.
  expect(() =>
    applications.needsYou.request({
      ...question(second),
      fieldKey: "onsite-single",
      input: "choice",
    }),
  ).toThrow("same answer format");
  applications.needsYou.saveAnswer({ id: saved!.id, answer: "Tuesday" });
  expect(applications.needsYou.savedAnswer(saved!.id)?.answer).toBe(
    '["Tuesday"]',
  );
});

it("semantic answer reuse offers different options while preserving drafts and a changed snapshot", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 2) } });
  const [first, second] = [
    applications.claimNext()!,
    applications.claimNext()!,
  ];
  const memory = applications.needsYou;
  const options = ["Tuesday", "Thursday"];
  const asked = memory.request(
    question(first.id, first.attempt, {
      key: "interview-v2",
      prompt: "Days available for the remote interview",
      input: "multi_choice",
      options,
      reusePrompt: true,
      scope: {},
    }),
    { reuseAnswers: false },
  );
  memory.request(
    question(second.id, second.attempt, {
      key: "different-options",
      prompt: "Days available for the remote interview",
      input: "multi_choice",
      options: ["Tuesday", "Wednesday"],
      reusePrompt: true,
      scope: {},
    }),
    { reuseAnswers: false },
  );
  if (asked.status !== "needs_you")
    throw new Error("Expected a waiting question");
  const saved = memory.remember({
    key: "interview-v1",
    prompt: "Remote interview availability",
    input: "multi_choice",
    options: [...options].reverse(),
    answer: JSON.stringify(["Tuesday"]),
    scope: {},
  });
  const candidates = memory.questionReuseCandidates();
  expect(candidates.map((row) => row.task.id)).toContain(asked.task.id);
  const snapshot = JSON.stringify(candidates);
  memory.saveDraft({
    id: asked.task.id,
    answer: JSON.stringify(["Thursday"]),
    remember: false,
    revision: 0,
  });
  expect(
    memory.resolveQuestionReuse({
      snapshot,
      matches: [
        { taskId: asked.task.id, answerId: saved.id, answer: saved.answer },
      ],
    }),
  ).toBe(0);
  expect(applications.getApplication(first.id)?.state).toBe("needs_you");
});

it("resolves a current waiting task with the checked target value across input types", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 1) } });
  const row = applications.claimNext()!;
  const memory = applications.needsYou;
  const asked = memory.request(
    question(row.id, row.attempt, {
      key: "travel-target",
      prompt: "Maximum business travel",
      input: "choice",
      options: ["None", "Up to 25%", "Up to 50%"],
      reusePrompt: true,
      scope: {},
    }),
    { reuseAnswers: false },
  );
  if (asked.status !== "needs_you") throw new Error("Waiting question missing");
  const saved = memory.remember({
    key: "travel-saved",
    prompt: "Business travel limit",
    input: "text",
    options: [],
    answer: "At most 25%",
    scope: {},
  });
  let snapshot = JSON.stringify(memory.questionReuseCandidates());
  expect(
    memory.resolveQuestionReuse({
      snapshot,
      matches: [
        { taskId: asked.task.id, answerId: saved.id, answer: "At most 25%" },
      ],
    }),
  ).toBe(0);
  snapshot = JSON.stringify(memory.questionReuseCandidates());
  expect(
    memory.resolveQuestionReuse({
      snapshot,
      matches: [
        { taskId: asked.task.id, answerId: saved.id, answer: "Up to 25%" },
      ],
    }),
  ).toBe(1);
  expect(applications.getApplication(row.id)?.state).toBe("queued");
  expect(memory.list().total).toBe(0);
  expect(memory.savedAnswer(saved.id)?.answer).toBe("At most 25%");
});

it("an unavailable pre-send check retains Ready work for explicit retry and cannot reopen an armed send", () => {
  const { jobs, applications } = open();
  const ids = add(jobs, 1);
  applications.applyJobs({ selection: { ids } });
  const first = applications.claimNext()!;
  applications.finishPreparation({
    id: first.id,
    attempt: first.attempt,
    state: "ready",
  });
  expect(
    applications.failBeforeSubmission(first.id, first.attempt + 1, "stale"),
  ).toBe(false);
  expect(
    applications.failBeforeSubmission(
      first.id,
      first.attempt,
      "Nestor could not finish checking. Try again.",
    ),
  ).toBe(true);
  expect(applications.getApplication(first.id)?.state).toBe("failed");
  expect(applications.getSubmissionReceipt(first.id)).toBeNull();
  applications.applyJobs({ selection: { ids } });
  const retry = applications.claimNext()!;
  applications.finishPreparation({
    id: retry.id,
    attempt: retry.attempt,
    state: "ready",
  });
  expect(applications.beginSubmission(retry.id, retry.attempt)).toBe(true);
  expect(
    applications.failBeforeSubmission(retry.id, retry.attempt, "cannot re-arm"),
  ).toBe(false);
  expect(applications.getApplication(retry.id)?.state).toBe("submitting");
});

it("failBeforeSubmission allows failing when prior submission_outcome_json is not_submitted and still blocks submitted, uncertain, missing, or malformed outcomes", () => {
  const { jobs, applications } = open();
  const ids = add(jobs, 5);
  applications.applyJobs({ selection: { ids } });
  const rows = ids.map(() => applications.claimNext()!);
  const [notSubmitted, uncertain, submitted, missingOutcome, malformed] = rows;

  jobs
    .sql(
      `UPDATE applications SET submission_outcome_json = '{"outcome":"not_submitted"}' WHERE id = ?`,
    )
    .run(notSubmitted!.id);
  jobs
    .sql(
      `UPDATE applications SET submission_outcome_json = '{"outcome":"outcome_uncertain"}' WHERE id = ?`,
    )
    .run(uncertain!.id);
  jobs
    .sql(
      `UPDATE applications SET submission_outcome_json = '{"outcome":"submitted"}' WHERE id = ?`,
    )
    .run(submitted!.id);
  jobs
    .sql(`UPDATE applications SET submission_outcome_json = '{}' WHERE id = ?`)
    .run(missingOutcome!.id);
  jobs
    .sql(
      `UPDATE applications SET submission_outcome_json = '{not-json' WHERE id = ?`,
    )
    .run(malformed!.id);

  expect(
    applications.failBeforeSubmission(
      notSubmitted!.id,
      notSubmitted!.attempt,
      "Pre-submit check failed on retry.",
    ),
  ).toBe(true);
  expect(applications.getApplication(notSubmitted!.id)?.state).toBe("failed");

  for (const guarded of [uncertain!, submitted!, missingOutcome!, malformed!]) {
    expect(
      applications.failBeforeSubmission(
        guarded.id,
        guarded.attempt,
        "Must not overwrite settled/uncertain send.",
      ),
    ).toBe(false);
    expect(applications.getApplication(guarded.id)?.state).toBe("running");
  }
});

it.each([
  ["submitted", "submitted", "submission_confirmed"],
  ["not_submitted", "failed", "policy_decision"],
  ["outcome_uncertain", "uncertain", "outcome_uncertain"],
] as const)(
  "projects the model's recorded %s outcome to %s without another send",
  (outcome, state, blockReason) => {
    const { jobs, applications } = open();
    applications.applyJobs(
      { selection: { ids: add(jobs, 1) } },
      "autonomous_submit",
    );
    const row = applications.claimNext()!;
    applications.beginSubmission(row.id, row.attempt);
    const at = new Date().toISOString();
    const receipt = SubmissionOutcomeRecordSchema.parse({
      id: "model_result",
      preflightId: "intent",
      idempotencyKey: "chosen_call",
      authorityEnvelopeId: "application_permission",
      authorityRevision: 1,
      jobId: String(row.jobId),
      applicationRecordId: `application_${row.id}`,
      runId: `application_run_${row.id}`,
      resultId: `application_${row.id}_attempt_${row.attempt}`,
      outcome,
      attemptedAt: at,
      verifiedAt: outcome === "outcome_uncertain" ? null : at,
      evidence: [
        {
          id: "observation",
          kind: "employer_site_state",
          observedAt: at,
          destination: {
            origin: "https://employer.example.test",
            safePath: "/apply",
          },
          artifactRefId: null,
          summary: "The application model's quoted page observation.",
        },
      ],
      retry: { eligible: false, blockReason },
      browserAction: {
        reason: "model_observed_outcome",
        detail:
          "Historical page text: " + "Example employer website. ".repeat(250),
        requestsAfterClick: [
          {
            method: "POST",
            host: "employer.example.test",
            path: "/apply",
            status: 200,
            failure: null,
            finalSubmit: true,
          },
        ],
      },
    });
    expect(applications.recordSubmission(row.id, row.attempt, receipt)).toBe(
      true,
    );
    expect(applications.getApplication(row.id)?.state).toBe(state);
    expect(
      applications.getSubmissionReceipt(row.id)?.evidence[0]?.summary,
    ).toBe("The application model's quoted page observation.");
    expect(applications.getSubmissionReceipt(row.id)?.browserAction).toEqual(
      receipt.browserAction,
    );
    const [history] = applications.history().applications;
    expect(history).toMatchObject({
      id: row.id,
      url: jobs.getJob(row.jobId)?.url,
      applyUrl: jobs.getJob(row.jobId)?.applyUrl,
    });
    expect(history?.submissionOutcome).toEqual({
      idempotencyKey: receipt.idempotencyKey,
      outcome,
      attemptedAt: at,
      verifiedAt: receipt.verifiedAt,
      evidence: [
        {
          kind: "employer_site_state",
          observedAt: at,
          destination: {
            origin: "https://employer.example.test",
            safePath: "/apply",
          },
          summary: "The application model's quoted page observation.",
        },
      ],
    });
  },
);

it("history includes all application records and tracker interviews with provenance, without inferring missing history", () => {
  const { jobs, applications } = open();
  expect(applications.history()).toEqual({ applications: [], tracker: [] });
  const ids = add(jobs, 2);
  applications.applyJobs({ selection: { ids } });
  const row = applications.claimNext()!;
  applications.finishPreparation({
    id: row.id,
    attempt: row.attempt,
    state: "failed",
    error: "Site refused",
  });
  const at = Date.parse("2026-09-03T10:00:00Z");
  jobs
    .sql(
      "UPDATE tracker SET status='rejected',status_at=?,applied_at=? WHERE job_id=?",
    )
    .run(at, at - 86400000, row.jobId);
  jobs
    .sql(
      "INSERT INTO tracker_events (job_id,kind,at,title,body) VALUES (?,'interview',?,'Platform interview','Met the team')",
    )
    .run(row.jobId, at);
  const history = applications.history();
  expect(history.applications).toHaveLength(2);
  expect(history.applications).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        source: "applications",
        id: row.id,
        state: "failed",
        submittedAt: null,
        submissionOutcome: null,
      }),
    ]),
  );
  const tracked = history.tracker.find((entry) => entry.jobId === row.jobId);
  expect(tracked).toMatchObject({
    source: "tracker",
    jobId: row.jobId,
    status: "rejected",
    statusAt: "2026-09-03T10:00:00.000Z",
  });
  expect(tracked?.events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "interview",
        title: "Platform interview",
        body: "Met the team",
      }),
    ]),
  );
});

it("reads only the changed journal and reuses the ledger across Apply progress and review writes", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 3) } });
  const running = applications.claimNext()!;
  const stopped = applications.claimNext()!;
  jobs
    .sql("UPDATE applications SET state='uncertain' WHERE id=?")
    .run(stopped.id);
  jobs
    .sql(
      `INSERT INTO application_details(application_id,attempt,resume_artifact_json,profile_digest,review_json)
    SELECT id,attempt,'{}','','{}' FROM applications`,
    )
    .run();
  applications.history();
  const gets = vi.spyOn(StatementSync.prototype, "get");
  const reads = vi.spyOn(StatementSync.prototype, "all");
  try {
    jobs
      .sql("INSERT INTO application_attempt_progress VALUES (?,?, '{}')")
      .run(running.id, running.attempt);
    applications.history();
    jobs
      .sql(
        "UPDATE application_details SET review_json=? WHERE application_id=?",
      )
      .run(
        JSON.stringify({ pageUrl: "https://example.test/jobs/1234" }),
        running.id,
      );
    expect(applications.getSubmissionReceipt(running.id)).toBeNull();
    expect(applications.needsYou.counts().applicationActions).toBe(1);
    applications.history();
    const queries = (statements: unknown[]) =>
      statements.map((statement) => (statement as StatementSync).sourceSQL);
    expect(
      queries(gets.mock.contexts).filter((query) =>
        query.includes("execution_json"),
      ),
    ).toHaveLength(1);
    expect(
      queries(reads.mock.contexts).filter((query) =>
        /execution_json|FROM send_outcomes|FROM send_keys/u.test(query),
      ),
    ).toEqual([]);
  } finally {
    gets.mockRestore();
    reads.mockRestore();
  }
  resetJobStore(jobs);
  expect(applications.history()).toEqual({ applications: [], tracker: [] });
  expect(applications.needsYou.counts().applicationActions).toBeUndefined();
});

it("refreshes journal URLs independently of live steps and tracker edits, including rollback and reopen", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-history-"));
  folders.push(folder);
  const file = path.join(folder, "jobs.sqlite");
  const { jobs, applications } = open(file);
  applications.applyJobs({ selection: { ids: add(jobs, 1) } });
  const row = applications.claimNext()!;
  const asked = applications.needsYou.request(question(row.id, row.attempt));
  if (asked.status !== "needs_you") throw new Error("Missing question");
  const page = (n: number) => `https://example.test/jobs/${1000 + n}/apply`;
  const review = (n: number) => JSON.stringify({ pageUrl: page(n) });
  const read = () => applications.history().applications[0]!;
  expect(read().recordedUrls).toBeUndefined();
  jobs
    .sql(
      `INSERT INTO application_details
    (application_id,attempt,resume_artifact_json,profile_digest,execution_json,review_json)
    VALUES (?,?,'{}','',?,?)`,
    )
    .run(
      row.id,
      row.attempt,
      JSON.stringify({
        stepReceipts: [{ kind: "intermediate", url: page(1) }],
      }),
      review(2),
    );
  const edit =
    "UPDATE application_details SET review_json=? WHERE application_id=?";
  expect(read().recordedUrls).toEqual([page(2), page(1)]);
  expect(() =>
    jobs.transaction(() => {
      jobs.sql(edit).run(review(3), row.id);
      expect(read().recordedUrls).toEqual([page(3), page(1)]);
      throw new Error("abort");
    }),
  ).toThrow("abort");
  // A subsequent write must not reuse the revision seen inside the rollback.
  jobs.sql(edit).run(review(4), row.id);
  expect(read().recordedUrls).toEqual([page(4), page(1)]);
  applications.needsYou.park({ taskIds: [asked.task.id], parked: true });
  jobs
    .sql(
      `INSERT INTO tracker_events(job_id,kind,at,title,body,place)
    VALUES (?,'note',1,'First','Initial note','Here'),(?,'note',2,'Second',NULL,NULL)`,
    )
    .run(row.jobId, row.jobId);
  expect(read().openSteps).toMatchObject([{ parked: true }]);
  applications.needsYou.park({ taskIds: [asked.task.id], parked: false });
  jobs.sql("UPDATE tracker_events SET body='Fresh note' WHERE at=1").run();
  const history = applications.history();
  expect(history.applications[0]?.openSteps).toMatchObject([{ parked: false }]);
  expect(history.tracker[0]?.events).toMatchObject([
    { title: "Second", body: null, place: null },
    { title: "First", body: "Fresh note", place: "Here" },
  ]);
  const peer = open(file).jobs;
  peer.sql(edit).run(review(5), row.id);
  expect(read().recordedUrls).toEqual([page(5), page(1)]);
  peer.close();
  jobs.close();
  const reopened = open(file);
  expect(reopened.applications.history().applications[0]?.recordedUrls).toEqual(
    [page(5), page(1)],
  );
  reopened.jobs
    .sql("DELETE FROM application_details WHERE application_id=?")
    .run(row.id);
  expect(
    reopened.applications.history().applications[0]?.recordedUrls,
  ).toBeUndefined();
});

it("keeps the current ledger revision across review edits, rollback, Undo and confirmation", () => {
  const { jobs, applications } = open();
  applications.applyJobs({ selection: { ids: add(jobs, 1) } });
  const row = applications.claimNext()!;
  const at = "2026-12-01T10:00:00.000Z";
  const receipts = (
    ["outcome_uncertain", "not_submitted", "submitted"] as const
  ).map((outcome) =>
    SubmissionOutcomeRecordSchema.parse({
      id: `receipt_${outcome}`,
      preflightId: "preflight",
      idempotencyKey: "press",
      authorityEnvelopeId: "envelope",
      authorityRevision: 1,
      jobId: String(row.jobId),
      applicationRecordId: `application_${row.id}`,
      runId: `application_run_${row.id}`,
      resultId: `application_${row.id}_attempt_${row.attempt}`,
      outcome,
      attemptedAt: at,
      verifiedAt: outcome === "outcome_uncertain" ? null : at,
      evidence: [
        {
          id: "evidence",
          kind: "operator_confirmation",
          observedAt: at,
          destination: {
            origin: "https://example.test",
            safePath: "/jobs/1234",
          },
          artifactRefId: null,
          summary: outcome,
        },
      ],
      retry: {
        eligible: false,
        blockReason:
          outcome === "submitted"
            ? "submission_confirmed"
            : outcome === "not_submitted"
              ? "policy_decision"
              : "outcome_uncertain",
      },
    }),
  );
  for (const receipt of receipts) {
    jobs
      .sql("INSERT INTO send_outcomes(id,job_id,value) VALUES(?,?,?)")
      .run(receipt.id, receipt.jobId, JSON.stringify(receipt));
  }
  jobs
    .sql(
      `UPDATE applications SET state='uncertain', submission_outcome_json=? WHERE id=?`,
    )
    .run(JSON.stringify(receipts[0]), row.id);
  const point = (index: number) => {
    const receipt = receipts[index]!;
    jobs
      .sql(
        `INSERT INTO send_keys(id,idempotency_key,preflight_id,value)
      VALUES('key','press','preflight',?) ON CONFLICT(id) DO UPDATE SET value=excluded.value`,
      )
      .run(JSON.stringify({ outcomeId: receipt.id, outcome: receipt.outcome }));
  };
  const check = (index: number) => {
    const receipt = receipts[index]!;
    expect(applications.needsYou.counts().applicationActions ?? 0).toBe(
      index === 0 ? 1 : 0,
    );
    expect(applications.getSubmissionReceipt(row.id)).toEqual(receipt);
    expect(
      applications.history().applications[0]?.submissionOutcome?.outcome,
    ).toBe(receipt.outcome);
  };
  point(1);
  check(1);
  expect(() =>
    jobs.transaction(() => {
      point(0);
      check(0);
      throw new Error("abort");
    }),
  ).toThrow("abort");
  check(1);
  point(0);
  check(0);
  jobs
    .sql(
      `INSERT INTO application_details(application_id,attempt,resume_artifact_json,profile_digest,review_json)
    VALUES (?,?,'{}','','{}')`,
    )
    .run(row.id, row.attempt);
  check(0);
  point(2);
  check(2);
  jobs
    .sql(
      `UPDATE applications SET state='submitted', submitted_at=?, submission_outcome_json=? WHERE id=?`,
    )
    .run(Date.parse(at), JSON.stringify(receipts[2]), row.id);
  point(0);
  check(2);
});

it("Fit groups history by exact employer keys, omits junk labels, and includes recorded outcomes", () => {
  const { jobs } = open();
  const at = "2026-11-23T12:00:00.000Z";
  const time = Date.parse(at);
  const capReason = "The employer allows one application per 90 days.";
  const junk = [
    "Remote",
    "Remote, Inc.",
    "Unknown",
    "AI",
    "A.I.",
    "Privacy Policy",
  ];
  const historyRows = [
    { company: "Camunda Services GmbH", state: "submitted" },
    { company: "Camunda Ltd.", state: "stopped", reason: capReason },
    { company: "Camunda", state: "uncertain", reason: "Send unconfirmed" },
    { company: "Camunda", state: "failed", reason: "Site unavailable" },
    {
      company: "Camunda",
      state: "stopped",
      reason: "That posting closed",
      closed: true,
    },
    { company: "Camunda Academy", state: "submitted" },
    { company: "Stripe, Inc.", state: "submitted", closed: true },
    { company: "Doit", state: "submitted" },
    { company: "DoiT", state: "stopped", reason: capReason },
    { company: "Doit", state: "stopped", reason: capReason },
    ...junk.map((company) => ({ company, state: "submitted" })),
  ];
  const ids = add(jobs, historyRows.length, "found");
  const setCompany = jobs.sql("UPDATE jobs SET company=? WHERE id=?");
  const insert = jobs.sql(
    `INSERT INTO applications (job_id, mode, state, queued_at, updated_at, submitted_at, error, posting_closed)
     VALUES (?, 'confirm_before_submit', ?, ?, ?, ?, ?, ?)`,
  );
  historyRows.forEach(({ company, state, reason, closed }, index) => {
    const id = ids[index]!;
    setCompany.run(company, id);
    insert.run(
      id,
      state,
      time,
      time,
      state === "submitted" ? time : null,
      reason ?? null,
      closed ? 1 : 0,
    );
  });
  jobs
    .sql("UPDATE jobs SET title=?, apply_url=? WHERE id=?")
    .run(
      "Fintech engineer",
      "https://jobs.example.test/fintech-doit/1",
      ids[7]!,
    );
  jobs
    .sql("UPDATE jobs SET title=?, apply_url=? WHERE id=?")
    .run("Cloud engineer", "https://jobs.example.test/cloud-doit/2", ids[8]!);
  const posting = (index: number) => {
    const { company, title, url, applyUrl } = jobs.getJob(ids[index]!)!;
    return { company, title, url, applyUrl };
  };

  expect(
    readFitCompanyApplicationHistory(jobs, [
      "Camunda",
      "Camunda Europe",
      "Stripe",
      "DoiT",
      ...junk,
    ]),
  ).toEqual(
    new Map([
      [
        "camunda",
        {
          priorSends: [{ ...posting(0), submittedAt: at }],
          priorStops: [{ ...posting(1), updatedAt: at, reason: capReason }],
          recordedOutcomes: [
            {
              ...posting(4),
              state: "closed",
              postingClosed: true,
              updatedAt: at,
              reason: "That posting closed",
            },
            {
              ...posting(3),
              state: "failed",
              updatedAt: at,
              reason: "Site unavailable",
            },
            {
              ...posting(2),
              state: "uncertain",
              updatedAt: at,
              reason: "Send unconfirmed",
            },
          ],
        },
      ],
      [
        "stripe",
        { priorSends: [{ ...posting(6), submittedAt: at }], priorStops: [] },
      ],
      [
        "doit",
        {
          priorSends: [{ ...posting(7), submittedAt: at }],
          priorStops: [9, 8].map((index) => ({
            ...posting(index),
            updatedAt: at,
            reason: capReason,
          })),
        },
      ],
    ]),
  );
});

it.each(["submit", "ledger", "person", "skip", "stop preparation"] as const)(
  "queues found, shortlisted and approved fits for the normalized employer after %s",
  (outcome) => {
    const { jobs, applications } = open();
    const ids = add(jobs, 6);
    const [original, found, shortlisted, hidden, approved, unrelated] = ids as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const companies = [
      "Camunda Services G.M.B.H.",
      "Camunda",
      "CAMUNDA Europe Ltd.",
      "Camunda",
      "Camunda",
      "Camunda Academy",
    ];
    companies.forEach((company, index) =>
      jobs
        .sql("UPDATE jobs SET company=? WHERE id=?")
        .run(company, ids[index]!),
    );
    jobs.setStage([found, unrelated], "found");
    jobs.setStage([shortlisted], "shortlisted");
    jobs.setStage([hidden], "hidden");
    jobs.setFit(
      ids.map((id) => ({
        id,
        score: 52,
        summary: "Earlier fit",
        reasons: [],
        gaps: [],
      })),
    );
    applications.applyJobs({ selection: { ids: [original] } });
    const row = applications.claimNext()!;
    const changes: JobChange[] = [];
    jobs.onChange((change) => {
      if (change.cause === "application_fit") {
        changes.push(change);
        expect(jobs.db.isTransaction).toBe(false);
        expect(jobs.getJob(found)?.fitStale).toBe(true);
        expect(jobs.getJob(shortlisted)?.fitStale).toBe(false);
      }
    });
    const at = "2026-12-01T10:00:00.000Z";
    const reason = "This employer accepts only three applications in 60 days.";
    const stopped = outcome === "skip" || outcome === "stop preparation";
    if (outcome === "skip") {
      expect(applications.skip(row.id, row.attempt, reason)).toBe(true);
      expect(applications.skip(row.id, row.attempt, reason)).toBe(false);
    } else if (outcome === "stop preparation") {
      const stop = {
        id: row.id,
        attempt: row.attempt,
        state: "stopped",
        error: reason,
      } as const;
      expect(applications.finishPreparation(stop)).toBe(true);
      expect(applications.finishPreparation(stop)).toBe(false);
    } else {
      const receipt = SubmissionOutcomeRecordSchema.parse({
        id: "employer-cap-receipt",
        preflightId: "preflight",
        idempotencyKey: "send",
        authorityEnvelopeId: "permission",
        authorityRevision: 1,
        jobId: String(row.jobId),
        applicationRecordId: `application_${row.id}`,
        runId: `application_run_${row.id}`,
        resultId: `application_${row.id}_attempt_${row.attempt}`,
        outcome: "submitted",
        attemptedAt: at,
        verifiedAt: at,
        evidence: [
          {
            id: "employer",
            kind: "employer_site_state",
            observedAt: at,
            destination: {
              origin: "https://jobs.example.test",
              safePath: "/thanks",
            },
            artifactRefId: null,
            summary: "The employer confirmed receipt.",
          },
        ],
        retry: { eligible: false, blockReason: "submission_confirmed" },
      });
      if (outcome === "submit") {
        applications.beginSubmission(row.id, row.attempt);
        expect(
          applications.recordSubmission(row.id, row.attempt, receipt),
        ).toBe(true);
      } else if (outcome === "ledger") {
        expect(
          applications.followSendLedger(row.id, row.attempt, receipt),
        ).toBe(true);
      } else {
        expect(applications.reportSendByPerson(row.id, receipt)).toBe(true);
      }
    }
    // Only unapplied `found` siblings are view-deferred (fit_stale=4);
    // shortlisted/resume/applied rows stay locked against mid-lifecycle rescore drift.
    expect(jobs.unscoredJobIds(10)).toEqual([]);
    expect(
      jobs.sql("SELECT fit_stale FROM jobs WHERE id=?").get(found),
    ).toEqual({ fit_stale: 4 });
    expect(
      jobs.listJobs({ stage: "found" }).rows.find((item) => item.id === found)
        ?.fitStale,
    ).toBe(false);
    expect(jobs.getJob(found)).toMatchObject({
      fitScore: 52,
      fitSummary: "Earlier fit",
      fitStale: true,
    });
    for (const id of [shortlisted, approved, original, hidden, unrelated])
      expect(jobs.getJob(id)?.fitStale).toBe(false);
    expect(changes).toHaveLength(1);
    expect(changes[0]?.stages).toEqual(["found"]);
    expect(changes[0]?.ids).toEqual([found]);
    // Viewing the deferred found sibling promotes ONLY it into unscoredJobIds.
    expect(jobs.requestDeferredFits([found, shortlisted, approved])).toEqual([
      found,
    ]);
    expect(jobs.unscoredJobIds(10)).toEqual([found]);
    const facts = readFitCompanyApplicationHistory(jobs, ["Camunda"]).get(
      "camunda",
    );
    expect(facts?.priorSends.map(({ submittedAt }) => submittedAt)).toEqual(
      stopped ? [] : [at],
    );
    expect(facts?.priorStops.map((stop) => stop.reason)).toEqual(
      stopped ? [reason] : [],
    );
  },
);

it("carries dated posting reads into Fit without treating them as applications or company restrictions", () => {
  const { jobs } = open();
  const [one, two, three, four] = add(jobs, 4, "found") as [
    number,
    number,
    number,
    number,
  ];
  jobs.sql("UPDATE jobs SET company='Cloudwear' WHERE id<>?").run(four);
  const at = "2026-12-10T12:00:00.000Z";
  const save = jobs.sql(
    `INSERT INTO resumes(job_id, state, level, updated_at, posting_result_json, error, recoverable_read)
     VALUES (?, 'failed', 'tailored', ?, ?, ?, ?)`,
  );
  const reason = "The first read showed remote work. ".repeat(11);
  const detail = "The form requires residency in Norway.";
  const result = JSON.stringify({
    category: "place",
    reason: reason + detail + " Contact office@example.test",
  });
  save.run(one, Date.parse(at), result, null, 0);
  save.run(
    two,
    Date.parse(at),
    "null",
    "The posting is closed: writer error",
    0,
  );
  save.run(three, Date.parse(at), null, "The posting is closed: offline", 1);
  save.run(four, Date.parse(at), result, null, 0);
  const current = () =>
    readFitCompanyApplicationHistory(jobs, ["Cloudwear"]).get("cloudwear");
  const observed = current();
  expect(observed).toMatchObject({
    priorSends: [],
    priorStops: [],
    priorPostingReads: [
      {
        company: "Cloudwear",
        title: "Engineer 0",
        url: "https://jobs.example.test/0",
        applyUrl: null,
        updatedAt: at,
        category: "place",
      },
    ],
  });
  expect(observed?.priorPostingReads?.[0]?.reason).toContain(detail);
  expect(JSON.stringify(observed)).not.toContain("office@example.test");
  jobs.sql("UPDATE resumes SET state='ready' WHERE job_id=?").run(one);
  expect(current()).toBeUndefined();
});

it("readFitCompanyApplicationHistory includes dispositions, send_outcomes, recorded form URLs, tracker outcomes, and legal-form aliases", () => {
  const { jobs, applications } = open();
  const [
    sentNoApplyUrl,
    blockedAlias,
    failedQuota,
    ledgerDecline,
    trackedReject,
  ] = add(jobs, 5, "found") as [number, number, number, number, number];
  const at = "2026-12-01T12:00:00.000Z";
  const time = Date.parse(at);

  jobs
    .sql("UPDATE jobs SET company=?, title=?, url=?, apply_url=NULL WHERE id=?")
    .run(
      "Soundsnap",
      "Senior Full-Stack Engineer / Technical Lead",
      "https://himalayas.test/companies/soundsnap/jobs/tech-lead",
      sentNoApplyUrl,
    );
  jobs
    .sql("UPDATE jobs SET company=?, title=? WHERE id=?")
    .run(
      "Proxify AB",
      "Senior Fullstack Developer (React.js / Node.js)",
      blockedAlias,
    );
  jobs
    .sql("UPDATE jobs SET company=?, title=? WHERE id=?")
    .run("Camunda Services GmbH", "Forward Deployed Engineer", failedQuota);
  jobs
    .sql("UPDATE jobs SET company=?, title=? WHERE id=?")
    .run("Hostaway", "Senior Backend Engineer", ledgerDecline);
  jobs
    .sql("UPDATE jobs SET company=?, title=? WHERE id=?")
    .run("Proxify", "Senior AI Engineer", trackedReject);

  // 1. Submitted application with apply_url=NULL but recorded URLs in application_details
  const sentAppId = (
    jobs
      .sql(
        `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at, submitted_at)
         VALUES (?, 'autonomous_submit', 'submitted', 1, ?, ?, ?) RETURNING id`,
      )
      .get(sentNoApplyUrl, time, time, time) as { id: number }
  ).id;
  jobs
    .sql(
      `INSERT INTO application_details (application_id, attempt, resume_artifact_json, execution_json, review_json, profile_digest)
       VALUES (?, 1, '{}', ?, ?, 'digest')`,
    )
    .run(
      sentAppId,
      JSON.stringify({
        stepReceipts: [
          {
            kind: "final",
            url: "https://soundsnap.careers-page.test/jobs/15260662-5778-4c65-a2f7-e831a0dbbb71/apply",
          },
        ],
      }),
      JSON.stringify({
        pageUrl:
          "https://soundsnap.careers-page.test/jobs/15260662-5778-4c65-a2f7-e831a0dbbb71/apply?utm_source=himalayas",
      }),
    );

  // 2. Proxify AB blocked disposition
  jobs
    .sql(
      `INSERT INTO applications (job_id, mode, state, disposition, queued_at, updated_at, error)
       VALUES (?, 'autonomous_submit', 'needs_you', 'blocked', ?, ?, ?)`,
    )
    .run(
      blockedAlias,
      time,
      time,
      "Proxify blocks a new application from this account.",
    );

  // 3. Camunda failed send with company-wide limit
  jobs
    .sql(
      `INSERT INTO applications (job_id, mode, state, queued_at, updated_at, error)
       VALUES (?, 'autonomous_submit', 'failed', ?, ?, ?)`,
    )
    .run(
      failedQuota,
      time,
      time,
      "We limit submissions to 2 per person within a 30-day period.",
    );

  // 4. send_outcomes with superseded uncertain + settled not_submitted evidence
  jobs
    .sql(
      `INSERT INTO send_outcomes (id, job_id, value)
       VALUES (?, ?, ?), (?, ?, ?)`,
    )
    .run(
      "out_uncertain",
      String(ledgerDecline),
      JSON.stringify({
        outcome: "outcome_uncertain",
        attemptedAt: at,
        idempotencyKey: "idem_1",
        preflightId: "pf_1",
        evidence: [{ summary: "Uncertain before refresh." }],
      }),
      "out_not_submitted",
      String(ledgerDecline),
      JSON.stringify({
        outcome: "not_submitted",
        attemptedAt: at,
        idempotencyKey: "idem_1",
        preflightId: "pf_1",
        evidence: [
          {
            summary:
              "<script>noise()</script>You've already applied for this job.",
            destination: {
              origin: "https://hostaway.recruitee.test",
              safePath: "/o/senior-backend-engineer",
            },
          },
        ],
      }),
    );

  // 5. Tracker rejection + event under Proxify (alias of Proxify AB)
  jobs
    .sql(
      `INSERT INTO tracker (job_id, status, status_at, applied_at)
       VALUES (?, 'rejected', ?, NULL)`,
    )
    .run(trackedReject, time);
  jobs
    .sql(
      `INSERT INTO tracker_events (job_id, kind, at, title, body)
       VALUES (?, 'note', ?, 'Cooldown', 'Reapply after 6 months')`,
    )
    .run(trackedReject, time);

  const history = readFitCompanyApplicationHistory(jobs, [
    "Soundsnap",
    "Proxify",
    "Camunda",
    "Hostaway",
  ]);

  expect(history.get("soundsnap")?.priorSends).toEqual([
    expect.objectContaining({
      company: "Soundsnap",
      applyUrl: null,
      submittedAt: at,
      recordedUrls: [
        "https://soundsnap.careers-page.test/jobs/15260662-5778-4c65-a2f7-e831a0dbbb71/apply",
      ],
    }),
  ]);
  expect(
    applications.history().applications.find((row) => row.id === sentAppId)
      ?.recordedUrls,
  ).toEqual([
    "https://soundsnap.careers-page.test/jobs/15260662-5778-4c65-a2f7-e831a0dbbb71/apply",
  ]);

  expect(history.get("proxify")?.recordedOutcomes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        company: "Proxify AB",
        state: "blocked",
        disposition: "blocked",
        reason: "Proxify blocks a new application from this account.",
      }),
      expect.objectContaining({
        company: "Proxify",
        state: "tracker:rejected",
        evidence: ["Cooldown: Reapply after 6 months"],
      }),
    ]),
  );

  expect(history.get("camunda")?.recordedOutcomes).toEqual([
    expect.objectContaining({
      company: "Camunda Services GmbH",
      state: "failed",
      reason: "We limit submissions to 2 per person within a 30-day period.",
    }),
  ]);

  expect(history.get("hostaway")?.recordedOutcomes).toEqual([
    expect.objectContaining({
      company: "Hostaway",
      state: "not_submitted",
      recordedUrls: [
        "https://hostaway.recruitee.test/o/senior-backend-engineer",
      ],
      evidence: ["You've already applied for this job."],
    }),
  ]);
});

it("sanitizes tracker mailbox/verification text and strips URL credentials from Fit and Apply history", () => {
  const { jobs, applications } = open();
  const [jobId, ledgerOnlyJobId] = add(jobs, 2, "found") as [number, number];
  const at = "2026-12-01T12:00:00.000Z";
  const time = Date.parse(at);

  jobs
    .sql("UPDATE jobs SET company=?, title=?, url=?, apply_url=? WHERE id=?")
    .run(
      "SecureCo",
      "Staff Security Engineer",
      "https://user:supersecret@board.test/jobs/123?id=42&token=tok_abc&code=999111&auth=a1&key=k1&secret=s1&sig=g1&session=sess1&jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig123&password=pw1",
      "https://alice:hunter2@ats.secureco.test/jobs/456?id=77&token=secret_tok&session_id=s99#access_token=frag",
      jobId,
    );
  jobs
    .sql("UPDATE jobs SET company=?, title=? WHERE id=?")
    .run("SecureCo", "Platform Engineer", ledgerOnlyJobId);

  const appId = (
    jobs
      .sql(
        `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at, submitted_at)
         VALUES (?, 'autonomous_submit', 'submitted', 1, ?, ?, ?) RETURNING id`,
      )
      .get(jobId, time, time, time) as { id: number }
  ).id;
  jobs
    .sql(
      `INSERT INTO application_details (application_id, attempt, resume_artifact_json, execution_json, review_json, profile_digest)
       VALUES (?, 1, '{}', ?, ?, 'digest')`,
    )
    .run(
      appId,
      JSON.stringify({
        stepReceipts: [
          {
            kind: "final",
            url: "https://bob:pass123@ats.secureco.test/jobs/789/apply?id=88&token=t1&code=123456&secret=sec&sig=sigval&jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig999",
          },
        ],
      }),
      JSON.stringify({
        pageUrl: "https://mail.google.com/mail/u/0/#inbox/private-thread",
      }),
    );

  jobs
    .sql(
      `UPDATE tracker SET status = 'replied', status_at = ?, applied_at = ?
       WHERE job_id = ?`,
    )
    .run(time, time, jobId);
  jobs
    .sql(
      `INSERT INTO tracker_events (job_id, kind, at, title, body)
       VALUES (?, 'reply', ?, 'Mailbox reply', ?),
              (?, 'note', ?, 'Verification note', ?)`,
    )
    .run(
      jobId,
      time,
      "From: recruiter@secureco.test\nSubject: Your code 482913\nDear Ebrar, your verification code is 482913. Private mailbox body.",
      jobId,
      time + 1,
      "Sent verification code 991822 to hr@secureco.test from https://mail.google.com/mail/u/0/#inbox/abc and https://u:p@ats.secureco.test/jobs/456?id=77&token=leak",
    );

  // Ledger-only outcome_uncertain and failed rows with EMPTY evidence stay preserved with their own outcome & attemptedAt.
  const uncertainAt = "2026-12-01T14:00:00.000Z";
  const failedAt = "2026-12-01T15:00:00.000Z";
  jobs
    .sql(
      `INSERT INTO send_outcomes (id, job_id, value)
       VALUES (?, ?, ?), (?, ?, ?)`,
    )
    .run(
      "out_empty_uncertain",
      String(ledgerOnlyJobId),
      JSON.stringify({
        outcome: "outcome_uncertain",
        attemptedAt: uncertainAt,
        idempotencyKey: "idem_empty_u",
        preflightId: "pf_empty_u",
        evidence: [],
      }),
      "out_empty_failed",
      String(ledgerOnlyJobId),
      JSON.stringify({
        outcome: "failed",
        attemptedAt: failedAt,
        idempotencyKey: "idem_empty_f",
        preflightId: "pf_empty_f",
        evidence: [],
      }),
    );

  const fitHistory = readFitCompanyApplicationHistory(jobs, ["SecureCo"]);
  const serializedFit = JSON.stringify(fitHistory.get("secureco"));
  for (const forbidden of [
    "supersecret",
    "hunter2",
    "pass123",
    "tok_abc",
    "secret_tok",
    "999111",
    "482913",
    "991822",
    "recruiter@secureco.test",
    "hr@secureco.test",
    "mail.google.com",
    "Private mailbox body",
    "eyJhbGciOiJIUzI1NiJ9",
    "token=",
    "secret=",
    "session=",
    "password=",
  ]) {
    expect(serializedFit).not.toContain(forbidden);
  }
  expect(fitHistory.get("secureco")?.priorSends[0]).toMatchObject({
    url: "https://board.test/jobs/123?id=42",
    applyUrl: "https://ats.secureco.test/jobs/456?id=77",
    recordedUrls: ["https://ats.secureco.test/jobs/789/apply?id=88"],
  });

  // Apply history also strips credentials from url, applyUrl, recordedUrls, and tracker events.
  const fullHistory = applications.history();
  const appHistory = fullHistory.applications.find((row) => row.id === appId);
  expect(appHistory).toMatchObject({
    url: "https://board.test/jobs/123?id=42",
    applyUrl: "https://ats.secureco.test/jobs/456?id=77",
    recordedUrls: ["https://ats.secureco.test/jobs/789/apply?id=88"],
  });
  const serializedHistory = JSON.stringify(fullHistory);
  for (const forbidden of [
    "u:p@",
    "482913",
    "991822",
    "recruiter@secureco.test",
    "hr@secureco.test",
    "mail.google.com",
    "Private mailbox body",
    "eyJhbGciOiJIUzI1NiJ9",
    "token=",
    "secret=",
    "session=",
    "password=",
  ]) {
    expect(serializedHistory).not.toContain(forbidden);
  }

  // Ledger-only outcome_uncertain and failed entries with empty evidence are both preserved.
  expect(fitHistory.get("secureco")?.recordedOutcomes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        company: "SecureCo",
        title: "Platform Engineer",
        state: "uncertain",
        outcome: "outcome_uncertain",
        attemptedAt: uncertainAt,
        updatedAt: uncertainAt,
      }),
      expect.objectContaining({
        company: "SecureCo",
        title: "Platform Engineer",
        state: "failed",
        outcome: "failed",
        attemptedAt: failedAt,
        updatedAt: failedAt,
      }),
    ]),
  );
});

it("recordSubmission keeps an existing specific apply_url when receipt has no destination and never registers intermediate Continue receipts", () => {
  const { jobs, applications } = open();
  const specificApplyUrl = "https://careers.acme.test/jobs/2000";
  const earlierContinueUrl = "https://careers.acme.test/jobs/999/apply";
  const [jobId] = jobs.saveFoundJobs({
    searchId: "s1",
    jobs: [
      {
        title: "Staff Engineer",
        company: "Acme",
        location: "Remote",
        workModes: ["remote"],
        url: "https://board.test/jobs/acme-2000",
        applyUrl: specificApplyUrl,
        sourceId: "board",
        sourceLabel: "Board",
        sourceJobId: "acme-2000",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Build systems.",
      },
    ],
  }).added;
  approveOriginalResumesForTests(jobs, [jobId!]);
  applications.applyJobs({ selection: { ids: [jobId!] } });
  const row = applications.claimNext()!;
  jobs
    .sql(
      `INSERT INTO application_details (application_id, attempt, resume_artifact_json, execution_json, review_json, profile_digest)
       VALUES (?, ?, '{}', ?, ?, 'digest')`,
    )
    .run(
      row.id,
      row.attempt,
      JSON.stringify({
        stepReceipts: [
          { kind: "continue", url: earlierContinueUrl },
          { kind: "final", url: "https://careers.acme.test/jobs/2000/apply" },
        ],
      }),
      JSON.stringify({ pageUrl: "https://careers.acme.test/jobs/2000/apply" }),
    );
  expect(applications.beginSubmission(row.id, row.attempt)).toBe(true);
  const at = "2026-12-01T12:00:00.000Z";
  expect(
    applications.recordSubmission(
      row.id,
      row.attempt,
      SubmissionOutcomeRecordSchema.parse({
        id: "outcome_no_dest",
        preflightId: "pf_no_dest",
        idempotencyKey: "idem_no_dest",
        authorityEnvelopeId: "env_no_dest",
        authorityRevision: 1,
        jobId: String(jobId),
        applicationRecordId: `application_${row.id}`,
        runId: `application_run_${row.id}`,
        resultId: `application_${row.id}_attempt_${row.attempt}`,
        outcome: "submitted",
        attemptedAt: at,
        verifiedAt: at,
        evidence: [
          {
            id: "ev_generic",
            kind: "employer_site_state",
            observedAt: at,
            destination: {
              origin: "https://careers.acme.test",
              safePath: "/apply",
            },
            artifactRefId: null,
            summary: "Application submitted.",
          },
        ],
        retry: { eligible: false, blockReason: "submission_confirmed" },
      }),
    ),
  ).toBe(true);

  expect(jobs.getJob(jobId!)?.applyUrl).toBe(specificApplyUrl);
  const keys = (
    jobs.sql("SELECT key FROM job_keys WHERE job_id = ?").all(jobId!) as {
      key: string;
    }[]
  ).map((entry) => entry.key);
  expect(keys).not.toContain("url:careers.acme.test/jobs/999");
});

it.each(["block", "closed", "failed_submission"] as const)(
  "invalidates normalized employer fits after %s",
  (kind) => {
    const { jobs, applications } = open();
    const [original, sibling, unrelated] = add(jobs, 3) as [
      number,
      number,
      number,
    ];
    jobs
      .sql("UPDATE jobs SET company=? WHERE id=?")
      .run("Proxify AB", original);
    jobs.sql("UPDATE jobs SET company=? WHERE id=?").run("Proxify", sibling);
    jobs.sql("UPDATE jobs SET company=? WHERE id=?").run("OtherCo", unrelated);
    jobs.setStage([sibling, unrelated], "found");
    jobs.setFit(
      [sibling, unrelated].map((id) => ({
        id,
        score: 70,
        summary: "Earlier fit",
        reasons: [],
        gaps: [],
      })),
    );
    applications.applyJobs({ selection: { ids: [original] } });
    const row = applications.claimNext()!;
    if (kind === "block") {
      expect(
        applications.block(
          row.id,
          row.attempt,
          "Employer blocks this account.",
        ),
      ).toBe(true);
    } else if (kind === "closed") {
      expect(
        applications.finishPreparation({
          id: row.id,
          attempt: row.attempt,
          state: "closed",
          error: "Posting removed.",
        }),
      ).toBe(true);
    } else {
      applications.beginSubmission(row.id, row.attempt);
      expect(
        applications.recordSubmission(
          row.id,
          row.attempt,
          SubmissionOutcomeRecordSchema.parse({
            id: "failed-quota-receipt",
            preflightId: "pf_quota",
            idempotencyKey: "idem_quota",
            authorityEnvelopeId: "env_quota",
            authorityRevision: 1,
            jobId: String(row.jobId),
            applicationRecordId: `application_${row.id}`,
            runId: `application_run_${row.id}`,
            resultId: `application_${row.id}_attempt_${row.attempt}`,
            outcome: "not_submitted",
            attemptedAt: "2026-12-01T12:00:00.000Z",
            verifiedAt: null,
            evidence: [
              {
                id: "ev_1",
                kind: "employer_site_state",
                observedAt: "2026-12-01T12:00:00.000Z",
                destination: {
                  origin: "https://jobs.example.test",
                  safePath: "/apply",
                },
                artifactRefId: null,
                summary: "Employer quota exceeded.",
              },
            ],
            browserAction: {
              reason: "model_observed_outcome",
              detail: "Employer quota exceeded.",
              requestsAfterClick: [],
            },
            retry: { eligible: false, blockReason: "policy_decision" },
          }),
        ),
      ).toBe(true);
    }
    expect(jobs.getJob(sibling)?.fitStale).toBe(true);
    expect(jobs.getJob(unrelated)?.fitStale).toBe(false);
  },
);

it("traces the invalidated job IDs and the application that triggered them", () => {
  const { jobs, applications } = open();
  const [original, sibling, other] = add(jobs, 3) as [number, number, number];
  jobs
    .sql("UPDATE jobs SET company='Test Studio' WHERE id IN (?, ?)")
    .run(original, sibling);
  jobs.setStage([sibling, other], "found");
  jobs.setFit(
    [sibling, other].map((id) => ({
      id,
      score: 52,
      summary: "",
      reasons: [],
      gaps: [],
    })),
  );
  applications.applyJobs({ selection: { ids: [original] } });
  const application = applications.claimNext()!;
  const directory = mkdtempSync(
    path.join(tmpdir(), "nestor-fit-invalidation-"),
  );
  folders.push(directory);
  const previousTraceDir = process.env.NESTOR_RUN_TRACE_DIR;
  process.env.NESTOR_RUN_TRACE_DIR = directory;
  try {
    expect(
      applications.skip(
        application.id,
        application.attempt,
        "Employer cooldown",
      ),
    ).toBe(true);
    const events = readFileSync(
      path.join(directory, `events-${process.pid}.jsonl`),
      "utf8",
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const invalidations = events.filter(
      ({ event }) => event === "fit_employer_invalidated",
    );
    expect(invalidations).toHaveLength(1);
    const [invalidation] = invalidations;
    expect(invalidation?.company).toBe("Test Studio");
    expect(invalidation?.count).toBe(1);
    expect(invalidation?.triggerApplicationId).toBe(application.id);
    expect(invalidation?.jobIds).toEqual([sibling]);
    expect(jobs.getJob(original)?.fitStale).toBe(false);
    expect(jobs.getJob(sibling)?.fitStale).toBe(true);
    expect(jobs.getJob(other)?.fitStale).toBe(false);
  } finally {
    if (previousTraceDir === undefined) delete process.env.NESTOR_RUN_TRACE_DIR;
    else process.env.NESTOR_RUN_TRACE_DIR = previousTraceDir;
  }
});

it.each(["Remote, Inc.", "A.I."])(
  "does not invalidate fit for the ambiguous employer %s",
  (company) => {
    const { jobs, applications } = open();
    const [original, found] = add(jobs, 2) as [number, number];
    jobs.sql("UPDATE jobs SET company=?").run(company);
    jobs.setStage([found], "found");
    jobs.setFit([{ id: found, score: 52, summary: "", reasons: [], gaps: [] }]);
    applications.applyJobs({ selection: { ids: [original] } });
    const row = applications.claimNext()!;
    expect(
      applications.skip(row.id, row.attempt, "Recorded eligibility blocker"),
    ).toBe(true);
    expect(jobs.getJob(found)?.fitStale).toBe(false);
  },
);

it.each(["filter", "page"] as const)(
  "keeps blocker-stopped, active and sent applications out of bulk Apply by %s",
  (scope) => {
    const { jobs, applications } = open();
    const ids = add(jobs, 8);
    const [
      skipped,
      legacy,
      active,
      submitted,
      cancelled,
      failed,
      newJob,
      reportedUnsent,
    ] = ids as [number, number, number, number, number, number, number, number];
    applications.applyJobs({ selection: { ids: [skipped] } });
    const row = applications.claimNext()!;
    expect(
      applications.skip(row.id, row.attempt, "Employer cooldown applies."),
    ).toBe(true);
    const insert = jobs.sql(
      `INSERT INTO applications
       (job_id, mode, state, queued_at, updated_at, submitted_at, error, submission_outcome_id)
       VALUES (?, 'confirm_before_submit', ?, 0, 0, ?, ?, ?)`,
    );
    insert.run(
      legacy,
      "stopped",
      null,
      "An employer-wide cap was reached.",
      null,
    );
    insert.run(active, "ready", null, null, null);
    insert.run(submitted, "submitted", 1, null, "submitted");
    insert.run(
      cancelled,
      "stopped",
      null,
      "Stopped before submitting (reason not recorded in earlier build).",
      null,
    );
    insert.run(failed, "failed", null, "The site did not load.", null);
    insert.run(
      reportedUnsent,
      "stopped",
      null,
      "You reported that this application was not sent.",
      "not-sent",
    );

    const resumes = createResumeStore(jobs);
    const filter = JobFilterSchema.parse({ stage: "resume" });
    const eligible = [cancelled, failed, newJob, reportedUnsent];
    expect(resumes.countReady(filter)).toBe(ids.length);
    expect(resumes.countReady(filter, true)).toBe(eligible.length);
    expect(resumes.bulkApplyReadyIds(ids)).toEqual(new Set(eligible));
    const result = applications.applyJobs({
      selection: scope === "filter" ? { filter } : { ids },
      bulk: true,
    });
    expect(result.queuedJobIds.toSorted((a, b) => a - b)).toEqual(eligible);
    expect(result).toMatchObject({ unchanged: 0, notReady: 0, skipped: [] });
    expect(
      applications
        .forJobs([skipped, legacy, active, submitted])
        .map((item) => item.state),
    ).toEqual(["skipped", "stopped", "ready", "submitted"]);
    expect(
      applications.applyJobs({ selection: { ids: [legacy] } }).queuedJobIds,
    ).toEqual([legacy]);
  },
);

it("listWorkInState returns all rows beyond 16 by default while honoring an explicit limit", () => {
  const { jobs, applications } = open();
  const ids = add(jobs, 19);
  applications.applyJobs({ selection: { ids } });
  expect(applications.listWorkInState("queued")).toHaveLength(19);
  expect(applications.listWorkInState("queued", null)).toHaveLength(19);
  expect(applications.listWorkInState("queued", 5)).toHaveLength(5);
});

it("recordSubmission persists the human-readable failure reason on model-observed failed sends", () => {
  const { jobs, applications } = open();
  const [jobId] = add(jobs, 1);
  applications.applyJobs({ selection: { ids: [jobId!] } });
  const row = applications.claimNext()!;
  applications.beginSubmission(row.id, row.attempt);
  const at = "2026-12-01T10:00:00.000Z";
  const receipt = SubmissionOutcomeRecordSchema.parse({
    id: "failed_cooling_limit",
    preflightId: "preflight_cooling_limit",
    idempotencyKey: "call_cooling_limit",
    authorityEnvelopeId: "env_cooling_limit",
    authorityRevision: 1,
    jobId: String(row.jobId),
    applicationRecordId: `application_${row.id}`,
    runId: `application_run_${row.id}`,
    resultId: `application_${row.id}_attempt_${row.attempt}`,
    outcome: "not_submitted",
    attemptedAt: at,
    verifiedAt: at,
    evidence: [
      {
        id: "ev_cooling_limit",
        kind: "employer_site_state",
        observedAt: at,
        destination: {
          origin: "https://jobs.example.test",
          safePath: "/apply",
        },
        artifactRefId: null,
        summary:
          "Employer rejected the application due to a 30-day cooling limit.",
      },
    ],
    retry: { eligible: false, blockReason: "policy_decision" },
    browserAction: {
      reason: "model_observed_outcome",
      detail: "Submit clicked",
      requestsAfterClick: [],
    },
  });
  expect(applications.recordSubmission(row.id, row.attempt, receipt)).toBe(
    true,
  );
  expect(applications.getApplication(row.id)).toMatchObject({
    state: "failed",
    error: "Employer rejected the application due to a 30-day cooling limit.",
  });
});

it("always persists a non-empty fallback error when transitioning an application to failed", () => {
  const { jobs, applications } = open();
  const ids = add(jobs, 3);
  applications.applyJobs({ selection: { ids } });

  // 1. recordSubmission -> failed with no evidence, blank fallbackError, and null detail
  const row1 = applications.claimNext()!;
  applications.beginSubmission(row1.id, row1.attempt);
  const at = "2026-12-01T10:00:00.000Z";
  const emptyReceipt = SubmissionOutcomeRecordSchema.parse({
    id: "failed_empty_detail",
    preflightId: "preflight_empty_detail",
    idempotencyKey: "call_empty_detail",
    authorityEnvelopeId: "env_empty_detail",
    authorityRevision: 1,
    jobId: String(row1.jobId),
    applicationRecordId: `application_${row1.id}`,
    runId: `application_run_${row1.id}`,
    resultId: `application_${row1.id}_attempt_${row1.attempt}`,
    outcome: "not_submitted",
    attemptedAt: at,
    verifiedAt: at,
    evidence: [],
    retry: { eligible: false, blockReason: "policy_decision" },
    browserAction: {
      reason: "model_observed_outcome",
      requestsAfterClick: [],
    },
  });
  expect(
    applications.recordSubmission(row1.id, row1.attempt, emptyReceipt, "   "),
  ).toBe(true);
  expect(applications.getApplication(row1.id)).toMatchObject({
    state: "failed",
    error: "Application stopped with an unrecorded error before completion.",
  });

  // 2. finishPreparation -> failed with omitted error
  const row2 = applications.claimNext()!;
  expect(
    applications.finishPreparation({
      id: row2.id,
      attempt: row2.attempt,
      state: "failed",
    }),
  ).toBe(true);
  expect(applications.getApplication(row2.id)).toMatchObject({
    state: "failed",
    error: "Application stopped with an unrecorded error before completion.",
  });

  // 3. failBeforeSubmission -> failed with whitespace-only reason
  const row3 = applications.claimNext()!;
  expect(applications.failBeforeSubmission(row3.id, row3.attempt, "   ")).toBe(
    true,
  );
  expect(applications.getApplication(row3.id)).toMatchObject({
    state: "failed",
    error: "Application stopped with an unrecorded error before completion.",
  });
});

it("records the live applied requisition URL without breaking existing job_keys, persists resume_pdf_assets on send, and strips Select placeholder suffixes on needs_you requests", () => {
  const { jobs, applications } = open();
  const deadReqUrl =
    "https://crowdstrike.wd5.example.test/en-US/careers/job/Remote/Senior-Engineer_R30939";
  const liveReqUrl =
    "https://crowdstrike.wd5.example.test/en-US/careers/job/Remote/Senior-Engineer_R30940/apply";
  const [jobId] = jobs.saveFoundJobs({
    searchId: "s1",
    jobs: [
      {
        title: "Senior Engineer",
        company: "CrowdStrike",
        location: "Remote",
        workModes: ["remote"],
        url: "https://board.example.test/jobs/crowdstrike-senior",
        applyUrl: deadReqUrl,
        sourceId: "board",
        sourceLabel: "Board",
        sourceJobId: "cs-1",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Build security platforms.",
      },
    ],
  }).added;
  approveOriginalResumesForTests(jobs, [jobId!]);
  applications.applyJobs({ selection: { ids: [jobId!] } });
  const row = applications.claimNext()!;

  // Strip trailing " — Select..." placeholder suffix when requesting a needs_you question.
  const asked = applications.needsYou.request({
    applicationId: row.id,
    attempt: row.attempt,
    fieldKey: "work_country",
    kind: "question",
    key: "work_country",
    scope: {},
    prompt: "Country of residence — Select...",
    input: "choice",
    options: ["Albania", "Germany"],
  });
  expect(asked.status).toBe("needs_you");
  if (asked.status === "needs_you") {
    expect(asked.task.prompt).toBe("Country of residence");
    applications.needsYou.answer({
      id: asked.task.id,
      answer: "Albania",
      remember: false,
    });
  }

  const attempt2 = applications.claimNext()!;
  const pdfSha = "c".repeat(64);
  const pdfPath = "/profile/documents/resumes/generated/tailored-cs.pdf";
  expect(
    applications.setResumeArtifact(
      attempt2.id,
      attempt2.attempt,
      {
        id: "resume_art_cs",
        jobId: String(jobId),
        source: "tailored_export",
        sourceDocumentId: null,
        exportArtifactId: "exp_cs",
        fileName: "tailored-cs.pdf",
        filePath: pdfPath,
        sha256: pdfSha,
        approvedAt: null,
        level: "tailored",
      },
      "digest-cs",
    ),
  ).toBe(true);

  expect(applications.beginSubmission(attempt2.id, attempt2.attempt)).toBe(
    true,
  );
  const at = "2026-12-01T12:00:00.000Z";
  const receipt = SubmissionOutcomeRecordSchema.parse({
    id: "outcome_cs_live",
    preflightId: "preflight_cs_live",
    idempotencyKey: "call_cs_live",
    authorityEnvelopeId: "env_cs",
    authorityRevision: 1,
    jobId: String(jobId),
    applicationRecordId: `application_${attempt2.id}`,
    runId: `application_run_${attempt2.id}`,
    resultId: `application_${attempt2.id}_attempt_${attempt2.attempt}`,
    outcome: "submitted",
    attemptedAt: at,
    verifiedAt: at,
    evidence: [
      {
        id: "ev_cs_live",
        kind: "employer_site_state",
        observedAt: at,
        destination: {
          origin: "https://crowdstrike.wd5.example.test",
          safePath: "/en-US/careers/job/Remote/Senior-Engineer_R30940/apply",
        },
        artifactRefId: null,
        summary: "Thank you for applying to R30940.",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });

  expect(
    applications.recordSubmission(attempt2.id, attempt2.attempt, receipt),
  ).toBe(true);

  // jobs.apply_url updated to the live requisition URL, while old + new keys are both kept!
  expect(jobs.getJob(jobId!)?.applyUrl).toBe(liveReqUrl);
  expect(jobs.findKnownUrls([deadReqUrl, liveReqUrl])).toEqual([
    deadReqUrl,
    liveReqUrl,
  ]);

  expect(
    applications.getResumeArtifact(attempt2.id, attempt2.attempt - 1),
  ).toBeNull();
  expect(applications.resumePathsByHash(jobId!, pdfSha)).toEqual([pdfPath]);
  expect(applications.resumePathsByHash(jobId! + 1, pdfSha)).toEqual([]);
  // Uploaded tailored resume PDF asset persisted in resume_pdf_assets!
  expect(
    jobs
      .sql("SELECT path, sha256 FROM resume_pdf_assets WHERE job_id = ?")
      .get(jobId!),
  ).toEqual({ path: pdfPath, sha256: pdfSha });
});

it.each(["setResumeArtifact", "saveWork"] as const)(
  "%s preserves the earlier send's PDF reference across a retry and restart",
  (writeMethod) => {
    const folder = mkdtempSync(path.join(tmpdir(), "nestor-resume-archive-"));
    folders.push(folder);
    const dbPath = path.join(folder, "job-finder.sqlite");
    const { jobs, applications } = open(dbPath);
    applications.applyJobs({ selection: { ids: add(jobs, 1) } });
    const first = applications.claimNext()!;
    const artifact: ApplicationResumeArtifact = {
      id: "first-resume",
      jobId: String(first.jobId),
      source: "tailored_export",
      sourceDocumentId: null,
      exportArtifactId: "first-export",
      fileName: "resume.pdf",
      filePath: path.join(folder, "first", "resume.pdf"),
      sha256: "a".repeat(64),
      approvedAt: null,
      level: "tailored",
      textContent: "Earlier resume",
    };
    expect(
      applications.setResumeArtifact(
        first.id,
        first.attempt,
        artifact,
        "profile",
      ),
    ).toBe(true);
    const at = "2026-12-01T12:00:00.000Z";
    const receipt = SubmissionOutcomeRecordSchema.parse({
      id: "uncertain",
      preflightId: "first-preflight",
      idempotencyKey: "first-press",
      authorityEnvelopeId: "authority",
      authorityRevision: 1,
      jobId: String(first.jobId),
      applicationRecordId: `application_${first.id}`,
      runId: `application_run_${first.id}`,
      resultId: `application_${first.id}_attempt_${first.attempt}`,
      outcome: "outcome_uncertain",
      attemptedAt: at,
      verifiedAt: null,
      evidence: [],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    expect(
      applications.recordUnsettledSend(first.id, first.attempt, receipt),
    ).toBe(true);
    applications.recoverPreparation();
    const retry = applications.claimNext()!;
    const replacement = {
      ...artifact,
      id: "later-resume",
      filePath: path.join(folder, "later", artifact.fileName),
      sha256: "b".repeat(64),
      level: "aggressive" as const,
    };
    const saved =
      writeMethod === "setResumeArtifact"
        ? applications.setResumeArtifact(
            retry.id,
            retry.attempt,
            replacement,
            "profile",
          )
        : applications.saveWork(retry.id, {
            attempt: retry.attempt,
            resumeArtifact: replacement,
            profileDigest: "profile",
            execution: ApplyExecutionResultSchema.parse({
              state: "ready",
              summary: "Ready",
              detail: "Ready",
              submittedAt: null,
              outcome: null,
              nextActionLabel: "Open form",
            }),
            reviewCard: null,
            authorityEnvelopeId: null,
          });
    expect(saved).toBe(true);
    expect(applications.getResumeArtifact(first.id)).toEqual(replacement);
    expect(
      applications.resumePathsByHash(first.jobId, artifact.sha256!),
    ).toContain(artifact.filePath);
    expect(createResumeStore(jobs).pdfPathsInUse()).toContain(
      artifact.filePath,
    );
    expect(applications.block(retry.id, retry.attempt, "Check the site.")).toBe(
      true,
    );

    jobs.close();
    stores.splice(stores.indexOf(jobs), 1);
    const { applications: resumed } = open(dbPath);
    expect(resumed.getResumeArtifact(first.id, first.attempt)).toEqual(
      artifact,
    );
    expect(
      resumed.findResumeArtifact(
        first.id,
        artifact.id,
        retry.attempt,
        artifact.sha256!,
      ),
    ).toEqual(artifact);
    expect(
      resumed.findResumeArtifact(
        first.id,
        artifact.id,
        retry.attempt,
        replacement.sha256,
      ),
    ).toBeNull();
    expect(
      resumed.resolveUncertainSend(first.id, {
        ...receipt,
        id: "confirmed",
        outcome: "submitted",
        verifiedAt: at,
        retry: { eligible: false, blockReason: "submission_confirmed" },
        evidence: [
          {
            id: "site",
            kind: "employer_site_state",
            observedAt: at,
            destination: {
              origin: "https://jobs.example.test",
              safePath: "/thanks",
            },
            artifactRefId: null,
            summary: "Application received.",
          },
        ],
      }),
    ).toBe(true);
    const { jobs: reconciled } = open(dbPath);
    expect(
      reconciled
        .sql("SELECT path, sha256 FROM resume_pdf_assets WHERE job_id = ?")
        .all(first.jobId),
    ).toEqual([{ path: artifact.filePath, sha256: artifact.sha256 }]);
  },
);

it("pins a send's resume digest to that exact preflight, press and job", () => {
  const { jobs, applications } = open();
  const digest = "AB".repeat(32);
  jobs
    .sql(
      "INSERT INTO send_preflights (id, idempotency_key, value) VALUES (?, ?, ?)",
    )
    .run(
      "preflight_sent",
      "press_sent",
      JSON.stringify({ jobId: "11", resumeSha256: digest }),
    );
  jobs
    .sql(
      "INSERT INTO send_preflights (id, idempotency_key, value) VALUES (?, ?, ?)",
    )
    .run(
      "preflight_later",
      "press_later",
      JSON.stringify({ jobId: "11", resumeSha256: "cd".repeat(32) }),
    );
  const receipt = (preflightId: string, idempotencyKey: string, jobId = "11") =>
    ({ preflightId, idempotencyKey, jobId }) as Parameters<
      typeof applications.getSendResumeHash
    >[0];
  expect(
    applications.getSendResumeHash(receipt("preflight_sent", "press_sent")),
  ).toBe(digest.toLowerCase());
  // A later preflight never stands in for the consumed press.
  expect(
    applications.getSendResumeHash(receipt("preflight_later", "press_sent")),
  ).toBeNull();
  expect(
    applications.getSendResumeHash(
      receipt("preflight_sent", "press_sent", "12"),
    ),
  ).toBeNull();
});

it("reads historical PDF assets by job and send time, newest first", () => {
  const { jobs, applications } = open();
  const [jobId, otherId] = add(jobs, 2) as [number, number];
  const older = path.resolve("older.pdf");
  const latest = path.resolve("latest.pdf");
  const later = path.resolve("later.pdf");
  const other = path.resolve("other.pdf");
  const digest = "ab".repeat(32);
  const insert = jobs.sql(
    "INSERT INTO resume_pdf_assets (job_id, path, approved_at, sha256) VALUES (?, ?, ?, ?)",
  );
  insert.run(jobId, older, 100, digest);
  insert.run(jobId, latest, 200, digest.toUpperCase());
  insert.run(jobId, later, 300, digest);
  insert.run(otherId, other, 200, digest);

  expect(applications.resumePdfAssetsThrough(jobId, 200)).toEqual([
    { filePath: latest, sha256: digest },
    { filePath: older, sha256: digest },
  ]);
  expect(applications.resumePdfAssetsThrough(jobId, 99)).toEqual([]);
  expect(applications.resumePathsByHash(jobId, digest)).toEqual(
    [older, latest, later].sort(),
  );
});

it("finds a digest in application details before an asset row was written", () => {
  const { jobs, applications } = open();
  const [jobId, otherId] = add(jobs, 2) as [number, number];
  applications.applyJobs({ selection: { ids: [jobId] } });
  const row = applications.claimNext()!;
  const filePath = path.resolve("prepared.pdf");
  const sha256 = "cd".repeat(32);
  expect(
    applications.setResumeArtifact(
      row.id,
      row.attempt,
      {
        id: "prepared",
        jobId: String(jobId),
        source: "tailored_export",
        fileName: "prepared.pdf",
        sourceDocumentId: null,
        exportArtifactId: null,
        filePath,
        sha256,
        approvedAt: null,
      },
      "profile",
    ),
  ).toBe(true);

  expect(applications.resumePathsByHash(jobId, sha256)).toEqual([filePath]);
  expect(applications.resumePathsByHash(otherId, sha256)).toEqual([]);
  expect(applications.resumePathsByHash(jobId, "ab".repeat(32))).toEqual([]);
});

it("answering one Needs you question resumes only waiting applications across restart without waking unrelated applications, while keeping saved-answer reuse", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-scoped-wakeup-"));
  folders.push(folder);
  const file = path.join(folder, "job-store.sqlite");
  const first = open(file);
  const savedAnswerEvents: JobChange[] = [];
  first.jobs.onChange((change) => {
    if (change.cause === "saved_answers") savedAnswerEvents.push(change);
  });

  // 4 jobs: Qatium (asks Spanish), SharedQatium (shares Spanish question),
  // Canonical (asks unrelated high school math grade & open-source essay),
  // LaterApp (starts later and reuses the saved Spanish answer).
  const ids = add(first.jobs, 4);
  const [qatiumJob, sharedJob, canonicalJob, laterJob] = ids as [
    number,
    number,
    number,
    number,
  ];
  first.applications.applyJobs({
    selection: { ids: [qatiumJob, sharedJob, canonicalJob] },
  });
  const qatium = first.applications.claimNext()!;
  const shared = first.applications.claimNext()!;
  const canonical = first.applications.claimNext()!;

  const qatiumAsk = first.applications.needsYou.request(
    question(qatium.id, qatium.attempt, {
      fieldKey: "spanish",
      key: "spanish_proficiency",
      scope: {},
      prompt: "Do you speak Spanish?",
      input: "boolean",
      reusePrompt: false,
      askReason: { kind: "no_source", detail: "Not in profile." },
    }),
    { reuseAnswers: false },
  );
  if (qatiumAsk.status !== "needs_you")
    throw new Error("Expected Qatium card.");

  // A second application waiting on the same question shares the task.
  first.applications.needsYou.request(
    question(shared.id, shared.attempt, {
      fieldKey: "spanish",
      key: "spanish_proficiency",
      scope: {},
      prompt: "Do you speak Spanish?",
      input: "boolean",
      reusePrompt: false,
      askReason: { kind: "no_source", detail: "Not in profile." },
    }),
    { reuseAnswers: false },
  );

  // Unrelated application (Canonical) waiting on completely different questions.
  const canonicalAsk = first.applications.needsYou.request(
    question(canonical.id, canonical.attempt, {
      fieldKey: "high_school_math",
      key: "canonical_high_school_math_grade",
      scope: {},
      prompt: "What was your high school mathematics grade?",
      input: "text",
      reusePrompt: false,
      askReason: { kind: "no_source", detail: "Not in profile." },
    }),
    { reuseAnswers: false },
  );
  if (canonicalAsk.status !== "needs_you")
    throw new Error("Expected Canonical card.");

  const answered = first.applications.needsYou.answer({
    id: qatiumAsk.task.id,
    answer: "Yes",
    remember: true,
  });
  expect(answered).toEqual({ resolved: true, queued: 2 });
  expect(savedAnswerEvents.length).toBeGreaterThanOrEqual(1);

  // Before restart: Canonical must NOT be claimable even once factsRecheck settles.
  const settledEligible = {
    settledBy: Date.now() + 60_000,
    activeIds: [] as number[],
  };
  expect(
    first.applications.hasClaimableWork(new Set(), {
      ...settledEligible,
      activeIds: [qatium.id, shared.id],
    }),
  ).toBe(false);
  expect(first.applications.getApplication(qatium.id)?.state).toBe("queued");
  expect(first.applications.getApplication(shared.id)?.state).toBe("queued");
  expect(first.applications.getApplication(canonical.id)?.state).toBe(
    "needs_you",
  );

  // Simulate process restart by closing and reopening the SQLite store.
  first.jobs.close();
  stores.splice(stores.indexOf(first.jobs), 1);

  const reopened = open(file);
  const firstClaim = reopened.applications.claimNext(
    new Set(),
    settledEligible,
  );
  const secondClaim = reopened.applications.claimNext(
    new Set(),
    settledEligible,
  );
  expect([firstClaim?.id, secondClaim?.id].sort()).toEqual(
    [qatium.id, shared.id].sort(),
  );
  // Canonical MUST NOT wake after restart!
  expect(
    reopened.applications.hasClaimableWork(new Set(), settledEligible),
  ).toBe(false);
  expect(
    reopened.applications.claimNext(new Set(), settledEligible),
  ).toBeNull();
  expect(reopened.applications.getApplication(canonical.id)?.state).toBe(
    "needs_you",
  );

  // Saved-answer reuse remains intact for a later application C.
  reopened.applications.applyJobs({ selection: { ids: [laterJob] } });
  const later = reopened.applications.claimNext(new Set(), settledEligible)!;
  expect(later.id).not.toBe(canonical.id);
  const reusable = readSavedApplicationAnswers(reopened.jobs);
  expect(
    reusable.some(
      (entry) =>
        entry.question === "Do you speak Spanish?" && entry.answer === "Yes",
    ),
  ).toBe(true);
  expect(
    reopened.applications.needsYou.request(
      question(later.id, later.attempt, {
        fieldKey: "spanish",
        key: "spanish_proficiency",
        scope: {},
        prompt: "Do you speak Spanish?",
        input: "boolean",
        reusePrompt: false,
      }),
    ),
  ).toEqual({ status: "answered", answer: "Yes" });
});

it("standalone creation, edits and forgetting saved answers leave unrelated applications paused across restart", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-scoped-remember-"));
  folders.push(folder);
  const file = path.join(folder, "job-store.sqlite");
  const first = open(file);
  const ids = add(first.jobs, 2);
  first.applications.applyJobs({ selection: { ids } });
  const app1 = first.applications.claimNext()!;
  const app2 = first.applications.claimNext()!;

  const ask1 = first.applications.needsYou.request(
    question(app1.id, app1.attempt, {
      fieldKey: "sponsorship",
      key: "sponsorship",
      scope: { country: "US" },
      prompt: "Will you need visa sponsorship?",
      input: "boolean",
      reusePrompt: false,
      askReason: { kind: "no_source", detail: "Not in profile." },
    }),
    { reuseAnswers: false },
  );
  if (ask1.status !== "needs_you") throw new Error("Expected ask1 card.");
  first.applications.needsYou.request(
    question(app2.id, app2.attempt, {
      fieldKey: "high_school_math",
      key: "canonical_high_school_math_grade",
      scope: {},
      prompt: "What was your high school mathematics grade?",
      input: "text",
      reusePrompt: false,
      askReason: { kind: "no_source", detail: "Not in profile." },
    }),
    { reuseAnswers: false },
  );

  // Answering app1 with remember:true saves the answer and only wakes app1;
  // forgetting that saved answer later must not wake app2.
  first.applications.needsYou.answer({
    id: ask1.task.id,
    answer: "No",
    remember: true,
  });
  expect(
    first.applications.needsYou.forgetAnswer("sponsorship", { country: "US" }),
  ).toBe(true);

  const eligible = {
    settledBy: Date.now() + 60_000,
    activeIds: [] as number[],
  };
  expect(first.applications.claimNext(new Set(), eligible)?.id).toBe(app1.id);
  expect(first.applications.claimNext(new Set(), eligible)).toBeNull();
  expect(first.applications.getApplication(app2.id)?.state).toBe("needs_you");

  // A standalone edit is still a saved answer. No link connects contact
  // hours to the question about a grade.
  const contact = first.applications.needsYou.remember({
    key: "contact_hours",
    prompt: "Good contact hours",
    scope: {},
    input: "text",
    options: [],
    answer: "Weekdays after 2 PM",
  });
  expect(
    first.applications.needsYou.saveAnswer({
      id: contact.id,
      answer: "Mornings",
    }),
  ).toBe(true);

  first.jobs.close();
  stores.splice(stores.indexOf(first.jobs), 1);

  const reopened = open(file);
  const eligibleAfter = {
    settledBy: Date.now() + 60_000,
    activeIds: [] as number[],
  };
  expect(reopened.applications.claimNext(new Set(), eligibleAfter)).toBeNull();
  reopened.applications.needsYou.remember({
    key: "canonical_high_school_math_grade",
    prompt: "High school math grade",
    scope: {},
    input: "text",
    options: [],
    answer: "A",
  });
  expect(reopened.applications.claimNext(new Set(), eligibleAfter)?.id).toBe(
    app2.id,
  );
});

it("answering a job-specific Needs you question on the same ATS wakes only that application and never wakes another employer with a similar prompt", () => {
  const folder = mkdtempSync(
    path.join(tmpdir(), "nestor-same-ats-distinct-key-"),
  );
  folders.push(folder);
  const file = path.join(folder, "job-store.sqlite");
  const first = open(file);
  const memory = first.applications.needsYou;
  const ids = add(first.jobs, 2);
  first.applications.applyJobs({ selection: { ids } });
  const employerA = first.applications.claimNext()!;
  const employerB = first.applications.claimNext()!;

  const askA = memory.request(
    question(employerA.id, employerA.attempt, {
      fieldKey: "why_here_a",
      key: "job_1_why_do_you_want_to_work_here",
      scope: { siteOrigin: "https://boards.greenhouse.io" },
      prompt: "Why do you want to work here?",
      input: "text",
      reusePrompt: false,
      askReason: {
        kind: "no_source",
        detail: "Job-specific motivation question.",
      },
    }),
    { reuseAnswers: false },
  );
  if (askA.status !== "needs_you") throw new Error("Expected employer A card.");

  // Second employer on the exact same ATS asks the identical prompt under its own job-specific key.
  memory.request(
    question(employerB.id, employerB.attempt, {
      fieldKey: "why_here_b",
      key: "job_2_why_do_you_want_to_work_here",
      scope: { siteOrigin: "https://boards.greenhouse.io" },
      prompt: "Why do you want to work here?",
      input: "text",
      reusePrompt: false,
      askReason: {
        kind: "no_source",
        detail: "Job-specific motivation question.",
      },
    }),
    { reuseAnswers: false },
  );

  memory.answer({
    id: askA.task.id,
    answer: "Excited about Employer A's distributed database work.",
    remember: true,
  });

  // Persist across restart and verify ONLY employerA wakes; employerB stays parked.
  first.jobs.close();
  stores.splice(stores.indexOf(first.jobs), 1);

  const reopened = open(file);
  const eligible = {
    settledBy: Date.now() + 60_000,
    activeIds: [] as number[],
  };
  expect(reopened.applications.claimNext(new Set(), eligible)?.id).toBe(
    employerA.id,
  );
  expect(reopened.applications.claimNext(new Set(), eligible)).toBeNull();
  expect(reopened.applications.getApplication(employerB.id)?.state).toBe(
    "needs_you",
  );
});

it("answering a Needs you question with remember:true wakes another application on a different ATS sharing the exact same answer_key across restart", () => {
  const folder = mkdtempSync(
    path.join(tmpdir(), "nestor-cross-ats-exact-key-"),
  );
  folders.push(folder);
  const file = path.join(folder, "job-store.sqlite");
  const first = open(file);
  const memory = first.applications.needsYou;
  const ids = add(first.jobs, 3);
  first.applications.applyJobs({ selection: { ids } });
  const greenhouseApp = first.applications.claimNext()!;
  const leverApp = first.applications.claimNext()!;
  const unrelatedApp = first.applications.claimNext()!;

  const greenhouseAsk = memory.request(
    question(greenhouseApp.id, greenhouseApp.attempt, {
      fieldKey: "spanish_gh",
      key: "spanish_proficiency",
      scope: { siteOrigin: "https://boards.greenhouse.io" },
      prompt: "Do you speak Spanish?",
      input: "boolean",
      reusePrompt: false,
      askReason: { kind: "no_source", detail: "Not in profile." },
    }),
    { reuseAnswers: false },
  );
  if (greenhouseAsk.status !== "needs_you")
    throw new Error("Expected Greenhouse card.");

  // Different ATS origin, exact same persisted answer_key.
  memory.request(
    question(leverApp.id, leverApp.attempt, {
      fieldKey: "spanish_lever",
      key: "spanish_proficiency",
      scope: { siteOrigin: "https://jobs.lever.co" },
      prompt: "Do you speak Spanish?",
      input: "boolean",
      reusePrompt: false,
      askReason: { kind: "no_source", detail: "Not in profile." },
    }),
    { reuseAnswers: false },
  );

  // Unrelated application waiting on a different question key.
  memory.request(
    question(unrelatedApp.id, unrelatedApp.attempt, {
      fieldKey: "math_grade",
      key: "canonical_math_grade",
      scope: { siteOrigin: "https://boards.greenhouse.io" },
      prompt: "What was your high school mathematics grade?",
      input: "text",
      reusePrompt: false,
      askReason: { kind: "no_source", detail: "Not in profile." },
    }),
    { reuseAnswers: false },
  );

  memory.answer({ id: greenhouseAsk.task.id, answer: "Yes", remember: true });

  // Close and reopen to prove Lever's recheck persists across restart while unrelated stays parked.
  first.jobs.close();
  stores.splice(stores.indexOf(first.jobs), 1);

  const reopened = open(file);
  const eligible = {
    settledBy: Date.now() + 60_000,
    activeIds: [] as number[],
  };
  const claimed1 = reopened.applications.claimNext(new Set(), eligible);
  const claimed2 = reopened.applications.claimNext(new Set(), eligible);
  expect([claimed1?.id, claimed2?.id].sort()).toEqual(
    [greenhouseApp.id, leverApp.id].sort(),
  );
  expect(reopened.applications.claimNext(new Set(), eligible)).toBeNull();
  expect(reopened.applications.getApplication(unrelatedApp.id)?.state).toBe(
    "needs_you",
  );
});

it("answering a reusePrompt=true card on the same ATS does not resolve or queue a distinct-key question with different options", () => {
  const { jobs, applications } = open();
  const memory = applications.needsYou;
  const ids = add(jobs, 2);
  applications.applyJobs({ selection: { ids } });
  const appA = applications.claimNext()!;
  const appB = applications.claimNext()!;
  const askA = memory.request(
    question(appA.id, appA.attempt, {
      fieldKey: "source_a",
      key: "source_a_key",
      scope: { siteOrigin: "https://boards.greenhouse.io" },
      prompt: "How did you hear about us?",
      input: "choice",
      options: ["LinkedIn", "Other"],
      reusePrompt: true,
    }),
    { reuseAnswers: false },
  );
  if (askA.status !== "needs_you") throw new Error("Expected card A.");
  const askB = memory.request(
    question(appB.id, appB.attempt, {
      fieldKey: "source_b",
      key: "source_b_key",
      scope: { siteOrigin: "https://boards.greenhouse.io" },
      prompt: "How did you hear about us?",
      input: "choice",
      options: ["Referral", "Other"],
      reusePrompt: true,
    }),
    { reuseAnswers: false },
  );
  if (askB.status !== "needs_you") throw new Error("Expected card B.");

  const res = memory.answer({
    id: askA.task.id,
    answer: "Other",
    remember: true,
  });
  expect(res).toEqual({ resolved: true, queued: 1 });
  expect(applications.getApplication(appB.id)?.state).toBe("needs_you");
  expect(memory.details(askB.task.id)).not.toBeNull();
});

it("answering and remembering Card A leaves a reworded Card B (different answer_key, same site) paused across both live answer and startup reconciliation while keeping saved-answer reuse", () => {
  const folder = mkdtempSync(
    path.join(tmpdir(), "nestor-reconcile-exact-key-"),
  );
  folders.push(folder);
  const file = path.join(folder, "job-store.sqlite");
  const first = open(file);
  const memory = first.applications.needsYou;
  const ids = add(first.jobs, 3);
  const [jobA, jobB, jobC] = ids as [number, number, number];
  first.applications.applyJobs({ selection: { ids: [jobA, jobB] } });
  const appA = first.applications.claimNext()!;
  const appB = first.applications.claimNext()!;

  const askA = memory.request(
    question(appA.id, appA.attempt, {
      fieldKey: "notice_a",
      key: "notice_period_a",
      scope: { siteOrigin: "https://boards.greenhouse.io" },
      prompt: "What is your notice period?",
      input: "text",
      reusePrompt: true,
    }),
    { reuseAnswers: false },
  );
  if (askA.status !== "needs_you") throw new Error("Expected card A.");

  const askB = memory.request(
    question(appB.id, appB.attempt, {
      fieldKey: "notice_b",
      key: "notice_period_b",
      scope: { siteOrigin: "https://boards.greenhouse.io" },
      prompt: "How much notice do you need to give?",
      input: "text",
      reusePrompt: true,
    }),
    { reuseAnswers: false },
  );
  if (askB.status !== "needs_you") throw new Error("Expected card B.");

  // Live answer+remember on Card A resolves only Card A; reworded Card B stays paused.
  expect(
    memory.answer({
      id: askA.task.id,
      answer: "30 days",
      remember: true,
    }),
  ).toEqual({ resolved: true, queued: 1 });
  expect(first.applications.getApplication(appA.id)?.state).toBe("queued");
  expect(first.applications.getApplication(appB.id)?.state).toBe("needs_you");
  expect(memory.details(askB.task.id)).not.toBeNull();

  // Startup reconciliation after reopening MUST NOT resolve or wake Card B.
  first.jobs.close();
  stores.splice(stores.indexOf(first.jobs), 1);

  const reopened = open(file);
  expect(reopened.applications.needsYou.reconcileSavedQuestions()).toBe(0);
  expect(reopened.applications.getApplication(appB.id)?.state).toBe(
    "needs_you",
  );
  expect(reopened.applications.needsYou.details(askB.task.id)).not.toBeNull();

  const eligible = {
    settledBy: Date.now() + 60_000,
    activeIds: [] as number[],
  };
  expect(reopened.applications.claimNext(new Set(), eligible)?.id).toBe(
    appA.id,
  );
  expect(reopened.applications.claimNext(new Set(), eligible)).toBeNull();

  // Saved-answer reuse during a normal application run remains intact.
  const reusable = readSavedApplicationAnswers(reopened.jobs);
  expect(
    reusable.some(
      (entry) =>
        entry.question === "What is your notice period?" &&
        entry.answer === "30 days",
    ),
  ).toBe(true);
  reopened.applications.applyJobs({ selection: { ids: [jobC] } });
  const appC = reopened.applications.claimNext(new Set(), eligible)!;
  expect(appC.id).not.toBe(appB.id);
  expect(
    reopened.applications.needsYou.request(
      question(appC.id, appC.attempt, {
        fieldKey: "notice_c",
        key: "notice_period_c",
        scope: { siteOrigin: "https://boards.greenhouse.io" },
        prompt: "How much notice do you need to give?",
        input: "text",
        reusePrompt: true,
      }),
    ),
  ).toEqual({ status: "answered", answer: "30 days" });
});

it("queues and claims shortlisted jobs without pre-written resumes when writeResumesOnShortlist is off", () => {
  const { jobs, applications } = open();
  const preferences = createPreferencesStore(jobs);
  preferences.settings.patch({ fields: { writeResumesOnShortlist: false } });
  const resumes = createResumeStore(jobs);

  const ids = jobs.saveFoundJobs({
    searchId: null,
    jobs: [1, 2, 3, 4].map((index) => ({
      title: `Engineer ${index}`,
      company: `Employer ${index}`,
      location: "Remote",
      workModes: ["remote"],
      url: `https://replica.test/jobs/ondemand-${index}`,
      applyUrl: `https://replica.test/apply/ondemand-${index}`,
      sourceId: "replica",
      sourceLabel: "Replica",
      sourceJobId: `ondemand-${index}`,
      postedAt: null,
      salaryText: null,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      seniority: null,
      employmentType: null,
      summary: null,
      description: "Build distributed services in TypeScript.",
    })),
  }).added;
  const [unwritten, queued, writing, failed] = ids;
  jobs.setStage(ids, "shortlisted");
  resumes.startWriting(queued!, "tailored");
  resumes.requeue(queued);
  resumes.startWriting(writing!, "tailored");
  resumes.startWriting(failed!, "tailored");
  resumes.failWriting(failed!, "The posting is closed.");

  const filter = JobFilterSchema.parse({ stage: "shortlisted" });
  // countReady(filter, false) strictly counts written ready resumes (used by Approve);
  // countReady(filter, true) and applyReadyIds/bulkApplyReadyIds include unwritten/queued jobs for on-demand Apply.
  expect(resumes.countReady(filter)).toBe(0);
  expect(resumes.countReady(filter, true)).toBe(2);
  expect(resumes.applyReadyIds(ids)).toEqual(new Set([unwritten!, queued!]));
  expect(resumes.bulkApplyReadyIds(ids)).toEqual(
    new Set([unwritten!, queued!]),
  );

  const firstQueue = applications.applyJobs({ selection: { ids } });
  expect(firstQueue).toMatchObject({
    queued: 2,
    unchanged: 0,
    notReady: 2,
    queuedJobIds: [unwritten, queued],
    skipped: [
      { jobId: writing, reason: "resume_waiting" },
      {
        jobId: failed,
        reason: "resume_failed",
        detail: "The posting is closed.",
      },
    ],
  });

  // Queueing the unwritten job again reports application_exists, not resume_waiting.
  const duplicateQueue = applications.applyJobs({
    selection: { ids: [unwritten!] },
  });
  expect(duplicateQueue).toMatchObject({
    queued: 0,
    unchanged: 1,
    notReady: 0,
    skipped: [{ jobId: unwritten, reason: "application_exists" }],
  });

  expect(
    new Set([applications.claimNext()?.jobId, applications.claimNext()?.jobId]),
  ).toEqual(new Set([unwritten, queued]));
  expect(applications.claimNext()).toBeNull();
});

it("readFitCompanyApplicationHistory honors effective send_outcomes revisions and preserves distinct confirmed keys", () => {
  const { jobs } = open();
  const [notSubJob, uncJob, mixedJob] = add(jobs, 3, "found") as [
    number,
    number,
    number,
  ];
  const t1 = "2026-12-01T10:00:00.000Z";
  const t2 = "2026-12-01T10:05:00.000Z";

  jobs
    .sql("UPDATE jobs SET company=?, title=? WHERE id=?")
    .run("RevFitNotSub", "Senior Engineer", notSubJob);
  jobs
    .sql("UPDATE jobs SET company=?, title=? WHERE id=?")
    .run("RevFitUncertain", "Staff Engineer", uncJob);
  jobs
    .sql("UPDATE jobs SET company=?, title=? WHERE id=?")
    .run("RevFitMixed", "Principal Engineer", mixedJob);

  const insertKey = jobs.sql(
    "INSERT INTO send_keys (id, idempotency_key, preflight_id, value) VALUES (?, ?, ?, ?)",
  );
  const insertOutcome = jobs.sql(
    "INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)",
  );

  // 1. submitted -> not_submitted via send_keys revision
  insertOutcome.run(
    "out_ns_old",
    String(notSubJob),
    JSON.stringify({
      id: "out_ns_old",
      outcome: "submitted",
      idempotencyKey: "idem_ns",
      preflightId: "pf_ns",
      attemptedAt: t1,
      verifiedAt: t1,
      evidence: [
        {
          summary: "Stale initial submission.",
          destination: {
            origin: "https://jobs.ashby.test",
            safePath: "/revfitnotsub/stale-role/application",
          },
        },
      ],
    }),
  );
  insertOutcome.run(
    "out_ns_rev",
    String(notSubJob),
    JSON.stringify({
      id: "out_ns_rev",
      outcome: "not_submitted",
      idempotencyKey: "idem_ns",
      preflightId: "pf_ns",
      attemptedAt: t1,
      verifiedAt: t2,
      evidence: [
        {
          summary: "Confirmed not submitted on employer site.",
          destination: {
            origin: "https://jobs.ashby.test",
            safePath: "/revfitnotsub/stale-role/application",
          },
        },
      ],
    }),
  );
  insertKey.run(
    "key_ns",
    "idem_ns",
    "pf_ns",
    JSON.stringify({
      id: "key_ns",
      idempotencyKey: "idem_ns",
      preflightId: "pf_ns",
      status: "resolved",
      outcomeId: "out_ns_rev",
      outcome: "not_submitted",
    }),
  );

  // 2. submitted -> outcome_uncertain via send_keys revision
  insertOutcome.run(
    "out_unc_old",
    String(uncJob),
    JSON.stringify({
      id: "out_unc_old",
      outcome: "submitted",
      idempotencyKey: "idem_unc",
      preflightId: "pf_unc",
      attemptedAt: t1,
      verifiedAt: t1,
      evidence: [
        {
          summary: "Stale optimistic submission.",
          destination: {
            origin: "https://jobs.ashby.test",
            safePath: "/revfituncertain/role/application",
          },
        },
      ],
    }),
  );
  insertOutcome.run(
    "out_unc_rev",
    String(uncJob),
    JSON.stringify({
      id: "out_unc_rev",
      outcome: "outcome_uncertain",
      idempotencyKey: "idem_unc",
      preflightId: "pf_unc",
      attemptedAt: t1,
      verifiedAt: null,
      evidence: [
        {
          summary: "Revised back to uncertain.",
          destination: {
            origin: "https://jobs.ashby.test",
            safePath: "/revfituncertain/role/application",
          },
        },
      ],
    }),
  );
  insertKey.run(
    "key_unc",
    "idem_unc",
    "pf_unc",
    JSON.stringify({
      id: "key_unc",
      idempotencyKey: "idem_unc",
      preflightId: "pf_unc",
      status: "outcome_uncertain",
      outcomeId: "out_unc_rev",
      outcome: "outcome_uncertain",
    }),
  );

  // 3. Same job with revised-away key AND distinct confirmed submitted key
  insertOutcome.run(
    "out_mix_rev_old",
    String(mixedJob),
    JSON.stringify({
      id: "out_mix_rev_old",
      outcome: "submitted",
      idempotencyKey: "idem_mix_rev",
      preflightId: "pf_mix_rev",
      attemptedAt: t1,
      verifiedAt: t1,
      evidence: [
        {
          summary: "Revised-away send.",
          destination: {
            origin: "https://jobs.ashby.test",
            safePath: "/revfitmixed/revised-away/application",
          },
        },
      ],
    }),
  );
  insertOutcome.run(
    "out_mix_rev_new",
    String(mixedJob),
    JSON.stringify({
      id: "out_mix_rev_new",
      outcome: "not_submitted",
      idempotencyKey: "idem_mix_rev",
      preflightId: "pf_mix_rev",
      attemptedAt: t1,
      verifiedAt: t2,
      evidence: [
        {
          summary: "First attempt was not submitted.",
          destination: {
            origin: "https://jobs.ashby.test",
            safePath: "/revfitmixed/revised-away/application",
          },
        },
      ],
    }),
  );
  insertKey.run(
    "key_mix_rev",
    "idem_mix_rev",
    "pf_mix_rev",
    JSON.stringify({
      id: "key_mix_rev",
      idempotencyKey: "idem_mix_rev",
      preflightId: "pf_mix_rev",
      status: "resolved",
      outcomeId: "out_mix_rev_new",
      outcome: "not_submitted",
    }),
  );
  insertOutcome.run(
    "out_mix_ok",
    String(mixedJob),
    JSON.stringify({
      id: "out_mix_ok",
      outcome: "submitted",
      idempotencyKey: "idem_mix_ok",
      preflightId: "pf_mix_ok",
      attemptedAt: t2,
      verifiedAt: t2,
      evidence: [
        {
          summary: "Second attempt confirmed submitted.",
          destination: {
            origin: "https://jobs.ashby.test",
            safePath: "/revfitmixed/confirmed-role/application",
          },
        },
      ],
    }),
  );
  insertKey.run(
    "key_mix_ok",
    "idem_mix_ok",
    "pf_mix_ok",
    JSON.stringify({
      id: "key_mix_ok",
      idempotencyKey: "idem_mix_ok",
      preflightId: "pf_mix_ok",
      status: "resolved",
      outcomeId: "out_mix_ok",
      outcome: "submitted",
    }),
  );

  const history = readFitCompanyApplicationHistory(jobs, [
    "RevFitNotSub",
    "RevFitUncertain",
    "RevFitMixed",
  ]);

  expect(history.get("revfitnotsub")?.priorSends).toEqual([]);
  expect(history.get("revfitnotsub")?.recordedOutcomes).toEqual([
    expect.objectContaining({
      state: "not_submitted",
      outcome: "not_submitted",
      evidence: ["Confirmed not submitted on employer site."],
    }),
  ]);

  expect(history.get("revfituncertain")?.priorSends).toEqual([]);
  expect(history.get("revfituncertain")?.recordedOutcomes).toEqual([
    expect.objectContaining({
      state: "uncertain",
      outcome: "outcome_uncertain",
      evidence: ["Revised back to uncertain."],
    }),
  ]);

  expect(history.get("revfitmixed")?.priorSends).toEqual([
    expect.objectContaining({
      submittedAt: t2,
      recordedUrls: [
        "https://jobs.ashby.test/revfitmixed/confirmed-role/application",
      ],
      evidence: ["Second attempt confirmed submitted."],
    }),
  ]);
});

it("never falls back to raw unsanitized jobs.url in applications.history or readFitCompanyApplicationHistory when sanitizeRecordedUrl rejects the URL", () => {
  const { jobs, applications } = open();
  const [mailboxJob, jsJob] = add(jobs, 2, "found") as [number, number];
  const at = Date.parse("2026-12-01T12:00:00.000Z");

  jobs
    .sql("UPDATE jobs SET company=?, title=?, url=? WHERE id=?")
    .run(
      "LeakGuardCo",
      "Security Engineer",
      "https://mail.google.com/mail/u/0/#inbox/private-token-123",
      mailboxJob,
    );
  jobs
    .sql("UPDATE jobs SET company=?, title=?, url=? WHERE id=?")
    .run("LeakGuardCo", "AppSec Engineer", "javascript:alert(1)", jsJob);

  jobs
    .sql(
      `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at, submitted_at)
       VALUES (?, 'autonomous_submit', 'submitted', 1, ?, ?, ?),
              (?, 'autonomous_submit', 'failed', 1, ?, ?, NULL)`,
    )
    .run(mailboxJob, at, at, at, jsJob, at, at);

  const appHistory = applications.history();
  expect(
    appHistory.applications.map((entry) => ({
      jobId: entry.jobId,
      url: entry.url,
    })),
  ).toEqual([
    { jobId: mailboxJob, url: "" },
    { jobId: jsJob, url: "" },
  ]);

  const fitHistory = readFitCompanyApplicationHistory(jobs, ["LeakGuardCo"]);
  const serialized = JSON.stringify(fitHistory.get("leakguardco"));
  expect(serialized).not.toContain("mail.google.com");
  expect(serialized).not.toContain("private-token-123");
  expect(serialized).not.toContain("javascript:alert(1)");
  expect(serialized).not.toContain('"url":""');
  expect(fitHistory.get("leakguardco")?.priorSends[0]?.url).toBeUndefined();
  expect("url" in (fitHistory.get("leakguardco")?.priorSends[0] ?? {})).toBe(
    false,
  );
  expect(
    fitHistory.get("leakguardco")?.recordedOutcomes?.[0]?.url,
  ).toBeUndefined();
  expect(
    "url" in (fitHistory.get("leakguardco")?.recordedOutcomes?.[0] ?? {}),
  ).toBe(false);
});

it("readFitCompanyApplicationHistory keeps an effective outcome_uncertain key visible when a different key for the same job was confirmed", () => {
  const { jobs } = open();
  const [jobId] = add(jobs, 1, "found") as [number];
  const at1 = "2026-12-01T10:00:00.000Z";
  const at2 = "2026-12-01T10:05:00.000Z";

  jobs
    .sql("UPDATE jobs SET company=?, title=?, url=? WHERE id=?")
    .run(
      "DualKeyCo",
      "Platform Engineer",
      "https://board.test/jobs/dual-key",
      jobId,
    );

  jobs
    .sql(
      `INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?), (?, ?, ?)`,
    )
    .run(
      "out_confirmed_key_a",
      String(jobId),
      JSON.stringify({
        outcome: "submitted",
        attemptedAt: at1,
        verifiedAt: at1,
        idempotencyKey: "idem_key_a",
        preflightId: "pf_key_a",
        evidence: [
          {
            summary: "Key A confirmed submitted.",
            destination: {
              origin: "https://jobs.ashby.test",
              safePath: "/dualkeyco/role-a/application",
            },
          },
        ],
      }),
      "out_uncertain_key_b",
      String(jobId),
      JSON.stringify({
        outcome: "outcome_uncertain",
        attemptedAt: at2,
        verifiedAt: null,
        idempotencyKey: "idem_key_b",
        preflightId: "pf_key_b",
        evidence: [
          {
            summary: "Key B still uncertain after network drop.",
            destination: {
              origin: "https://jobs.ashby.test",
              safePath: "/dualkeyco/role-b/application",
            },
          },
        ],
      }),
    );

  const history = readFitCompanyApplicationHistory(jobs, ["DualKeyCo"]).get(
    "dualkeyco",
  );
  expect(history?.priorSends).toHaveLength(1);
  expect(history?.recordedOutcomes).toEqual([
    expect.objectContaining({
      state: "uncertain",
      outcome: "outcome_uncertain",
      evidence: ["Key B still uncertain after network drop."],
    }),
  ]);
});

it("followSendLedger accepts a prior-attempt receipt on the same application and rejects other applications or future attempts", () => {
  const { jobs, applications } = open();
  const [jobA, jobB] = add(jobs, 2) as [number, number];
  applications.applyJobs({ selection: { ids: [jobA, jobB] } });
  applications.claimNext();
  applications.claimNext();
  applications.recoverPreparation();
  const rowA = applications.claimNext()!;
  const rowB = applications.claimNext()!;
  expect(rowA.attempt).toBe(2);
  expect(rowB.attempt).toBe(2);

  const at = "2026-12-06T12:00:00.000Z";
  const makeReceipt = (
    id: number,
    jobId: number,
    attempt: number,
    outcome: "submitted" | "outcome_uncertain",
  ) =>
    SubmissionOutcomeRecordSchema.parse({
      id: `receipt_${id}_${attempt}_${outcome}`,
      preflightId: `pre_${id}_${attempt}`,
      idempotencyKey: `key_${id}_${attempt}`,
      authorityEnvelopeId: "env",
      authorityRevision: 1,
      jobId: String(jobId),
      applicationRecordId: `application_${id}`,
      runId: `application_run_${id}`,
      resultId: `application_${id}_attempt_${attempt}`,
      outcome,
      attemptedAt: at,
      verifiedAt: outcome === "submitted" ? at : null,
      evidence:
        outcome === "submitted"
          ? [
              {
                id: `ev_${id}_${attempt}`,
                kind: "employer_site_state",
                observedAt: at,
                destination: {
                  origin: "https://jobs.example.test",
                  safePath: "/thanks",
                },
                artifactRefId: null,
                summary: "Application received.",
              },
            ]
          : [],
      retry: {
        eligible: false,
        blockReason:
          outcome === "submitted"
            ? "submission_confirmed"
            : "outcome_uncertain",
      },
    });

  // Rejects another application's receipt and any future attempt receipt.
  expect(() =>
    applications.followSendLedger(
      rowA.id,
      rowA.attempt,
      makeReceipt(rowB.id, rowB.jobId, 1, "outcome_uncertain"),
    ),
  ).toThrow("The submission receipt belongs to another application attempt.");
  expect(() =>
    applications.followSendLedger(
      rowA.id,
      rowA.attempt,
      makeReceipt(rowA.id, rowA.jobId, 3, "outcome_uncertain"),
    ),
  ).toThrow("The submission receipt belongs to another application attempt.");

  // Accepts a prior-attempt outcome_uncertain receipt on running rowA.
  const priorUncertain = makeReceipt(
    rowA.id,
    rowA.jobId,
    1,
    "outcome_uncertain",
  );
  expect(
    applications.followSendLedger(rowA.id, rowA.attempt, priorUncertain),
  ).toBe(true);
  expect(applications.getApplication(rowA.id)).toMatchObject({
    state: "uncertain",
    attempt: 2,
    submittedAt: null,
  });
  expect(applications.getSubmissionReceipt(rowA.id)).toEqual(priorUncertain);

  // Accepts a prior-attempt submitted receipt on queued rowB.
  applications.continuePreparation(rowB.id, rowB.attempt);
  const priorSubmitted = makeReceipt(rowB.id, rowB.jobId, 1, "submitted");
  expect(
    applications.followSendLedger(rowB.id, rowB.attempt, priorSubmitted),
  ).toBe(true);
  expect(applications.getApplication(rowB.id)).toMatchObject({
    state: "submitted",
    attempt: 2,
  });
  expect(jobs.getJob(rowB.jobId)?.stage).toBe("applied");
});

it("shortlisting, pre-writer listing refresh, and submission never spuriously mark applied jobs, unrelated jobs, or unviewed found siblings fit_stale=1", () => {
  const { jobs, applications } = open();
  const resumes = createResumeStore(jobs);

  const saved = jobs.saveFoundJobs({
    searchId: null,
    jobs: [
      // Target job + 2 active pipeline siblings + 60 unviewed found siblings at Acme Corp
      ...Array.from({ length: 63 }, (_, index) => ({
        title: `Systems Engineer ${index}`,
        company: index % 2 === 0 ? "Acme Corp" : "Acme, Inc.",
        location: "Remote",
        workModes: ["remote" as const],
        url: `https://board.example.test/acme/${index}`,
        applyUrl: "https://board.example.test/apply/generic",
        sourceId: "board",
        sourceLabel: "Board",
        sourceJobId: `acme-${index}`,
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: `Original discovery description ${index}.`,
      })),
      // 10 unrelated employer jobs
      ...Array.from({ length: 10 }, (_, index) => ({
        title: `Platform Engineer ${index}`,
        company: `Other Studio ${index}`,
        location: "Remote",
        workModes: ["remote" as const],
        url: `https://board.example.test/other/${index}`,
        applyUrl: null,
        sourceId: "board",
        sourceLabel: "Board",
        sourceJobId: `other-${index}`,
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: `Unrelated description ${index}.`,
      })),
    ],
  }).added;

  const targetId = saved[0]!;
  const shortlistedSibling = saved[1]!;
  const resumeSibling = saved[2]!;
  const foundSiblings = saved.slice(3, 63);
  const unrelatedIds = saved.slice(63);

  jobs.setFit(
    saved.map((id) => ({
      id,
      score: 80,
      summary: "Cached fit",
      reasons: [],
      gaps: [],
    })),
  );
  const staleOf = (id: number) =>
    (
      jobs.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(id) as {
        fit_stale: number;
      }
    ).fit_stale;

  // 1. Shortlisting and approving resumes must leave fit_stale = 0 everywhere.
  jobs.setStage([targetId, shortlistedSibling], "shortlisted");
  approveOriginalResumesForTests(jobs, [targetId, resumeSibling]);
  expect(jobs.unscoredJobIds(100)).toEqual([]);
  expect(staleOf(targetId)).toBe(0);

  // 2. Pre-writer live posting read (resumes.saveListing) on a shortlisted/resume
  //    job refreshes description/facts for resume writing while keeping fit_stale=0
  //    (locked past `found`), never triggering mid-lifecycle rescore drift.
  const targetDetail = jobs.getJob(targetId)!;
  resumes.saveListing(targetId, targetDetail.description, {
    ...targetDetail.facts,
    fullListingRead: true,
    keySkills: ["TypeScript", "SQLite"],
  });
  expect(staleOf(targetId)).toBe(0);
  expect(jobs.unscoredJobIds(100)).toEqual([]);
  expect(jobs.requestDeferredFits([targetId])).toEqual([]);

  resumes.saveListing(
    targetId,
    "Updated qualification: requires Kubernetes and distributed storage.",
    {
      ...jobs.getJob(targetId)!.facts,
      fullListingRead: true,
      keySkills: ["Kubernetes", "SQLite"],
    },
  );
  expect(staleOf(targetId)).toBe(0);
  expect(jobs.getJob(targetId)?.description).toBe(
    "Updated qualification: requires Kubernetes and distributed storage.",
  );
  expect(jobs.unscoredJobIds(100)).toEqual([]);

  // Recording employerPageLocation on a shortlisted sibling persists facts while
  // keeping fit_stale=0; saveListing likewise keeps it locked at 0.
  jobs.recordEmployerPageLocation(shortlistedSibling, {
    pageUrl: "https://acme.example.test/jobs/1",
    quote: "Remote within EU",
  });
  expect(staleOf(shortlistedSibling)).toBe(0);
  const siblingDetail = jobs.getJob(shortlistedSibling)!;
  resumes.saveListing(shortlistedSibling, "Refreshed sibling text.", {
    ...siblingDetail.facts,
    fullListingRead: true,
  });
  expect(staleOf(shortlistedSibling)).toBe(0);

  // 3. Submitting targetId updates apply_url, moves to stage='applied', keeps
  //    fit_stale=0 on targetId and shortlisted/resume siblings, and view-defers
  //    ONLY the 60 unviewed `found` siblings (fit_stale=4, 0 in unscoredJobIds).
  applications.applyJobs({ selection: { ids: [targetId] } });
  const row = applications.claimNext()!;
  jobs.recordEmployerPageLocation(targetId, {
    pageUrl: "https://ats.acme.example.test/jobs/req-98765",
    quote: "Remote within EMEA",
  });
  expect(staleOf(targetId)).toBe(0);
  applications.beginSubmission(row.id, row.attempt);
  const at = "2026-12-08T01:00:00.000Z";
  expect(
    applications.recordSubmission(
      row.id,
      row.attempt,
      SubmissionOutcomeRecordSchema.parse({
        id: "receipt-hygiene-1",
        preflightId: "pf_hygiene_1",
        idempotencyKey: "idem_hygiene_1",
        authorityEnvelopeId: "env_hygiene_1",
        authorityRevision: 1,
        jobId: String(row.jobId),
        applicationRecordId: `application_${row.id}`,
        runId: `application_run_${row.id}`,
        resultId: `application_${row.id}_attempt_${row.attempt}`,
        outcome: "submitted",
        attemptedAt: at,
        verifiedAt: at,
        evidence: [
          {
            id: "ev_1",
            kind: "employer_site_state",
            observedAt: at,
            destination: {
              origin: "https://ats.acme.example.test",
              safePath: "/jobs/req-98765/confirmation",
            },
            artifactRefId: null,
            summary: "Application received.",
          },
        ],
        retry: { eligible: false, blockReason: "submission_confirmed" },
      }),
    ),
  ).toBe(true);

  expect(jobs.getJob(targetId)?.stage).toBe("applied");
  expect(jobs.getJob(targetId)?.applyUrl).toBe(
    "https://ats.acme.example.test/jobs/req-98765/confirmation",
  );
  expect(staleOf(targetId)).toBe(0);
  expect(staleOf(shortlistedSibling)).toBe(0);
  expect(staleOf(resumeSibling)).toBe(0);
  for (const siblingId of foundSiblings) {
    expect(staleOf(siblingId)).toBe(4);
  }
  for (const unrelatedId of unrelatedIds) {
    expect(staleOf(unrelatedId)).toBe(0);
  }
  expect(jobs.unscoredJobIds(100)).toEqual([]);
  expect(jobs.fitCounts()).toEqual({ checking: 0, rechecking: 0 });

  // Viewing 2 of the 60 found siblings promotes ONLY those 2 to fit_stale=1.
  const viewed = foundSiblings.slice(0, 2);
  expect(jobs.requestDeferredFits(viewed)).toEqual(viewed);
  for (const id of viewed) expect(staleOf(id)).toBe(1);
  for (const id of foundSiblings.slice(2)) expect(staleOf(id)).toBe(4);
});

it("large employer invalidation (>200 view-deferred found rows) emits only priority-ready ids (or empty array) instead of null so unrelated background rows are never pulled into live searches", () => {
  const jobs = openJobStore(":memory:");
  stores.push(jobs);
  const applications = createApplicationStore(jobs);

  const saved = jobs.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 202 }, (_, index) => ({
      title: `Engineer ${index}`,
      company: "MegaCorp Labs",
      location: "Remote",
      workModes: ["remote" as const],
      url: `https://megacorp.example.test/jobs/${index}`,
      applyUrl: null,
      sourceId: "board",
      sourceLabel: "Board",
      sourceJobId: `mega-${index}`,
      postedAt: null,
      salaryText: null,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      seniority: null,
      employmentType: null,
      summary: null,
      description: `MegaCorp role ${index}`,
    })),
  }).added;
  const targetId = saved[0]!;
  const foundSiblings = saved.slice(1);
  jobs.setFit(
    saved.map((id) => ({
      id,
      score: 78,
      summary: "Cached",
      reasons: [],
      gaps: [],
    })),
  );
  jobs.setStage([targetId], "shortlisted");
  approveOriginalResumesForTests(jobs, [targetId]);
  applications.applyJobs({ selection: { ids: [targetId] } });
  const attempt = applications.claimNext()!;
  applications.beginSubmission(attempt.id, attempt.attempt);

  const fitChanges: { ids: number[] | null }[] = [];
  jobs.onChange((change) => {
    if (change.cause === "application_fit")
      fitChanges.push({ ids: change.ids });
  });

  // Submitting targetId leaves 0 priority-ready rows and 201 view-deferred found rows -> ids is [] (not null!).
  const at = "2026-12-08T01:15:00.000Z";
  expect(
    applications.recordSubmission(
      attempt.id,
      attempt.attempt,
      SubmissionOutcomeRecordSchema.parse({
        id: "receipt-large-1",
        preflightId: "pf_large_1",
        idempotencyKey: "idem_large_1",
        authorityEnvelopeId: "env_large_1",
        authorityRevision: 1,
        jobId: String(attempt.jobId),
        applicationRecordId: `application_${attempt.id}`,
        runId: `application_run_${attempt.id}`,
        resultId: `application_${attempt.id}_attempt_${attempt.attempt}`,
        outcome: "submitted",
        attemptedAt: at,
        verifiedAt: at,
        evidence: [
          {
            id: "ev_large_1",
            kind: "employer_site_state",
            observedAt: at,
            destination: {
              origin: "https://megacorp.example.test",
              safePath: "/jobs/0/confirmation",
            },
            artifactRefId: null,
            summary: "Application received.",
          },
        ],
        retry: { eligible: false, blockReason: "submission_confirmed" },
      }),
    ),
  ).toBe(true);

  expect(fitChanges.at(-1)?.ids).toEqual([]);
  expect(jobs.unscoredJobIds(500)).toEqual([]);
  expect(
    jobs.sql("SELECT count(*) AS n FROM jobs WHERE fit_stale = 4").get() as {
      n: number;
    },
  ).toEqual({ n: foundSiblings.length });
});

it("backfills missing application_details (review_json and execution_json) across followSendLedger, recordSubmission, and reportSendByPerson without clobbering richer details or fabricating operator_confirmation answers", () => {
  const { jobs, applications } = open();
  const [jobFollow, jobRefresh, jobOperator, jobCrossAttempt] = add(
    jobs,
    4,
  ) as [number, number, number, number];
  const at = "2026-12-08T01:30:00.000Z";
  const makeResume = (
    jobId: number,
    sha: string,
  ): ApplicationResumeArtifact => ({
    id: `resume_${jobId}`,
    jobId: String(jobId),
    source: "tailored_export",
    fileName: "alex-resume.pdf",
    sourceDocumentId: null,
    exportArtifactId: null,
    filePath: path.resolve(`resume-${jobId}.pdf`),
    sha256: sha,
    approvedAt: at,
  });
  const makeReceipt = (
    id: number,
    jobId: number,
    attempt: number,
    key: string,
    kind:
      | "employer_site_state"
      | "operator_confirmation" = "employer_site_state",
  ) =>
    SubmissionOutcomeRecordSchema.parse({
      id: `receipt_${id}_${attempt}`,
      preflightId: `pre_${id}_${attempt}`,
      idempotencyKey: key,
      authorityEnvelopeId: "env_1",
      authorityRevision: 1,
      jobId: String(jobId),
      applicationRecordId: `application_${id}`,
      runId: `application_run_${id}`,
      resultId: `application_${id}_attempt_${attempt}`,
      outcome: "submitted",
      attemptedAt: at,
      verifiedAt: at,
      evidence: [
        {
          id: `ev_${id}`,
          kind,
          observedAt: at,
          destination: {
            origin: "https://ats.employer.test",
            safePath: "/roles/engineer",
          },
          artifactRefId: null,
          summary: "Application received.",
        },
      ],
      retry: { eligible: false, blockReason: "submission_confirmed" },
    });

  // Case 1: followSendLedger after manual Stop when execution_json and review_json are NULL.
  // Backfills from application_attempt_progress send snapshot + usage while keeping verified PDF.
  applications.applyJobs({ selection: { ids: [jobFollow] } });
  const rowFollow = applications.claimNext()!;
  const shaFollow = "aa".repeat(32);
  expect(
    applications.setResumeArtifact(
      rowFollow.id,
      rowFollow.attempt,
      makeResume(jobFollow, shaFollow),
      "digest-1",
    ),
  ).toBe(true);
  applications.saveAttemptProgress(rowFollow.id, rowFollow.attempt, {
    pageUrl: "https://ats.employer.test/roles/engineer",
    step: { label: null, index: null, total: null },
    filledFields: ["Full Name", "Email"],
    filledValues: [
      { field: "Full Name", value: "Alex Synthetic" },
      { field: "Email", value: "alex@example.test" },
    ],
    uploadedFiles: [
      {
        field: "Resume / CV",
        fileName: "alex-resume.pdf",
        documentId: "doc_cv",
      },
    ],
    uploadReceipts: [
      {
        field: "Resume / CV",
        label: "Tailored CV",
        fileName: "alex-resume.pdf",
        documentId: "doc_cv",
        savedSha256: shaFollow,
        origin: "https://ats.employer.test",
        pageUrl: "https://ats.employer.test/roles/engineer",
      },
      {
        field: "Old Attachment",
        label: "Removed CV",
        fileName: "removed.pdf",
        origin: "https://ats.employer.test",
        pageUrl: "https://ats.employer.test/roles/engineer",
      },
    ],
    invalidatedUploadReceipts: [
      {
        field: "Old Attachment",
        fileName: "removed.pdf",
        origin: "https://ats.employer.test",
        pageUrl: "https://ats.employer.test/roles/engineer",
        reason: "removed",
      },
    ],
    sends: [
      {
        sendCallId: "send_follow_1",
        observation: {
          pageUrl: "https://ats.employer.test/roles/engineer",
          headings: ["Engineer Role"],
          step: { label: null, index: null, total: null },
          answeredFields: ["Full Name", "Email"],
          missingRequiredFields: [],
          invalidFields: [],
        },
        review: {
          siteLabel: "Synthetic Corp",
          pageUrl: "https://ats.employer.test/roles/engineer",
          answers: [
            {
              question: "Full Name",
              answer: "Alex Synthetic",
              source: "your profile",
              written: false,
              groundedIn: [],
            },
          ],
          attachments: [
            {
              field: "Resume / CV",
              label: "Tailored CV",
              fileName: "alex-resume.pdf",
              documentId: "doc_cv",
              savedSha256: shaFollow,
            },
          ],
          letter: null,
          waitingOnYou: [],
          preparedAt: at,
        },
      },
    ],
    usage: {
      calls: 7,
      inputTokens: 4000,
      cachedInputTokens: 2000,
      outputTokens: 300,
      reasoningTokens: 0,
      unreportedCalls: 0,
    },
  });
  expect(applications.stop(rowFollow.id)).toBe(true);
  expect(
    applications.followSendLedger(
      rowFollow.id,
      rowFollow.attempt,
      makeReceipt(rowFollow.id, jobFollow, rowFollow.attempt, "send_follow_1"),
    ),
  ).toBe(true);
  const workFollow = applications.getWork(rowFollow.id);
  expect(workFollow?.execution.state).toBe("submitted");
  expect(workFollow?.execution.outcome).toBe("submitted");
  expect(workFollow?.execution.applyUsageTotals?.calls).toBe(7);
  expect(workFollow?.reviewCard?.pageUrl).toBe(
    "https://ats.employer.test/roles/engineer",
  );
  expect(workFollow?.reviewCard?.answers).toEqual([
    expect.objectContaining({
      question: "Full Name",
      answer: "Alex Synthetic",
    }),
  ]);
  expect(workFollow?.reviewCard?.attachments).toEqual([
    expect.objectContaining({
      field: "Resume / CV",
      fileName: "alex-resume.pdf",
      savedSha256: shaFollow,
    }),
  ]);

  // Case 2: Already-saved early-confirmation details keep richer review_json
  // and refresh applyUsageTotals if extra turns ran before followSendLedger.
  applications.applyJobs({ selection: { ids: [jobRefresh] } });
  const rowRefresh = applications.claimNext()!;
  const shaRefresh = "bb".repeat(32);
  expect(
    applications.saveWork(rowRefresh.id, {
      attempt: rowRefresh.attempt,
      resumeArtifact: makeResume(jobRefresh, shaRefresh),
      execution: ApplyExecutionResultSchema.parse({
        state: "submitted",
        summary: "Early confirmation.",
        detail: "Early confirmation.",
        submittedAt: at,
        outcome: "submitted",
        checkpoints: [
          {
            id: `checkpoint_${jobRefresh}_confirmed`,
            at,
            label: "Application submitted",
            detail: "Early confirmation.",
            state: "submitted",
            visualEvidence: [],
          },
        ],
        nextActionLabel: null,
        applyUsageTotals: {
          calls: 5,
          inputTokens: 1000,
          cachedInputTokens: 0,
          outputTokens: 100,
          reasoningTokens: 0,
          unreportedCalls: 0,
          preparationAttempts: 1,
        },
      }),
      reviewCard: {
        siteLabel: "KeepRich Co",
        pageUrl: "https://ats.employer.test/rich",
        answers: [
          {
            question: "Why here?",
            answer: "Great mission.",
            source: "your profile",
            written: true,
            groundedIn: [],
          },
        ],
        attachments: [],
        letter: null,
        waitingOnYou: [],
        preparedAt: at,
      },
      authorityEnvelopeId: "env_1",
      profileDigest: "digest-2",
    }),
  ).toBe(true);
  applications.saveAttemptProgress(rowRefresh.id, rowRefresh.attempt, {
    pageUrl: "https://ats.employer.test/rich",
    step: { label: null, index: null, total: null },
    filledFields: [],
    uploadedFiles: [],
    usage: {
      calls: 9,
      inputTokens: 2500,
      cachedInputTokens: 500,
      outputTokens: 220,
      reasoningTokens: 0,
      unreportedCalls: 0,
    },
  });
  expect(applications.stop(rowRefresh.id)).toBe(true);
  expect(
    applications.followSendLedger(
      rowRefresh.id,
      rowRefresh.attempt,
      makeReceipt(
        rowRefresh.id,
        jobRefresh,
        rowRefresh.attempt,
        "send_refresh_1",
      ),
    ),
  ).toBe(true);
  const workRefresh = applications.getWork(rowRefresh.id);
  expect(workRefresh?.reviewCard?.answers[0]?.answer).toBe("Great mission.");
  expect(workRefresh?.execution.applyUsageTotals?.calls).toBe(9);

  // Case 3: operator_confirmation without a send snapshot writes execution_json
  // without fabricating review_json answers from unrelated progress.
  applications.applyJobs({ selection: { ids: [jobOperator] } });
  const rowOp = applications.claimNext()!;
  expect(
    applications.setResumeArtifact(
      rowOp.id,
      rowOp.attempt,
      makeResume(jobOperator, "cc".repeat(32)),
      "digest-3",
    ),
  ).toBe(true);
  applications.saveAttemptProgress(rowOp.id, rowOp.attempt, {
    pageUrl: "https://ats.employer.test/external",
    step: { label: null, index: null, total: null },
    filledFields: ["Draft Note"],
    filledValues: [{ field: "Draft Note", value: "Never sent via Nestor" }],
    uploadedFiles: [],
  });
  expect(
    applications.reportSendByPerson(
      rowOp.id,
      makeReceipt(
        rowOp.id,
        jobOperator,
        rowOp.attempt,
        "send_operator_1",
        "operator_confirmation",
      ),
    ),
  ).toBe(true);
  const workOp = applications.getWork(rowOp.id);
  expect(workOp?.execution.state).toBe("submitted");
  expect(workOp?.reviewCard).toBeNull();

  // Case 4: Cross-attempt followSendLedger with a prior-attempt receipt restores
  // archived resume + Attempt 1 progress details when Attempt 2 has NULL details.
  applications.applyJobs({ selection: { ids: [jobCrossAttempt] } });
  const rowCross1 = applications.claimNext()!;
  const shaCross1 = "dd".repeat(32);
  expect(
    applications.setResumeArtifact(
      rowCross1.id,
      rowCross1.attempt,
      makeResume(jobCrossAttempt, shaCross1),
      "digest-4",
    ),
  ).toBe(true);
  applications.saveAttemptProgress(rowCross1.id, rowCross1.attempt, {
    pageUrl: "https://ats.employer.test/attempt-1",
    step: { label: null, index: null, total: null },
    filledFields: ["City"],
    filledValues: [{ field: "City", value: "Berlin" }],
    uploadedFiles: [],
  });
  applications.recoverPreparation();
  const rowCross2 = applications.claimNext()!;
  expect(rowCross2.attempt).toBe(2);
  expect(
    applications.setResumeArtifact(
      rowCross2.id,
      rowCross2.attempt,
      makeResume(jobCrossAttempt, "ee".repeat(32)),
      "digest-4",
    ),
  ).toBe(true);
  expect(
    applications.followSendLedger(
      rowCross2.id,
      rowCross2.attempt,
      makeReceipt(rowCross2.id, jobCrossAttempt, 1, "send_cross_1"),
    ),
  ).toBe(true);
  const workCross = applications.getWork(rowCross2.id);
  expect(workCross?.attempt).toBe(1);
  expect(workCross?.resumeArtifact.sha256).toBe(shaCross1);
  expect(workCross?.reviewCard?.answers).toEqual([
    expect.objectContaining({ question: "City", answer: "Berlin" }),
  ]);
});

it("resolving an uncertain send via send-guards projects stage, application_details, apply_url, and resume_pdf_assets atomically; preserves empty send snapshot attachments and posting-scoped invalidations; and refreshes multi-attempt usage cumulatively", async () => {
  const { jobs, applications } = open();
  const guards = createSendGuards(jobs);
  const [jobResolve, jobEmptySnap, jobUsage, jobPriorOverwrite] = add(
    jobs,
    4,
  ) as [number, number, number, number];
  const at = "2026-12-08T02:10:00.000Z";
  const makeResume = (
    jobId: number,
    sha: string,
    name = "cv.pdf",
  ): ApplicationResumeArtifact => ({
    id: `resume_${jobId}_${sha.slice(0, 6)}`,
    jobId: String(jobId),
    source: "tailored_export",
    fileName: name,
    sourceDocumentId: null,
    exportArtifactId: null,
    filePath: path.resolve(`${name}-${jobId}-${sha.slice(0, 6)}.pdf`),
    sha256: sha,
    approvedAt: at,
  });

  // Case 1 (P1 #2): send-guards resolveSubmissionOutcome projects uncertain -> submitted
  // atomically with stage=applied, application_details, apply_url, and resume_pdf_assets,
  // and reportSendByPerson returns true for the matching already-projected receipt.
  applications.applyJobs({ selection: { ids: [jobResolve] } });
  const rowResolve = applications.claimNext()!;
  const shaResolve = "11".repeat(32);
  expect(
    applications.setResumeArtifact(
      rowResolve.id,
      rowResolve.attempt,
      makeResume(jobResolve, shaResolve),
      "digest-resolve",
    ),
  ).toBe(true);
  applications.saveAttemptProgress(rowResolve.id, rowResolve.attempt, {
    pageUrl: "https://ats.resolve.test/roles/1",
    step: { label: null, index: null, total: null },
    filledFields: ["Full Name"],
    filledValues: [{ field: "Full Name", value: "Alex Resolved" }],
    uploadedFiles: [{ field: "Resume", fileName: "cv.pdf" }],
  });
  const uncertainOutcome = SubmissionOutcomeRecordSchema.parse({
    id: "out_uncertain_1",
    preflightId: "pre_resolve_1",
    idempotencyKey: "key_resolve_1",
    authorityEnvelopeId: "env_resolve",
    authorityRevision: 1,
    jobId: String(jobResolve),
    applicationRecordId: `application_${rowResolve.id}`,
    runId: `application_run_${rowResolve.id}`,
    resultId: `application_${rowResolve.id}_attempt_${rowResolve.attempt}`,
    outcome: "outcome_uncertain",
    attemptedAt: at,
    verifiedAt: null,
    evidence: [],
    retry: { eligible: false, blockReason: "outcome_uncertain" },
  });
  jobs
    .sql(
      "INSERT INTO send_keys (id, idempotency_key, preflight_id, value) VALUES (?, ?, ?, ?)",
    )
    .run(
      "sk_1",
      uncertainOutcome.idempotencyKey,
      uncertainOutcome.preflightId,
      JSON.stringify({
        id: "sk_1",
        idempotencyKey: uncertainOutcome.idempotencyKey,
        preflightId: uncertainOutcome.preflightId,
        authorityEnvelopeId: "env_resolve",
        authorityRevision: 1,
        jobId: String(jobResolve),
        applicationRecordId: uncertainOutcome.applicationRecordId,
        runId: uncertainOutcome.runId,
        resultId: uncertainOutcome.resultId,
        status: "outcome_uncertain",
        outcome: "outcome_uncertain",
        outcomeId: uncertainOutcome.id,
        revision: 1,
        createdAt: at,
        updatedAt: at,
        armedAt: at,
        revokedAt: null,
      }),
    );
  jobs
    .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
    .run(
      uncertainOutcome.id,
      String(jobResolve),
      JSON.stringify(uncertainOutcome),
    );
  expect(
    applications.followSendLedger(
      rowResolve.id,
      rowResolve.attempt,
      uncertainOutcome,
    ),
  ).toBe(true);
  const confirmedOutcome = SubmissionOutcomeRecordSchema.parse({
    ...uncertainOutcome,
    id: "out_uncertain_1_model_confirmed",
    outcome: "submitted",
    verifiedAt: at,
    evidence: [
      {
        id: "ev_confirmed",
        kind: "employer_site_state",
        observedAt: at,
        destination: {
          origin: "https://ats.resolve.test",
          safePath: "/roles/1/thanks",
        },
        artifactRefId: null,
        summary: "Employer confirmed receipt.",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
  const resolved = await guards.resolveSubmissionOutcome({
    expectedOutcomeId: uncertainOutcome.id,
    expectedIdempotencyRevision: 1,
    revisedAt: at,
    outcome: confirmedOutcome,
  });
  expect(resolved.status).toBe("recorded");
  expect(applications.getApplication(rowResolve.id)?.state).toBe("submitted");
  expect(jobs.getJob(jobResolve)?.stage).toBe("applied");
  expect(jobs.getJob(jobResolve)?.applyUrl).toBe(
    "https://ats.resolve.test/roles/1/thanks",
  );
  const resolvedWork = applications.getWork(rowResolve.id);
  expect(resolvedWork?.execution.state).toBe("submitted");
  expect(resolvedWork?.reviewCard?.answers).toEqual([
    expect.objectContaining({ question: "Full Name", answer: "Alex Resolved" }),
  ]);
  expect(
    jobs
      .sql("SELECT sha256 FROM resume_pdf_assets WHERE job_id = ?")
      .all(jobResolve),
  ).toEqual([{ sha256: shaResolve }]);
  // Subsequent reportSendByPerson with the exact already-projected receipt returns true.
  expect(applications.reportSendByPerson(rowResolve.id, confirmedOutcome)).toBe(
    true,
  );

  // Case 2 (P1 #6): Empty sendSnapshot.review.attachments stays [] (never resurrects
  // attempt-wide uploads), while posting-scoped invalidation filters only matching posting.
  applications.applyJobs({ selection: { ids: [jobEmptySnap] } });
  const rowEmpty = applications.claimNext()!;
  expect(
    applications.setResumeArtifact(
      rowEmpty.id,
      rowEmpty.attempt,
      makeResume(jobEmptySnap, "22".repeat(32)),
      "digest-empty",
    ),
  ).toBe(true);
  applications.saveAttemptProgress(rowEmpty.id, rowEmpty.attempt, {
    pageUrl: "https://ats.shared.test/jobs/222/apply",
    step: { label: null, index: null, total: null },
    filledFields: [],
    uploadedFiles: [{ field: "Old Form CV", fileName: "other-posting.pdf" }],
    uploadReceipts: [
      {
        field: "Old Form CV",
        label: "Old CV",
        fileName: "other-posting.pdf",
        origin: "https://ats.shared.test",
        pageUrl: "https://ats.shared.test/jobs/111/apply",
      },
    ],
    invalidatedUploadReceipts: [
      {
        field: "Resume",
        fileName: "kept.pdf",
        origin: "https://ats.shared.test",
        pageUrl: "https://ats.shared.test/jobs/111/apply",
        reason: "removed",
      },
    ],
    sends: [
      {
        sendCallId: "send_empty_attachments",
        observation: {
          pageUrl: "https://ats.shared.test/jobs/222/apply",
          headings: [],
          step: { label: null, index: null, total: null },
          answeredFields: [],
          missingRequiredFields: [],
          invalidFields: [],
        },
        review: {
          siteLabel: "Shared ATS",
          pageUrl: "https://ats.shared.test/jobs/222/apply",
          answers: [],
          attachments: [],
          letter: null,
          waitingOnYou: [],
          preparedAt: at,
        },
      },
    ],
  });
  expect(
    applications.followSendLedger(
      rowEmpty.id,
      rowEmpty.attempt,
      SubmissionOutcomeRecordSchema.parse({
        id: "rec_empty_snap",
        preflightId: "pre_empty",
        idempotencyKey: "send_empty_attachments",
        authorityEnvelopeId: "env_empty",
        authorityRevision: 1,
        jobId: String(jobEmptySnap),
        applicationRecordId: `application_${rowEmpty.id}`,
        runId: `application_run_${rowEmpty.id}`,
        resultId: `application_${rowEmpty.id}_attempt_${rowEmpty.attempt}`,
        outcome: "submitted",
        attemptedAt: at,
        verifiedAt: at,
        evidence: [
          {
            id: "ev_empty",
            kind: "employer_site_state",
            observedAt: at,
            destination: {
              origin: "https://ats.shared.test",
              safePath: "/jobs/222/apply",
            },
            artifactRefId: null,
            summary: "Submitted.",
          },
        ],
        retry: { eligible: false, blockReason: "submission_confirmed" },
      }),
    ),
  ).toBe(true);
  expect(applications.getWork(rowEmpty.id)?.reviewCard?.attachments).toEqual(
    [],
  );

  // Case 3 (P2 #8): Multi-attempt usage refresh sums Attempt 1 + Attempt 2
  // so Attempt 1 usage never masks Attempt 2 extra turns and is never discarded.
  applications.applyJobs({ selection: { ids: [jobUsage] } });
  const rowU1 = applications.claimNext()!;
  expect(
    applications.setResumeArtifact(
      rowU1.id,
      rowU1.attempt,
      makeResume(jobUsage, "33".repeat(32)),
      "digest-u",
    ),
  ).toBe(true);
  applications.saveAttemptProgress(rowU1.id, 1, {
    pageUrl: "https://ats.usage.test/apply",
    step: { label: null, index: null, total: null },
    filledFields: [],
    uploadedFiles: [],
    usage: {
      calls: 10,
      unreportedCalls: 0,
      inputTokens: 5000,
      outputTokens: 500,
      cachedInputTokens: 1000,
      reasoningTokens: 0,
    },
  });
  applications.recoverPreparation();
  const rowU2 = applications.claimNext()!;
  expect(rowU2.attempt).toBe(2);
  expect(
    applications.saveWork(rowU2.id, {
      attempt: 2,
      resumeArtifact: makeResume(jobUsage, "33".repeat(32)),
      execution: ApplyExecutionResultSchema.parse({
        state: "submitted",
        summary: "Confirmed.",
        detail: "Confirmed.",
        submittedAt: at,
        outcome: "submitted",
        checkpoints: [
          {
            id: `checkpoint_${jobUsage}_confirmed`,
            at,
            label: "Application submitted",
            detail: "Confirmed.",
            state: "submitted",
            visualEvidence: [],
          },
        ],
        nextActionLabel: null,
        applyUsageTotals: {
          calls: 14,
          unreportedCalls: 0,
          inputTokens: 7000,
          outputTokens: 700,
          cachedInputTokens: 1500,
          reasoningTokens: 0,
          preparationAttempts: 2,
        },
      }),
      reviewCard: {
        siteLabel: "Usage Co",
        pageUrl: "https://ats.usage.test/apply",
        answers: [],
        attachments: [],
        letter: null,
        waitingOnYou: [],
        preparedAt: at,
      },
      authorityEnvelopeId: "env_u",
      profileDigest: "digest-u",
    }),
  ).toBe(true);
  // Two extra turns ran in Attempt 2 (4 -> 6 calls); Attempt 1 had 10 calls -> total 16.
  applications.saveAttemptProgress(rowU2.id, 2, {
    pageUrl: "https://ats.usage.test/apply",
    step: { label: null, index: null, total: null },
    filledFields: [],
    uploadedFiles: [],
    usage: {
      calls: 6,
      unreportedCalls: 0,
      inputTokens: 3000,
      outputTokens: 300,
      cachedInputTokens: 800,
      reasoningTokens: 0,
    },
  });
  expect(applications.stop(rowU2.id)).toBe(true);
  expect(
    applications.followSendLedger(
      rowU2.id,
      2,
      SubmissionOutcomeRecordSchema.parse({
        id: "rec_usage",
        preflightId: "pre_u",
        idempotencyKey: "key_u",
        authorityEnvelopeId: "env_u",
        authorityRevision: 1,
        jobId: String(jobUsage),
        applicationRecordId: `application_${rowU2.id}`,
        runId: `application_run_${rowU2.id}`,
        resultId: `application_${rowU2.id}_attempt_2`,
        outcome: "submitted",
        attemptedAt: at,
        verifiedAt: at,
        evidence: [
          {
            id: "ev_u",
            kind: "employer_site_state",
            observedAt: at,
            destination: {
              origin: "https://ats.usage.test",
              safePath: "/apply",
            },
            artifactRefId: null,
            summary: "Confirmed.",
          },
        ],
        retry: { eligible: false, blockReason: "submission_confirmed" },
      }),
    ),
  ).toBe(true);
  expect(
    applications.getWork(rowU2.id)?.execution.applyUsageTotals,
  ).toMatchObject({
    calls: 16,
    inputTokens: 8000,
    outputTokens: 800,
    preparationAttempts: 2,
  });

  // Case 4 (P1 #3 DB side): Confirming Attempt 1 while Attempt 2 saved non-submitted
  // work archives Attempt 2's draft PDF separately and restores Attempt 1's resume & answers.
  applications.applyJobs({ selection: { ids: [jobPriorOverwrite] } });
  const rowP1 = applications.claimNext()!;
  const shaV1 = "44".repeat(32);
  const shaV2 = "55".repeat(32);
  expect(
    applications.setResumeArtifact(
      rowP1.id,
      1,
      makeResume(jobPriorOverwrite, shaV1, "v1.pdf"),
      "digest-p",
    ),
  ).toBe(true);
  applications.saveAttemptProgress(rowP1.id, 1, {
    pageUrl: "https://ats.prior.test/apply",
    step: { label: null, index: null, total: null },
    filledFields: ["Role Fit"],
    filledValues: [{ field: "Role Fit", value: "Attempt 1 Answer" }],
    uploadedFiles: [],
  });
  applications.recoverPreparation();
  const rowP2 = applications.claimNext()!;
  expect(
    applications.saveWork(rowP2.id, {
      attempt: 2,
      resumeArtifact: makeResume(jobPriorOverwrite, shaV2, "v2.pdf"),
      execution: ApplyExecutionResultSchema.parse({
        state: "paused",
        summary: "Paused on Attempt 2.",
        detail: "Paused on Attempt 2.",
        submittedAt: null,
        outcome: null,
        nextActionLabel: null,
      }),
      reviewCard: {
        siteLabel: "Prior Co",
        pageUrl: "https://ats.prior.test/apply",
        answers: [
          {
            question: "Role Fit",
            answer: "Attempt 2 Draft",
            source: "your profile",
            written: false,
            groundedIn: [],
          },
        ],
        attachments: [],
        letter: null,
        waitingOnYou: [],
        preparedAt: at,
      },
      authorityEnvelopeId: "env_attempt_2",
      profileDigest: "digest-p",
    }),
  ).toBe(true);
  expect(
    applications.followSendLedger(
      rowP2.id,
      2,
      SubmissionOutcomeRecordSchema.parse({
        id: "rec_prior_1",
        preflightId: "pre_p1",
        idempotencyKey: "key_p1",
        authorityEnvelopeId: "env_attempt_1",
        authorityRevision: 1,
        jobId: String(jobPriorOverwrite),
        applicationRecordId: `application_${rowP2.id}`,
        runId: `application_run_${rowP2.id}`,
        resultId: `application_${rowP2.id}_attempt_1`,
        outcome: "submitted",
        attemptedAt: at,
        verifiedAt: at,
        evidence: [
          {
            id: "ev_p1",
            kind: "employer_site_state",
            observedAt: at,
            destination: {
              origin: "https://ats.prior.test",
              safePath: "/apply",
            },
            artifactRefId: null,
            summary: "Attempt 1 confirmed.",
          },
        ],
        retry: { eligible: false, blockReason: "submission_confirmed" },
      }),
    ),
  ).toBe(true);
  const workP = applications.getWork(rowP2.id);
  expect(workP?.attempt).toBe(1);
  expect(workP?.resumeArtifact.sha256).toBe(shaV1);
  expect(workP?.authorityEnvelopeId).toBe("env_attempt_1");
  expect(workP?.reviewCard?.answers[0]?.answer).toBe("Attempt 1 Answer");
  // Attempt 2's newer draft PDF was archived separately, never lost or conflated!
  expect(applications.getResumeArtifact(rowP2.id, 2)?.sha256).toBe(shaV2);
});

it.each(["uncertain", "stopped", "blocked", "closed"] as const)(
  "send-guards resolution confirms the %s receipt, updates its job and survives a stop before cleanup",
  async (before) => {
    const { jobs: store, applications } = open();
    const guards = createSendGuards(store);
    const at = "2026-12-08T03:15:00.000Z";
    const [job1, jobSibling, jobStopRace] = add(store, 3) as [
      number,
      number,
      number,
    ];
    store
      .sql("UPDATE jobs SET company = ?, url = ?, apply_url = ? WHERE id = ?")
      .run(
        "Upgrade Corp",
        "https://ats.upgrade.test/roles/1",
        "https://ats.upgrade.test/roles/1/apply",
        job1,
      );
    store
      .sql(
        "UPDATE jobs SET company = ?, url = ?, apply_url = ?, stage = 'found', fit_score = 88, fit_stale = 0 WHERE id = ?",
      )
      .run(
        "Upgrade Corp",
        "https://ats.upgrade.test/roles/2",
        "https://ats.upgrade.test/roles/2/apply",
        jobSibling,
      );
    store.setStage([job1], "shortlisted");

    applications.applyJobs({ selection: { ids: [job1] } });
    const row = applications.claimNext()!;
    const sha = "88".repeat(32);
    const resume = {
      id: `resume_${job1}_v1`,
      jobId: String(job1),
      source: "tailored_export" as const,
      fileName: "upgrade.pdf",
      sourceDocumentId: null,
      exportArtifactId: null,
      filePath: path.resolve("upgrade.pdf"),
      sha256: sha,
      approvedAt: at,
    };
    expect(
      applications.saveWork(row.id, {
        attempt: row.attempt,
        resumeArtifact: resume,
        execution: ApplyExecutionResultSchema.parse({
          state: "ready",
          summary: "Prepared form.",
          detail: "Ready to submit.",
          submittedAt: null,
          outcome: null,
          checkpoints: [],
          questions: [],
          blocker: null,
          listingSignalEvidence: null,
          consentDecisions: [],
          replay: {
            sourceInstructionArtifactId: null,
            sourceDebugEvidenceRefIds: [],
            lastUrl: "https://ats.upgrade.test/roles/1/apply",
            checkpointUrls: [],
          },
          visualEvidence: [],
          visualObservationSets: [],
          visualCheckpoints: [],
          nextActionLabel: "Send application",
          modelUse: [],
          questionContexts: [],
          applyUsageTotals: null,
          skipReason: null,
        }),
        reviewCard: {
          siteLabel: "Upgrade Corp",
          pageUrl: "https://ats.upgrade.test/roles/1/apply",
          answers: [
            {
              question: "Full Name",
              answer: "Alex Upgrade",
              source: "your profile",
              written: false,
              groundedIn: [],
            },
          ],
          attachments: [
            {
              field: "Resume",
              label: "Resume",
              fileName: "stale.pdf",
              savedSha256: sha,
            },
          ],
          letter: null,
          waitingOnYou: [],
          preparedAt: at,
        },
        authorityEnvelopeId: "env_upgrade",
        profileDigest: "digest-upgrade",
      }),
    ).toBe(true);
    applications.saveAttemptProgress(row.id, row.attempt, {
      pageUrl: "https://ats.upgrade.test/roles/1/apply",
      step: { label: null, index: null, total: null },
      filledFields: ["Full Name"],
      uploadedFiles: [],
      invalidatedUploadReceipts: [
        {
          field: "Resume",
          fileName: "stale.pdf",
          origin: "https://ats.upgrade.test",
          pageUrl: "https://ats.upgrade.test/roles/1/apply",
          reason: "removed",
        },
      ],
    });

    const uncertain = SubmissionOutcomeRecordSchema.parse({
      id: "out_upgrade_uncertain",
      preflightId: "pre_upgrade",
      idempotencyKey: "key_upgrade",
      authorityEnvelopeId: "env_upgrade",
      authorityRevision: 1,
      jobId: String(job1),
      applicationRecordId: `application_${row.id}`,
      runId: `application_run_${row.id}`,
      resultId: `application_${row.id}_attempt_${row.attempt}`,
      outcome: "outcome_uncertain",
      attemptedAt: at,
      verifiedAt: null,
      evidence: [],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    store
      .sql(
        "INSERT INTO send_keys (id, idempotency_key, preflight_id, value) VALUES (?, ?, ?, ?)",
      )
      .run(
        "sk_upgrade",
        uncertain.idempotencyKey,
        uncertain.preflightId,
        JSON.stringify({
          id: "sk_upgrade",
          idempotencyKey: uncertain.idempotencyKey,
          preflightId: uncertain.preflightId,
          authorityEnvelopeId: "env_upgrade",
          authorityRevision: 1,
          jobId: String(job1),
          applicationRecordId: uncertain.applicationRecordId,
          runId: uncertain.runId,
          resultId: uncertain.resultId,
          status: "outcome_uncertain",
          outcome: "outcome_uncertain",
          outcomeId: uncertain.id,
          revision: 1,
          createdAt: at,
          updatedAt: at,
          armedAt: at,
          revokedAt: null,
        }),
      );
    store
      .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
      .run(uncertain.id, String(job1), JSON.stringify(uncertain));
    expect(applications.followSendLedger(row.id, row.attempt, uncertain)).toBe(
      true,
    );

    if (before !== "uncertain") {
      // Simulate an interruption after the send but before the employer replies.
      store
        .sql(
          `UPDATE applications SET state='stopped', disposition=?,
      posting_closed=?, error='Stopped during verification' WHERE id=?`,
        )
        .run(
          before === "blocked" ? "blocked" : null,
          Number(before === "closed"),
          row.id,
        );
    }
    expect(applications.getApplication(row.id)?.state).toBe(before);
    // Reset sibling fit_stale to 0 right before resolveSubmissionOutcome so we
    // prove send-guards itself triggers the invalidation (0 -> 4 for scored found).
    store.sql("UPDATE jobs SET fit_stale = 0 WHERE id = ?").run(jobSibling);
    expect(
      (
        store
          .sql("SELECT fit_stale FROM jobs WHERE id = ?")
          .get(jobSibling) as {
          fit_stale: number;
        }
      ).fit_stale,
    ).toBe(0);

    // Resolve to submitted via send-guards -> must upgrade ready -> submitted,
    // filter invalidated attachment, AND mark already-scored found sibling fit_stale = 4!
    const confirmed = SubmissionOutcomeRecordSchema.parse({
      ...uncertain,
      id: "out_upgrade_confirmed",
      outcome: "submitted",
      verifiedAt: at,
      evidence: [
        {
          id: "ev_up",
          kind: "employer_site_state",
          observedAt: at,
          destination: {
            origin: "https://ats.upgrade.test",
            safePath: "/roles/1/thanks",
          },
          artifactRefId: null,
          summary: "Confirmed.",
        },
      ],
      retry: { eligible: false, blockReason: "submission_confirmed" },
    });
    const res = await guards.resolveSubmissionOutcome({
      expectedOutcomeId: uncertain.id,
      expectedIdempotencyRevision: 1,
      revisedAt: at,
      outcome: confirmed,
    });
    expect(res.status).toBe("recorded");
    expect(applications.getApplication(row.id)).toMatchObject({
      state: "submitted",
      submittedAt: at,
      error: null,
    });
    expect(applications.getSubmissionReceipt(row.id)?.id).toBe(confirmed.id);
    expect(store.getJob(job1)?.stage).toBe("applied");
    const upgradedWork = applications.getWork(row.id);
    expect(upgradedWork?.execution.state).toBe("submitted");
    expect(upgradedWork?.execution.outcome).toBe("submitted");
    expect(upgradedWork?.reviewCard?.attachments).toEqual([]);
    const siblingRow = store
      .sql("SELECT fit_stale FROM jobs WHERE id = ?")
      .get(jobSibling) as { fit_stale: number };
    expect(siblingRow.fit_stale).toBe(4);

    // Stop-before-finally race: saveConfirmedSubmissionWork accepts state === "stopped"
    // when execution.state === "submitted" and currentAttempt matches.
    store.setStage([jobStopRace], "shortlisted");
    applications.applyJobs({ selection: { ids: [jobStopRace] } });
    const raceRow = applications.claimNext()!;
    expect(applications.stop(raceRow.id)).toBe(true);
    expect(applications.getApplication(raceRow.id)?.state).toBe("stopped");
    expect(
      applications.saveConfirmedSubmissionWork(raceRow.id, {
        currentAttempt: raceRow.attempt,
        attempt: raceRow.attempt,
        resumeArtifact: { ...resume, id: "r_race", jobId: String(jobStopRace) },
        execution: {
          ...upgradedWork!.execution,
          state: "submitted",
          outcome: "submitted",
          applyUsageTotals: {
            calls: 9,
            unreportedCalls: 0,
            inputTokens: 900,
            outputTokens: 90,
            cachedInputTokens: 0,
            reasoningTokens: 0,
            preparationAttempts: 1,
          },
        },
        reviewCard: upgradedWork!.reviewCard,
        authorityEnvelopeId: "env_race",
        profileDigest: "digest-race",
      }),
    ).toBe(true);
    expect(
      applications.getWork(raceRow.id)?.execution.applyUsageTotals?.calls,
    ).toBe(9);
  },
);

it("confirming a prior attempt receipt without its archived resume never pairs it with a newer attempt draft PDF", async () => {
  const { jobs: store, applications } = open();
  const guards = createSendGuards(store);
  const at = "2026-12-08T04:10:00.000Z";
  const [jobId] = add(store, 1) as [number];
  store
    .sql("UPDATE jobs SET company = ?, url = ?, apply_url = ? WHERE id = ?")
    .run(
      "ArchiveGuard Corp",
      "https://ats.missing-archive.test/jobs/1",
      "https://ats.missing-archive.test/jobs/1",
      jobId,
    );
  store.setStage([jobId], "shortlisted");
  applications.applyJobs({ selection: { ids: [jobId] } });
  const row1 = applications.claimNext()!;
  expect(row1.attempt).toBe(1);

  // Attempt 1 wrote an uncertain send receipt, then failed without leaving an archived resume.
  const attempt1Uncertain = SubmissionOutcomeRecordSchema.parse({
    id: "out_missing_arch_1",
    preflightId: "pre_missing_arch_1",
    idempotencyKey: "key_missing_arch_1",
    authorityEnvelopeId: "env_missing_arch_1",
    authorityRevision: 1,
    jobId: String(jobId),
    applicationRecordId: `application_${row1.id}`,
    runId: `application_run_${row1.id}`,
    resultId: `application_${row1.id}_attempt_1`,
    outcome: "outcome_uncertain",
    attemptedAt: at,
    verifiedAt: null,
    evidence: [],
    retry: { eligible: false, blockReason: "outcome_uncertain" },
  });
  store
    .sql(
      "INSERT INTO send_keys (id, idempotency_key, preflight_id, value) VALUES (?, ?, ?, ?)",
    )
    .run(
      "sk_missing_arch_1",
      attempt1Uncertain.idempotencyKey,
      attempt1Uncertain.preflightId,
      JSON.stringify({
        id: "sk_missing_arch_1",
        idempotencyKey: attempt1Uncertain.idempotencyKey,
        preflightId: attempt1Uncertain.preflightId,
        authorityEnvelopeId: "env_missing_arch_1",
        authorityRevision: 1,
        jobId: String(jobId),
        applicationRecordId: attempt1Uncertain.applicationRecordId,
        runId: attempt1Uncertain.runId,
        resultId: attempt1Uncertain.resultId,
        status: "outcome_uncertain",
        outcome: "outcome_uncertain",
        outcomeId: attempt1Uncertain.id,
        revision: 1,
        createdAt: at,
        updatedAt: at,
        armedAt: at,
        revokedAt: null,
      }),
    );
  store
    .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
    .run(
      attempt1Uncertain.id,
      String(jobId),
      JSON.stringify(attempt1Uncertain),
    );
  applications.finishPreparation({
    id: row1.id,
    attempt: 1,
    state: "failed",
    error: "Attempt 1 failed before resume archive.",
  });

  // Attempt 2 starts and saves only its own draft resume artifact (execution_json = null, review_json = null).
  applications.applyJobs({ selection: { ids: [jobId] } });
  const row2 = applications.claimNext()!;
  expect(row2.attempt).toBe(2);
  const draftAttempt2Resume = {
    id: "resume_attempt_2_draft",
    jobId: String(jobId),
    source: "tailored_export" as const,
    fileName: "attempt-2-draft.pdf",
    sourceDocumentId: null,
    exportArtifactId: null,
    filePath: path.resolve("attempt-2-draft.pdf"),
    sha256: "22".repeat(32),
    approvedAt: at,
  };
  expect(
    applications.setResumeArtifact(
      row2.id,
      2,
      draftAttempt2Resume,
      "digest-attempt-2",
    ),
  ).toBe(true);
  expect(applications.getResumeArtifact(row2.id, 1)).toBeNull();

  // Confirm Attempt 1's send via send-guards -> must NOT fabricate submitted details
  // on Attempt 2 using Attempt 2's draft PDF!
  const confirmed = SubmissionOutcomeRecordSchema.parse({
    ...attempt1Uncertain,
    id: "out_missing_arch_1_confirmed",
    outcome: "submitted",
    verifiedAt: at,
    evidence: [
      {
        id: "ev_ma_1",
        kind: "employer_site_state",
        observedAt: at,
        destination: {
          origin: "https://ats.missing-archive.test",
          safePath: "/jobs/1/thanks",
        },
        artifactRefId: null,
        summary: "Confirmed Attempt 1.",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
  const res = await guards.resolveSubmissionOutcome({
    expectedOutcomeId: attempt1Uncertain.id,
    expectedIdempotencyRevision: 1,
    revisedAt: at,
    outcome: confirmed,
  });
  expect(res.status).toBe("recorded");
  expect(applications.followSendLedger(row2.id, 2, confirmed)).toBe(true);
  expect(applications.getApplication(row2.id)?.state).toBe("submitted");
  const detailsRow = store
    .sql(
      "SELECT attempt, execution_json, review_json FROM application_details WHERE application_id = ?",
    )
    .get(row2.id) as {
    attempt: number;
    execution_json: string | null;
    review_json: string | null;
  };
  expect(detailsRow.attempt).toBe(2);
  expect(detailsRow.execution_json).toBeNull();
  expect(detailsRow.review_json).toBeNull();

  // Also verify saveConfirmedSubmissionWork refuses to overwrite a newer
  // attempt that already persisted submitted details when Attempt 1 confirms later.
  const submittedExecAttempt2 = ApplyExecutionResultSchema.parse({
    state: "submitted",
    summary: "Submitted on Attempt 2.",
    detail: "Confirmed on Attempt 2.",
    submittedAt: at,
    outcome: "submitted",
    checkpoints: [],
    questions: [],
    blocker: null,
    listingSignalEvidence: null,
    consentDecisions: [],
    replay: {
      sourceInstructionArtifactId: null,
      sourceDebugEvidenceRefIds: [],
      lastUrl: "https://ats.missing-archive.test/jobs/1",
      checkpointUrls: [],
    },
    visualEvidence: [],
    visualObservationSets: [],
    visualCheckpoints: [],
    nextActionLabel: null,
    modelUse: [],
    questionContexts: [],
    applyUsageTotals: null,
    skipReason: null,
  });
  expect(
    applications.saveConfirmedSubmissionWork(row2.id, {
      currentAttempt: 2,
      attempt: 2,
      resumeArtifact: draftAttempt2Resume,
      execution: submittedExecAttempt2,
      reviewCard: {
        siteLabel: "ArchiveGuard Corp",
        pageUrl: "https://ats.missing-archive.test/jobs/1",
        answers: [
          {
            question: "Full Name",
            answer: "Attempt 2 Submitted",
            source: "your profile",
            written: false,
            groundedIn: [],
          },
        ],
        attachments: [],
        letter: null,
        waitingOnYou: [],
        preparedAt: at,
      },
      authorityEnvelopeId: "env_attempt_2",
      profileDigest: "digest-attempt-2",
    }),
  ).toBe(true);
  // Late Attempt 1 confirmation must NOT overwrite Attempt 2's submitted details!
  expect(
    applications.saveConfirmedSubmissionWork(row2.id, {
      currentAttempt: 2,
      attempt: 1,
      resumeArtifact: {
        ...draftAttempt2Resume,
        id: "resume_attempt_1_late",
        sha256: "11".repeat(32),
      },
      execution: {
        ...submittedExecAttempt2,
        summary: "Late Attempt 1 confirmation.",
      },
      reviewCard: {
        siteLabel: "ArchiveGuard Corp",
        pageUrl: "https://ats.missing-archive.test/jobs/1",
        answers: [
          {
            question: "Full Name",
            answer: "Attempt 1 Overwrite",
            source: "your profile",
            written: false,
            groundedIn: [],
          },
        ],
        attachments: [],
        letter: null,
        waitingOnYou: [],
        preparedAt: at,
      },
      authorityEnvelopeId: "env_missing_arch_1",
      profileDigest: "digest-attempt-1",
    }),
  ).toBe(false);
  const preservedWork = applications.getWork(row2.id);
  expect(preservedWork?.attempt).toBe(2);
  expect(preservedWork?.resumeArtifact.sha256).toBe("22".repeat(32));
  expect(preservedWork?.reviewCard?.answers[0]?.answer).toBe(
    "Attempt 2 Submitted",
  );
});

it("ensureConfirmedSubmissionDetails preserves pre-press sendSnapshot attachments across post-submit invalidations and blocks cross-origin answer bleed", () => {
  const { jobs: store, applications } = open();
  const [jobId, jobId2] = add(store, 2) as [number, number];
  store
    .sql(
      "UPDATE jobs SET company = ?, title = ?, url = ?, apply_url = ? WHERE id = ?",
    )
    .run(
      "Example Co",
      "Fullstack Engineer",
      "https://careers.cleared-form.example/careers/",
      "https://careers.cleared-form.example/careers/",
      jobId,
    );
  store.setStage([jobId], "shortlisted");
  applications.applyJobs({ selection: { ids: [jobId] } }, "autonomous_submit");
  const row = applications.claimNext()!;
  const sha = "ab".repeat(32);
  const at = "2026-12-08T06:39:15.000Z";
  expect(
    applications.setResumeArtifact(
      row.id,
      row.attempt,
      {
        id: "resume_post_submit_clear",
        jobId: String(jobId),
        source: "tailored_export",
        level: "aggressive",
        fileName: "alex-resume.pdf",
        sourceDocumentId: null,
        exportArtifactId: null,
        filePath: path.resolve("alex-resume.pdf"),
        sha256: sha,
        approvedAt: at,
      },
      "digest-post-submit-clear",
    ),
  ).toBe(true);
  // Pre-press send snapshot captured attachments cleanly, then post-submit
  // form clear wrote `removed` into `invalidatedUploadReceipts`.
  applications.saveAttemptProgress(row.id, row.attempt, {
    pageUrl: "https://careers.cleared-form.example/careers/",
    step: { label: null, index: null, total: null },
    filledFields: [],
    uploadedFiles: [],
    invalidatedUploadReceipts: [
      {
        origin: "https://careers.cleared-form.example",
        pageUrl: "https://careers.cleared-form.example/careers/",
        field: "CV",
        fileName: "alex-resume.pdf",
        reason: "removed",
      },
    ],
    sends: [
      {
        sendCallId: "send_cleared_main",
        observation: {
          pageUrl: "https://careers.cleared-form.example/careers/",
          headings: ["Apply for this role"],
          step: { label: null, index: null, total: null },
          answeredFields: ["First name", "CV"],
          missingRequiredFields: [],
          invalidFields: [],
        },
        review: {
          siteLabel: "Example Co",
          pageUrl: "https://careers.cleared-form.example/careers/",
          answers: [
            {
              question: "First name",
              answer: "Alex",
              source: "your profile",
              written: false,
              groundedIn: [],
            },
          ],
          attachments: [
            {
              fieldKey:
                "https://careers.cleared-form.example/careers/||field:file:0|CV",
              field: "CV",
              label: "Your CV",
              fileName: "alex-resume.pdf",
              documentId: "document_resume_resume_post_submit_clear",
              savedSha256: sha,
            },
          ],
          letter: null,
          waitingOnYou: [],
          preparedAt: at,
        },
      },
    ],
  });
  const receipt = SubmissionOutcomeRecordSchema.parse({
    id: "out_cleared_main",
    preflightId: "pre_cleared_main",
    idempotencyKey: "send_cleared_main",
    authorityEnvelopeId: "env_cleared_main",
    authorityRevision: 1,
    jobId: String(jobId),
    applicationRecordId: `application_${row.id}`,
    runId: `application_run_${row.id}`,
    resultId: `application_${row.id}_attempt_${row.attempt}`,
    outcome: "submitted",
    attemptedAt: at,
    verifiedAt: at,
    evidence: [
      {
        id: "ev_cleared_main",
        kind: "employer_site_state",
        observedAt: at,
        destination: {
          origin: "https://careers.cleared-form.example",
          safePath: "/careers/",
        },
        artifactRefId: null,
        summary: "Application received. Thank you!",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
  expect(applications.followSendLedger(row.id, row.attempt, receipt)).toBe(
    true,
  );
  const work = applications.getWork(row.id);
  expect(work?.reviewCard?.attachments).toEqual([
    expect.objectContaining({
      field: "CV",
      fileName: "alex-resume.pdf",
      savedSha256: sha,
    }),
  ]);

  // Subcase 2: Cross-origin paywall answers stored in prior review_json must NOT
  // bleed into a zero-answer auxiliary ATS sendSnapshot on confirmation.
  store
    .sql(
      "UPDATE jobs SET company = ?, title = ?, url = ?, apply_url = ? WHERE id = ?",
    )
    .run(
      "Employer Two",
      "Backend Engineer",
      "https://board.example.test/remote-jobs/role-2",
      "https://board.example.test/remote-jobs/role-2",
      jobId2,
    );
  store.setStage([jobId2], "shortlisted");
  applications.applyJobs({ selection: { ids: [jobId2] } }, "autonomous_submit");
  const row2 = applications.claimNext()!;
  expect(
    applications.setResumeArtifact(
      row2.id,
      row2.attempt,
      {
        id: "resume_aux_cross_origin",
        jobId: String(jobId2),
        source: "tailored_export",
        level: "aggressive",
        fileName: "alex-resume.pdf",
        sourceDocumentId: null,
        exportArtifactId: null,
        filePath: path.resolve("alex-resume.pdf"),
        sha256: sha,
        approvedAt: at,
      },
      "digest-aux-cross-origin",
    ),
  ).toBe(true);
  applications.saveWork(row2.id, {
    attempt: row2.attempt,
    resumeArtifact: applications.getResumeArtifact(row2.id, row2.attempt)!,
    execution: ApplyExecutionResultSchema.parse({
      applicationRecordId: `application_${row2.id}`,
      runId: `application_run_${row2.id}`,
      resultId: `application_${row2.id}_attempt_${row2.attempt}`,
      jobId: String(jobId2),
      mode: "autonomous_submit",
      state: "in_progress",
      outcome: "drafting",
      detail: "In progress",
      submittedAt: at,
      finishedAt: at,
      summary: "In progress",
      reason: "In progress",
      filledFields: [],
      uploadedFiles: [],
      pendingQuestions: [],
      blockers: [],
      consentDecisions: [],
      replay: {
        sourceInstructionArtifactId: null,
        sourceDebugEvidenceRefIds: [],
        lastUrl: "https://board.example.test/onboarding/step_3?context=paywall",
        checkpointUrls: [],
      },
      visualEvidence: [],
      visualObservationSets: [],
      visualCheckpoints: [],
      nextActionLabel: null,
      modelUse: [],
      questionContexts: [],
      applyUsageTotals: null,
      skipReason: null,
    }),
    reviewCard: {
      siteLabel: "Board",
      pageUrl: "https://board.example.test/onboarding/step_3?context=paywall",
      answers: [
        {
          question: "Pro Plan - $29.95/month",
          answer: "Pro Plan - $29.95/month",
          source: "shown on the form",
          written: false,
          groundedIn: [],
        },
      ],
      attachments: [],
      letter: null,
      waitingOnYou: [],
      preparedAt: at,
    },
    authorityEnvelopeId: "env_aux_cross",
    profileDigest: "digest-aux-cross-origin",
  });
  applications.saveAttemptProgress(row2.id, row2.attempt, {
    pageUrl: "https://ats.employer-two.example/jobs/4092",
    step: { label: null, index: null, total: null },
    filledFields: [],
    uploadedFiles: [],
    sends: [
      {
        sendCallId: "send_aux_cross",
        observation: {
          pageUrl: "https://ats.employer-two.example/jobs/4092",
          headings: ["Apply for Backend Engineer"],
          step: { label: null, index: null, total: null },
          answeredFields: ["Resume/CV"],
          missingRequiredFields: [],
          invalidFields: [],
        },
        review: {
          siteLabel: "Employer Two",
          pageUrl: "https://ats.employer-two.example/jobs/4092",
          answers: [],
          attachments: [
            {
              fieldKey:
                "https://ats.employer-two.example/jobs/4092||field:file:0|Resume/CV",
              field: "Resume/CV",
              label: "Your CV",
              fileName: "alex-resume.pdf",
              documentId: "document_resume_resume_aux_cross_origin",
              savedSha256: sha,
            },
          ],
          letter: null,
          waitingOnYou: [],
          preparedAt: at,
        },
      },
    ],
  });
  const receipt2 = SubmissionOutcomeRecordSchema.parse({
    id: "out_aux_cross",
    preflightId: "pre_aux_cross",
    idempotencyKey: "send_aux_cross",
    authorityEnvelopeId: "env_aux_cross",
    authorityRevision: 1,
    jobId: String(jobId2),
    applicationRecordId: `application_${row2.id}`,
    runId: `application_run_${row2.id}`,
    resultId: `application_${row2.id}_attempt_${row2.attempt}`,
    outcome: "submitted",
    attemptedAt: at,
    verifiedAt: at,
    evidence: [
      {
        id: "ev_aux_cross",
        kind: "employer_site_state",
        observedAt: at,
        destination: {
          origin: "https://ats.employer-two.example",
          safePath: "/jobs/4092",
        },
        artifactRefId: null,
        summary: "Thank you for applying!",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
  expect(applications.followSendLedger(row2.id, row2.attempt, receipt2)).toBe(
    true,
  );
  const work2 = applications.getWork(row2.id);
  expect(work2?.reviewCard?.pageUrl).toBe(
    "https://ats.employer-two.example/jobs/4092",
  );
  expect(work2?.reviewCard?.answers).toEqual([]);
  expect(work2?.reviewCard?.attachments).toEqual([
    expect.objectContaining({
      field: "Resume/CV",
      fileName: "alex-resume.pdf",
      savedSha256: sha,
    }),
  ]);
});

it("readSameUrlSendLedgerMatches surfaces cross-board submitted and unresolved uncertain sends while ignoring generic portals and settled uncertain rows", () => {
  const { jobs, applications } = open();
  const submittedAt = Date.parse("2026-12-01T10:00:00.000Z");
  const ids = jobs.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        title: "Staff Platform Engineer",
        company: "Acme Corp",
        location: "Remote",
        workModes: ["remote"],
        url: "https://board-a.example.test/jobs/acme-platform",
        applyUrl: "https://boards.greenhouse.io/acme/jobs/12345",
        sourceId: "board-a",
        sourceLabel: "Board A",
        sourceJobId: "acme-1",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Build distributed platforms.",
        facts: {},
      },
      {
        title: "Different Role",
        company: "Acme Corp",
        location: "Remote",
        workModes: ["remote"],
        url: "https://board-a.example.test/jobs/acme-other",
        applyUrl: "https://boards.greenhouse.io/acme",
        sourceId: "board-a",
        sourceLabel: "Board A",
        sourceJobId: "acme-2",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Other role sharing a generic portal URL.",
        facts: {},
      },
      {
        title: "Uncertain Ledger Role",
        company: "Northstar Labs",
        location: "Remote",
        workModes: ["remote"],
        url: "https://jobs.ashbyhq.com/northstar/req-77",
        applyUrl: "https://jobs.ashbyhq.com/northstar/req-77/application",
        sourceId: "ashby",
        sourceLabel: "Ashby",
        sourceJobId: "northstar-77",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Backend systems.",
        facts: {},
      },
    ],
  }).added;

  const [submittedJobId, genericPortalJobId, uncertainJobId] = ids as [
    number,
    number,
    number,
  ];
  // Confirmed submission on submittedJobId (with an extra recorded form URL in application_details).
  jobs.setStage([submittedJobId, genericPortalJobId], "shortlisted");
  approveOriginalResumesForTests(jobs, [submittedJobId, genericPortalJobId]);
  applications.applyJobs({
    selection: { ids: [submittedJobId, genericPortalJobId] },
  });
  const app1 = applications.claimNext()!;
  const app2 = applications.claimNext()!;
  const submittedApp = app1.jobId === submittedJobId ? app1 : app2;
  const genericApp = app1.jobId === genericPortalJobId ? app1 : app2;

  jobs
    .sql(
      `UPDATE applications
       SET state = 'submitted', submitted_at = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(submittedAt, submittedAt, submittedApp.id);
  jobs
    .sql(
      `INSERT OR REPLACE INTO application_details
       (application_id, attempt, resume_artifact_json, execution_json, review_json, profile_digest)
       VALUES (?, 1, '{}', ?, ?, 'digest')`,
    )
    .run(
      submittedApp.id,
      JSON.stringify({
        replay: { lastUrl: "https://ats.acme.example.test/apply/req-12345" },
      }),
      JSON.stringify({
        pageUrl: "https://ats.acme.example.test/apply/req-12345",
      }),
    );

  // Generic portal job is also submitted, but only shares generic portal URL https://boards.greenhouse.io/acme.
  jobs
    .sql(
      `UPDATE applications
       SET state = 'submitted', submitted_at = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(submittedAt, submittedAt, genericApp.id);

  // Add an unresolved uncertain ledger row and a settled uncertain ledger row in send_outcomes.
  const unresolvedOutcome = SubmissionOutcomeRecordSchema.parse({
    id: "outcome_unresolved_1",
    preflightId: "pf_unresolved_1",
    idempotencyKey: "idem_unresolved_1",
    authorityEnvelopeId: "env_1",
    authorityRevision: 1,
    runId: "run_1",
    jobId: String(uncertainJobId),
    resultId: "res_1",
    applicationRecordId: "app_ledger_1",
    outcome: "outcome_uncertain",
    attemptedAt: "2026-12-02T10:00:00.000Z",
    verifiedAt: null,
    evidence: [
      {
        id: "ev_1",
        kind: "employer_site_state",
        observedAt: "2026-12-02T10:00:05.000Z",
        destination: {
          origin: "https://jobs.ashbyhq.com",
          safePath: "/northstar/req-77/application",
        },
        artifactRefId: null,
        summary: "Submit timed out before confirmation.",
      },
    ],
    retry: { eligible: false, blockReason: "outcome_uncertain" },
    browserAction: {
      reason: "timeout",
      detail: "Timed out waiting for confirmation.",
      actionAttempted: true,
      actionIssued: true,
      actionCompleted: false,
      requestsObservedDuringAction: 1,
    },
  });
  jobs
    .sql(
      `INSERT INTO send_outcomes (id, job_id, value)
       VALUES (?, ?, ?)`,
    )
    .run(
      unresolvedOutcome.id,
      unresolvedOutcome.jobId,
      JSON.stringify(unresolvedOutcome),
    );
  const settledUncertainOutcome = SubmissionOutcomeRecordSchema.parse({
    ...unresolvedOutcome,
    id: "outcome_settled_uncertain_1",
    preflightId: "pf_settled_1",
    idempotencyKey: "idem_settled_1",
    outcome: "outcome_uncertain",
  });
  const settledFinalOutcome = SubmissionOutcomeRecordSchema.parse({
    ...settledUncertainOutcome,
    id: "outcome_settled_final_1",
    outcome: "not_submitted",
    retry: { eligible: false, blockReason: "policy_decision" },
  });
  for (const rec of [settledUncertainOutcome, settledFinalOutcome]) {
    jobs
      .sql(`INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)`)
      .run(rec.id, rec.jobId, JSON.stringify(rec));
  }

  // Matches by specific applyUrl OR recorded form URL even with a completely different board URL / employer name.
  const byApplyUrl = readSameUrlSendLedgerMatches(jobs, {
    urls: [
      "https://board-b.example.test/remote-jobs/acme-platform",
      "https://boards.greenhouse.io/acme/jobs/12345?utm_source=boardb",
    ],
  });
  expect(byApplyUrl).toHaveLength(1);
  expect(byApplyUrl[0]).toMatchObject({
    applicationId: submittedApp.id,
    jobId: submittedJobId,
    company: "Acme Corp",
    title: "Staff Platform Engineer",
    state: "submitted",
  });

  const byRecordedUrl = readSameUrlSendLedgerMatches(jobs, {
    urls: ["https://ats.acme.example.test/apply/req-12345"],
  });
  expect(byRecordedUrl).toHaveLength(1);
  expect(byRecordedUrl[0]?.applicationId).toBe(submittedApp.id);

  // excludeApplicationId hides that application row (e.g. an active uncertain row on retry)
  // without hiding unrelated submitted applications.
  jobs.setStage([uncertainJobId], "shortlisted");
  approveOriginalResumesForTests(jobs, [uncertainJobId]);
  applications.applyJobs({ selection: { ids: [uncertainJobId] } });
  const uncertainApp = applications.claimNext()!;
  jobs
    .sql(`UPDATE applications SET state = 'uncertain' WHERE id = ?`)
    .run(uncertainApp.id);
  const withSelf = readSameUrlSendLedgerMatches(jobs, {
    urls: ["https://jobs.ashbyhq.com/northstar/req-77/application"],
  });
  expect(withSelf.some((m) => m.applicationId === uncertainApp.id)).toBe(true);
  const withoutSelf = readSameUrlSendLedgerMatches(jobs, {
    urls: ["https://jobs.ashbyhq.com/northstar/req-77/application"],
    excludeApplicationId: uncertainApp.id,
  });
  expect(withoutSelf.some((m) => m.applicationId === uncertainApp.id)).toBe(
    false,
  );
  // The unresolved send_outcomes ledger row still matches, while the settled uncertain pair is skipped.
  expect(withoutSelf).toHaveLength(1);
  expect(withoutSelf[0]).toMatchObject({
    applicationId: null,
    jobId: uncertainJobId,
    company: "Northstar Labs",
    state: "uncertain",
  });

  // Generic portal URLs never produce false cross-role collisions.
  expect(
    readSameUrlSendLedgerMatches(jobs, {
      urls: ["https://boards.greenhouse.io/acme"],
    }),
  ).toEqual([]);

  // Intermediate non-final navigation receipts visited while applying for role A
  // must NEVER falsely match a distinct vacancy (role B) as already submitted,
  // while role A's final receipt URL still matches role A.
  jobs
    .sql(
      `UPDATE application_details
       SET execution_json = ?
       WHERE application_id = ?`,
    )
    .run(
      JSON.stringify({
        replay: { lastUrl: "https://ats.acme.example.test/apply/req-12345" },
        stepReceipts: [
          {
            kind: "intermediate",
            url: "https://ats.acme.example.test/apply/distinct-role-b",
          },
          {
            kind: "final",
            url: "https://ats.acme.example.test/apply/req-12345/confirmation",
          },
        ],
      }),
      submittedApp.id,
    );
  expect(
    readSameUrlSendLedgerMatches(jobs, {
      urls: ["https://ats.acme.example.test/apply/distinct-role-b"],
    }),
  ).toEqual([]);
  const byFinalReceiptUrl = readSameUrlSendLedgerMatches(jobs, {
    urls: ["https://ats.acme.example.test/apply/req-12345/confirmation"],
  });
  expect(byFinalReceiptUrl).toHaveLength(1);
  expect(byFinalReceiptUrl[0]?.applicationId).toBe(submittedApp.id);
});

it("surfaces employer-wide unresolved Needs you summaries, employer filter/search, pre-queue notices, opt-in blocker skip, and same-employer exact-prompt reuse without waking other employers", () => {
  const { jobs, applications } = open();
  const memory = applications.needsYou;

  const { added } = jobs.saveFoundJobs({
    searchId: "batch10",
    jobs: [
      {
        title: "Backend Engineer",
        company: "Canonical",
        location: "Remote EMEA",
        workModes: ["remote"],
        url: "https://jobs.example.test/canonical-1",
        applyUrl: "https://boards.greenhouse.io/canonical/jobs/1",
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "c1",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Canonical role 1",
      },
      {
        title: "Distributed Systems Engineer",
        company: "Canonical Ltd",
        location: "Remote EMEA",
        workModes: ["remote"],
        url: "https://jobs.example.test/canonical-2",
        applyUrl: "https://job-boards.greenhouse.io/canonical/jobs/2",
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "c2",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Canonical role 2",
      },
      {
        title: "Platform Engineer",
        company: "Canonical",
        location: "Remote EMEA",
        workModes: ["remote"],
        url: "https://jobs.example.test/canonical-3",
        applyUrl: "https://job-boards.greenhouse.io/canonical/jobs/3",
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "c3",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Canonical role 3",
      },
      {
        title: "Research Engineer",
        company: "OpenAI",
        location: "London, UK",
        workModes: ["hybrid"],
        url: "https://jobs.example.test/openai-1",
        applyUrl: "https://jobs.ashbyhq.com/openai/1",
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "o1",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "OpenAI role 1",
      },
      {
        title: "Systems Engineer",
        company: "OpenAI",
        location: "London, UK",
        workModes: ["hybrid"],
        url: "https://jobs.example.test/openai-2",
        applyUrl: "https://jobs.ashbyhq.com/openai/2",
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "o2",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "OpenAI role 2",
      },
      {
        title: "Product Engineer",
        company: "Northwind",
        location: "Remote",
        workModes: ["remote"],
        url: "https://jobs.example.test/northwind-1",
        applyUrl: "https://jobs.ashbyhq.com/northwind/1",
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "n1",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Northwind role 1",
      },
    ],
  });
  approveOriginalResumesForTests(jobs, added);
  const [can1, can2, can3, oai1, oai2, nw1] = added as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];

  // Queue and pause Canonical #1 and OpenAI #1 on unresolved Needs you cards.
  applications.applyJobs({ selection: { ids: [can1, oai1] } });
  const can1App = applications.claimNext()!;
  const oai1App = applications.claimNext()!;

  const canAsk1 = memory.request(
    question(can1App.id, can1App.attempt, {
      fieldKey: "high_school_math",
      key: "canonical_math_a",
      scope: { siteOrigin: "https://boards.greenhouse.io" },
      prompt: "How did you perform in mathematics at high school?",
      input: "text",
      reusePrompt: true,
    }),
    { reuseAnswers: false },
  );
  if (canAsk1.status !== "needs_you")
    throw new Error("Expected Canonical card 1");
  const canAsk2 = memory.request(
    question(can1App.id, can1App.attempt, {
      fieldKey: "companies_count",
      key: "canonical_companies_a",
      scope: { siteOrigin: "https://boards.greenhouse.io" },
      prompt: "How many companies have you worked for in the past ten years?",
      input: "choice",
      options: ["1", "2", "3+"],
      reusePrompt: true,
    }),
    { reuseAnswers: false },
  );
  if (canAsk2.status !== "needs_you")
    throw new Error("Expected Canonical card 2");

  // OpenAI prompt deliberately omits "OpenAI" from its text (just like ny=238).
  const oaiAsk = memory.request(
    question(oai1App.id, oai1App.attempt, {
      fieldKey: "london_hybrid",
      key: "openai_london_hybrid",
      scope: { siteOrigin: "https://jobs.ashbyhq.com" },
      prompt:
        "Can you commit to working three days per week from the London office?",
      input: "boolean",
      reusePrompt: true,
    }),
    { reuseAnswers: false },
  );
  if (oaiAsk.status !== "needs_you") throw new Error("Expected OpenAI card");

  // 1) list() returns employerSummaries sorted by open task count, supports employer filter, and finds OpenAI via company-name text search.
  const allPage = memory.list({});
  expect(allPage.employerSummaries).toMatchObject([
    {
      company: "Canonical",
      employerKey: "canonical",
      openTaskCount: 2,
      waitingApplicationCount: 1,
    },
    {
      company: "OpenAI",
      employerKey: "openai",
      openTaskCount: 1,
      waitingApplicationCount: 1,
    },
  ]);
  const openAiByEmployer = memory.list({ employer: "OpenAI" });
  expect(openAiByEmployer.rows.map((r) => r.id)).toEqual([oaiAsk.task.id]);
  expect(openAiByEmployer.total).toBe(1);
  const openAiByText = memory.list({ text: "OpenAI" });
  expect(openAiByText.rows.map((r) => r.id)).toEqual([oaiAsk.task.id]);

  // 2) Opt-in skipEmployersWithOpenNeedsYou skips Canonical Ltd & OpenAI siblings while queueing Northwind.
  const optInSkip = applications.applyJobs({
    selection: { ids: [can2, oai2, nw1] },
    bulk: true,
    skipEmployersWithOpenNeedsYou: true,
  });
  expect(optInSkip.queuedJobIds).toEqual([nw1]);
  expect(optInSkip.skipped).toMatchObject([
    { jobId: can2, reason: "employer_needs_you" },
    { jobId: oai2, reason: "employer_needs_you" },
  ]);

  // 3) Default queueing is non-blocking and surfaces employerNeedsYouNotices for sibling roles.
  const defaultQueue = applications.applyJobs({
    selection: { ids: [can2, can3] },
    bulk: true,
  });
  expect(defaultQueue.queuedJobIds).toEqual([can2, can3]);
  expect(defaultQueue.employerNeedsYouNotices).toMatchObject([
    {
      company: "Canonical",
      employerKey: "canonical",
      openTaskCount: 2,
      queuedJobIds: [can2, can3],
    },
  ]);

  // 4) Same-employer request() deduplicates exact normalized prompt across ATS host variants (boards vs job-boards).
  const nw1App = applications.claimNext()!;
  const can2App = applications.claimNext()!;
  const can3App = applications.claimNext()!;
  expect(nw1App.jobId).toBe(nw1);
  const deduped = memory.request(
    question(can2App.id, can2App.attempt, {
      fieldKey: "high_school_math_sibling",
      key: "canonical_math_b",
      scope: { siteOrigin: "https://job-boards.greenhouse.io" },
      prompt: "How did you perform in mathematics at high school?",
      input: "text",
      reusePrompt: true,
    }),
    { reuseAnswers: false },
  );
  expect(deduped).toMatchObject({
    status: "needs_you",
    task: { id: canAsk1.task.id },
  });

  // 5) Even when two same-employer tasks exist with slightly different choice options, answering once resolves compatible same-employer duplicates without waking a different employer.
  const can3Dup = memory.request(
    question(can3App.id, can3App.attempt, {
      fieldKey: "companies_count_v2",
      key: "canonical_companies_b",
      scope: { siteOrigin: "https://job-boards.greenhouse.io" },
      prompt: "How many companies have you worked for in the past ten years?",
      input: "choice",
      options: ["1", "2", "3", "4+"],
      reusePrompt: true,
    }),
    { reuseAnswers: false },
  );
  if (can3Dup.status !== "needs_you")
    throw new Error("Expected Canonical dup card");
  expect(can3Dup.task.id).not.toBe(canAsk2.task.id);

  // Different employer asking the exact same prompt must NOT be resolved or woken.
  const nwAsk = memory.request(
    question(nw1App.id, nw1App.attempt, {
      fieldKey: "companies_count_nw",
      key: "northwind_companies",
      scope: { siteOrigin: "https://boards.greenhouse.io" },
      prompt: "How many companies have you worked for in the past ten years?",
      input: "choice",
      options: ["1", "2", "3", "4+"],
      reusePrompt: true,
    }),
    { reuseAnswers: false },
  );
  if (nwAsk.status !== "needs_you") throw new Error("Expected Northwind card");

  const ansResult = memory.answer({
    id: canAsk2.task.id,
    answer: "2",
    remember: true,
  });
  expect(ansResult.resolved).toBe(true);
  // Canonical #3's duplicate open card was resolved and re-queued, while Northwind stayed paused!
  expect(memory.details(can3Dup.task.id)).toBeNull();
  expect(applications.getApplication(can3App.id)?.state).toBe("queued");
  expect(memory.details(nwAsk.task.id)).not.toBeNull();
  expect(applications.getApplication(nw1App.id)?.state).toBe("needs_you");

  // The same bulk request that skipped oai2 above can proceed after the
  // question is parked. The original form still needs its own answer.
  expect(memory.park({ taskIds: [oaiAsk.task.id], parked: true }).changed).toBe(
    1,
  );
  const afterPark = applications.applyJobs({
    selection: { ids: [oai2] },
    bulk: true,
    skipEmployersWithOpenNeedsYou: true,
  });
  expect(afterPark.queuedJobIds).toEqual([oai2]);
  expect(applications.getApplication(oai1App.id)?.state).toBe("needs_you");
  expect(memory.details(oaiAsk.task.id)?.task.parkedAt).toBeTruthy();
  expect(memory.details(nwAsk.task.id)?.task.parkedAt).toBeUndefined();
});

it("keeps distinct employers isolated on shared ATS hosts (same key, identical prompt, and similar names like Acme Solutions vs Acme Software)", () => {
  const { jobs, applications } = open();
  const { added } = jobs.saveFoundJobs({
    searchId: "employer-isolation",
    jobs: [
      {
        title: "Engineer",
        company: "Acme",
        location: "Remote",
        workModes: ["remote"],
        url: "https://jobs.example.test/acme-1",
        applyUrl: "https://boards.greenhouse.io/acme/jobs/1",
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "acme-1",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Acme role",
      },
      {
        title: "Engineer",
        company: "Northwind",
        location: "Remote",
        workModes: ["remote"],
        url: "https://jobs.example.test/nw-1",
        applyUrl: "https://boards.greenhouse.io/northwind/jobs/1",
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "nw-1",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Northwind role",
      },
      {
        title: "Engineer",
        company: "Acme Solutions",
        location: "Remote",
        workModes: ["remote"],
        url: "https://jobs.example.test/acme-sol-1",
        applyUrl: "https://boards.greenhouse.io/acme-solutions/jobs/1",
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "acme-sol-1",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Acme Solutions role",
      },
      {
        title: "Engineer",
        company: "Acme Software",
        location: "Remote",
        workModes: ["remote"],
        url: "https://jobs.example.test/acme-soft-1",
        applyUrl: "https://job-boards.greenhouse.io/acme-software/jobs/1",
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "acme-soft-1",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Acme Software role",
      },
    ],
  });
  approveOriginalResumesForTests(jobs, added);
  applications.applyJobs({ selection: { ids: added } });
  const appAcme = applications.claimNext()!;
  const appNw = applications.claimNext()!;
  const appSol = applications.claimNext()!;
  const appSoft = applications.claimNext()!;
  const memory = applications.needsYou;

  // Same key + identical prompt on shared boards.greenhouse.io must NOT merge Acme and Northwind.
  const acmeAsk = memory.request(
    question(appAcme.id, appAcme.attempt, {
      fieldKey: "why_here",
      key: "why_work_here",
      scope: { siteOrigin: "https://boards.greenhouse.io" },
      prompt: "Why do you want to work here?",
      input: "text",
      reusePrompt: true,
    }),
    { reuseAnswers: false },
  );
  const nwAsk = memory.request(
    question(appNw.id, appNw.attempt, {
      fieldKey: "why_here",
      key: "why_work_here",
      scope: { siteOrigin: "https://boards.greenhouse.io" },
      prompt: "Why do you want to work here?",
      input: "text",
      reusePrompt: true,
    }),
    { reuseAnswers: false },
  );
  if (acmeAsk.status !== "needs_you" || nwAsk.status !== "needs_you") {
    throw new Error("Expected separate open tasks for Acme and Northwind");
  }
  expect(acmeAsk.task.id).not.toBe(nwAsk.task.id);

  // Answering Acme (remember: false) must only wake Acme, never Northwind.
  const ansAcme = memory.answer({
    id: acmeAsk.task.id,
    answer: "I love Acme's developer platform.",
    remember: false,
  });
  expect(ansAcme).toEqual({ resolved: true, queued: 1 });
  expect(applications.getApplication(appAcme.id)?.state).toBe("queued");
  expect(applications.getApplication(appNw.id)?.state).toBe("needs_you");

  // Acme Solutions vs Acme Software across Greenhouse hosts must stay strictly isolated.
  const solAsk = memory.request(
    question(appSol.id, appSol.attempt, {
      fieldKey: "work_style",
      key: "sol_work_style",
      scope: { siteOrigin: "https://boards.greenhouse.io" },
      prompt: "What interests you about our engineering team?",
      input: "text",
      reusePrompt: true,
    }),
    { reuseAnswers: false },
  );
  const softAsk = memory.request(
    question(appSoft.id, appSoft.attempt, {
      fieldKey: "work_style",
      key: "soft_work_style",
      scope: { siteOrigin: "https://job-boards.greenhouse.io" },
      prompt: "What interests you about our engineering team?",
      input: "text",
      reusePrompt: true,
    }),
    { reuseAnswers: false },
  );
  if (solAsk.status !== "needs_you" || softAsk.status !== "needs_you") {
    throw new Error(
      "Expected separate open tasks for Acme Solutions and Acme Software",
    );
  }
  expect(solAsk.task.id).not.toBe(softAsk.task.id);

  const ansSol = memory.answer({
    id: solAsk.task.id,
    answer: "Acme Solutions' consulting practice.",
    remember: true,
  });
  expect(ansSol).toEqual({ resolved: true, queued: 1 });
  expect(applications.getApplication(appSol.id)?.state).toBe("queued");
  expect(applications.getApplication(appSoft.id)?.state).toBe("needs_you");
});

it("enforces user-editable per-employer 7-day pacing in bulk waves and durable site-level quota cooldowns with manual retry override", () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const applications = createApplicationStore(store);

  const makeJob = (n: number, company: string, url: string): FoundJob => ({
    title: `Systems Engineer ${n}`,
    company,
    location: "Remote",
    workModes: ["remote"],
    url,
    applyUrl: url,
    sourceId: "board",
    sourceLabel: "Board",
    sourceJobId: `pacing_${n}`,
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: `Role ${n}`,
  });

  const ids = store.saveFoundJobs({
    searchId: null,
    jobs: [
      makeJob(1, "Cloudflare", "https://job-boards.example.test/cloudflare/1"),
      makeJob(
        2,
        "Cloudflare, Inc.",
        "https://job-boards.example.test/cloudflare/2",
      ),
      makeJob(3, "Cloudflare", "https://job-boards.example.test/cloudflare/3"),
      makeJob(4, "Cloudflare", "https://job-boards.example.test/cloudflare/4"),
      makeJob(5, "Northwind", "https://quota-board.example.test/jobs/5"),
      makeJob(6, "Contoso", "https://quota-board.example.test/jobs/6"),
      makeJob(7, "Fabrikam", "https://quota-board.example.test/jobs/7"),
    ],
  }).added;
  store.setStage(ids, "shortlisted");
  approveOriginalResumesForTests(store, ids);
  const [cf1, cf2, cf3, cf4, qb1, qb2, qb3] = ids as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];

  // Bulk wave with limit = 2 queues only 2 Cloudflare roles (normalizing ", Inc.") + both other employers.
  const paced = applications.applyJobs(
    { selection: { ids: [cf1, cf2, cf3, cf4, qb1, qb2] }, bulk: true },
    "autonomous_submit",
    undefined,
    { maxApplicationsPerEmployerPerWeek: 2 },
  );
  expect(paced.queuedJobIds).toEqual([cf1, cf2, qb1, qb2]);
  expect(paced.skipped).toMatchObject([
    { jobId: cf3, reason: "employer_pacing_limit" },
    { jobId: cf4, reason: "employer_pacing_limit" },
  ]);
  expect(applications.isQueuedInBulk(applications.forJobs([cf1])[0]!.id)).toBe(
    true,
  );

  // Unlimited (null) queues the remaining Cloudflare roles without pacing skips.
  const unlimited = applications.applyJobs(
    { selection: { ids: [cf3, cf4] }, bulk: true },
    "autonomous_submit",
    undefined,
    { maxApplicationsPerEmployerPerWeek: null },
  );
  expect(unlimited.queuedJobIds).toEqual([cf3, cf4]);

  // Recording a site-level quota cooldown pauses sibling queued rows on that origin.
  const qb1App = applications.forJobs([qb1])[0]!;
  const qb2App = applications.forJobs([qb2])[0]!;
  const cooldown = applications.recordSiteQuotaCooldown({
    origin: "https://quota-board.example.test/jobs/5",
    quote: "You have reached your weekly limit of 10 applications.",
    scope: "account",
    resetHint: "Resets Monday",
    cooldownHours: 48,
    sourceApplicationId: qb1App.id,
  });
  expect(cooldown.origin).toBe("https://quota-board.example.test");
  expect(
    applications.getActiveSiteQuotaCooldown("https://quota-board.example.test"),
  ).toMatchObject({
    origin: "https://quota-board.example.test",
    quote: "You have reached your weekly limit of 10 applications.",
  });
  const paused = applications.pauseQueuedForSiteQuota(
    cooldown.origin,
    "Paused by site quota.",
    qb1App.id,
  );
  expect(paused).toBe(1);
  expect(applications.getApplication(qb2App.id)?.state).toBe("stopped");
  expect(applications.getApplication(qb1App.id)?.state).toBe("queued");

  // Subsequent bulk apply on that cooled-down origin skips fresh candidates with site_quota_cooldown.
  const blockedBulk = applications.applyJobs(
    { selection: { ids: [qb3] }, bulk: true },
    "autonomous_submit",
  );
  expect(blockedBulk.queued).toBe(0);
  expect(blockedBulk.skipped).toMatchObject([
    { jobId: qb3, reason: "site_quota_cooldown" },
  ]);

  // Automatic retry (e.g. provider recovery / declaration recheck) preserves bulk flag and active cooldown.
  expect(
    applications.retryPreparation(qb2App.id, qb2App.attempt, {
      automatic: true,
    }),
  ).toBe(true);
  expect(
    applications.getActiveSiteQuotaCooldown("https://quota-board.example.test"),
  ).not.toBeNull();
  expect(applications.isQueuedInBulk(qb2App.id)).toBe(true);
  expect(
    applications.pauseQueuedForSiteQuota(
      cooldown.origin,
      "Paused by site quota.",
      qb1App.id,
    ),
  ).toBe(1);

  // Explicit manual retry clears the site quota cooldown and marks queued_in_bulk = 0.
  expect(applications.retryPreparation(qb2App.id, qb2App.attempt)).toBe(true);
  expect(
    applications.getActiveSiteQuotaCooldown("https://quota-board.example.test"),
  ).toBeNull();
  expect(applications.isQueuedInBulk(qb2App.id)).toBe(false);
});

it("includes disposition='blocked' open needs_you applications (e.g. CAPTCHA wall) in open-employer blocker gating and employerIdentityForTask while still excluding disposition='skipped'", () => {
  const { jobs, applications } = open();
  const [deelBlocked, deelSibling, skippedFirst, skippedSibling] = add(
    jobs,
    4,
  ) as [number, number, number, number];
  jobs
    .sql("UPDATE jobs SET company = 'Deel' WHERE id IN (?, ?)")
    .run(deelBlocked, deelSibling);
  jobs
    .sql("UPDATE jobs SET company = 'SkippedCorp' WHERE id IN (?, ?)")
    .run(skippedFirst, skippedSibling);

  // Queue and park deelBlocked in state='needs_you' WITH disposition='blocked' (matching live Deel CAPTCHA #638).
  applications.applyJobs({ selection: { ids: [deelBlocked, skippedFirst] } });
  const app1 = applications.claimNext()!;
  const app2 = applications.claimNext()!;
  const deelApp = app1.jobId === deelBlocked ? app1 : app2;
  const skippedApp = app1.jobId === skippedFirst ? app1 : app2;

  const deelTask = applications.needsYou.request({
    applicationId: deelApp.id,
    attempt: deelApp.attempt,
    kind: "captcha",
    fieldKey: "deel-captcha-wall",
    key: "deel-captcha-wall",
    scope: { siteOrigin: "https://jobs.deel.example.test" },
    prompt: "Complete the CAPTCHA verification on Deel.",
    input: "text",
    options: [],
  });
  expect(deelTask.status).toBe("needs_you");
  jobs
    .sql("UPDATE applications SET disposition = 'blocked' WHERE id = ?")
    .run(deelApp.id);

  // Park skippedApp with disposition='skipped' and an open task.
  applications.needsYou.request({
    applicationId: skippedApp.id,
    attempt: skippedApp.attempt,
    kind: "question",
    fieldKey: "skip-q",
    key: "skip-q",
    scope: {},
    prompt: "Optional skipped question",
    input: "text",
    options: [],
  });
  jobs
    .sql("UPDATE applications SET disposition = 'skipped' WHERE id = ?")
    .run(skippedApp.id);

  // Bulk Apply with skipEmployersWithOpenNeedsYou=true MUST skip deelSibling (blocked CAPTCHA wall)
  // while still queueing skippedSibling (disposition='skipped' does not block employer siblings).
  const bulk = applications.applyJobs(
    {
      selection: { ids: [deelSibling, skippedSibling] },
      bulk: true,
      skipEmployersWithOpenNeedsYou: true,
    },
    "autonomous_submit",
  );
  expect(bulk.queuedJobIds).toEqual([skippedSibling]);
  expect(bulk.skipped).toMatchObject([
    { jobId: deelSibling, reason: "employer_needs_you" },
  ]);

  // Needs you employer grouping (employerIdentityForTask in needs-you.ts) also recognizes
  // the disposition='blocked' Deel CAPTCHA task by company/employer search.
  const listed = applications.needsYou.list({ employer: "Deel" });
  expect(listed.rows.map((item) => item.id)).toContain(
    deelTask.status === "needs_you" ? deelTask.task.id : -1,
  );
});

it("confirmed-submission-details matches upload invalidations across expanded multi-step segments (profile, experience, questions, preview, summary) while isolating sibling postings", () => {
  const { jobs, applications } = open();
  const stepPairs: ReadonlyArray<[string, string]> = [
    ["profile", "preview"],
    ["experience", "summary"],
    ["questions", "attachments"],
  ];
  const jobIds = add(jobs, stepPairs.length + 1);
  const at = "2026-12-09T18:00:00.000Z";
  const sha = "a".repeat(64);

  const confirmWithUploadAndInvalidation = (
    jobId: number,
    uploadUrl: string,
    invalidationUrl: string,
    seed: string,
  ) => {
    applications.applyJobs(
      { selection: { ids: [jobId] } },
      "autonomous_submit",
    );
    const row = applications.claimNext()!;
    expect(
      applications.setResumeArtifact(
        row.id,
        row.attempt,
        {
          id: `resume_step_${seed}`,
          jobId: String(jobId),
          source: "tailored_export",
          level: "aggressive",
          fileName: "alex-resume.pdf",
          sourceDocumentId: null,
          exportArtifactId: null,
          filePath: path.resolve("alex-resume.pdf"),
          sha256: sha,
          approvedAt: at,
        },
        `digest-step-${seed}`,
      ),
    ).toBe(true);
    applications.saveAttemptProgress(row.id, row.attempt, {
      pageUrl: invalidationUrl,
      step: { label: null, index: null, total: null },
      filledFields: [],
      uploadedFiles: [],
      uploadReceipts: [
        {
          fieldKey: `${uploadUrl}||field:file:0|Resume`,
          field: "Resume",
          label: "Your CV",
          fileName: "alex-resume.pdf",
          documentId: `document_resume_resume_step_${seed}`,
          savedSha256: sha,
          origin: "https://ats.example.test",
          pageUrl: uploadUrl,
        },
      ],
      invalidatedUploadReceipts: [
        {
          origin: "https://ats.example.test",
          pageUrl: invalidationUrl,
          field: "Resume",
          fileName: "alex-resume.pdf",
          reason: "removed",
        },
      ],
      sends: [],
    });
    const receipt = SubmissionOutcomeRecordSchema.parse({
      id: `out_step_${seed}`,
      preflightId: `pre_step_${seed}`,
      idempotencyKey: `send_step_${seed}`,
      authorityEnvelopeId: `env_step_${seed}`,
      authorityRevision: 1,
      jobId: String(jobId),
      applicationRecordId: `application_${row.id}`,
      runId: `application_run_${row.id}`,
      resultId: `application_${row.id}_attempt_${row.attempt}`,
      outcome: "submitted",
      attemptedAt: at,
      verifiedAt: at,
      evidence: [
        {
          id: `ev_step_${seed}`,
          kind: "employer_site_state",
          observedAt: at,
          destination: {
            origin: "https://ats.example.test",
            safePath: new URL(invalidationUrl).pathname,
          },
          artifactRefId: null,
          summary: "Application received.",
        },
      ],
      retry: { eligible: false, blockReason: "submission_confirmed" },
    });
    expect(applications.followSendLedger(row.id, row.attempt, receipt)).toBe(
      true,
    );
    return applications.getWork(row.id);
  };

  stepPairs.forEach(([uploadStep, invalidateStep], index) => {
    const work = confirmWithUploadAndInvalidation(
      jobIds[index]!,
      `https://ats.example.test/acme/job-42/${uploadStep}`,
      `https://ats.example.test/acme/job-42/${invalidateStep}`,
      `${index}`,
    );
    expect(work?.reviewCard?.attachments).toEqual([]);
  });

  // An invalidation on a sibling posting (/acme/job-99/preview) must NOT
  // clobber an attachment uploaded on /acme/job-42/profile.
  const isolatedWork = confirmWithUploadAndInvalidation(
    jobIds[stepPairs.length]!,
    "https://ats.example.test/acme/job-42/profile",
    "https://ats.example.test/acme/job-99/preview",
    "isolated",
  );
  expect(isolatedWork?.reviewCard?.attachments).toHaveLength(1);
  expect(isolatedWork?.reviewCard?.attachments[0]?.fileName).toBe(
    "alex-resume.pdf",
  );
});

it("setResumeArtifact preserves prior execution, review card, and send evidence across crash/restart before the next checkpoint and supports both delayed attempt-1 and attempt-2 confirmations", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-set-resume-durable-"));
  folders.push(folder);
  const dbPath = path.join(folder, "job-finder.sqlite");
  const { jobs, applications } = open(dbPath);
  const [jobDelayed1, jobConfirm2] = add(jobs, 2) as [number, number];
  const at = "2026-12-12T08:00:00.000Z";
  const sha1 = "1".repeat(64);
  const sha2 = "2".repeat(64);
  const makeResume = (
    jobId: number,
    id: string,
    sha: string,
    fileName: string,
  ): ApplicationResumeArtifact => ({
    id,
    jobId: String(jobId),
    source: "tailored_export",
    sourceDocumentId: null,
    exportArtifactId: `exp_${id}`,
    fileName,
    filePath: path.join(folder, fileName),
    sha256: sha,
    approvedAt: at,
    level: "tailored",
  });

  // Case 1: Attempt 1 saves full execution + review card; Attempt 2 calls
  // setResumeArtifact and crashes before saveWork. After SQLite restart,
  // Attempt 1's execution/review/checkpoints stay intact AND a delayed
  // Attempt-1 confirmation upgrades them without losing answers or resume.
  applications.applyJobs({ selection: { ids: [jobDelayed1] } });
  const app1 = applications.claimNext()!;
  const resume1 = makeResume(jobDelayed1, "r1", sha1, "attempt1.pdf");
  const resume2 = makeResume(jobDelayed1, "r2", sha2, "attempt2.pdf");
  expect(
    applications.saveWork(app1.id, {
      attempt: app1.attempt,
      resumeArtifact: resume1,
      execution: ApplyExecutionResultSchema.parse({
        state: "paused",
        summary: "Waiting on verification",
        detail: "Filled 2 fields and submitted",
        submittedAt: null,
        outcome: null,
        nextActionLabel: "Open form",
        checkpoints: [
          {
            id: "cp_action_1",
            at,
            label: "Filled application fields",
            detail: "Entered work authorization and cover letter",
            state: "paused",
            visualEvidence: [],
          },
        ],
      }),
      reviewCard: {
        siteLabel: "Acme",
        pageUrl: "https://ats.acme.test/jobs/1/apply",
        answers: [
          {
            question: "Why Acme?",
            answer: "Distributed systems work",
            source: "your profile",
            written: false,
            groundedIn: [],
          },
        ],
        attachments: [
          {
            field: "Resume",
            label: "Your CV",
            fileName: "attempt1.pdf",
            documentId: "document_resume_r1",
            savedSha256: sha1,
          },
        ],
        letter: {
          text: "Cover letter body",
          fields: ["Cover letter"],
          groundedIn: [],
        },
        waitingOnYou: [],
        preparedAt: at,
      },
      authorityEnvelopeId: "env_attempt_1",
      profileDigest: "digest-1",
    }),
  ).toBe(true);
  applications.finishPreparation({
    id: app1.id,
    attempt: app1.attempt,
    state: "stopped",
    error: "Interrupted",
  });
  applications.retryPreparation(app1.id, app1.attempt);
  const app2 = applications.claimNext()!;
  expect(app2.attempt).toBe(2);
  expect(
    applications.setResumeArtifact(app2.id, app2.attempt, resume2, "digest-2"),
  ).toBe(true);
  // Simulate crash/restart BEFORE Attempt 2 reaches saveWork.
  jobs.close();

  const restarted = open(dbPath);
  const workAfterCrash = restarted.applications.getWork(app1.id);
  expect(workAfterCrash?.attempt).toBe(1);
  expect(workAfterCrash?.resumeArtifact.sha256).toBe(sha1);
  expect(workAfterCrash?.authorityEnvelopeId).toBe("env_attempt_1");
  expect(workAfterCrash?.execution.checkpoints[0]?.id).toBe("cp_action_1");
  expect(workAfterCrash?.reviewCard?.answers[0]?.answer).toBe(
    "Distributed systems work",
  );
  expect(workAfterCrash?.reviewCard?.letter?.text).toBe("Cover letter body");
  expect(
    restarted.applications.holdsFormAt("https://ats.acme.test/jobs/1/apply"),
  ).toBe(true);
  expect(restarted.applications.getResumeArtifact(app1.id, 1)?.sha256).toBe(
    sha1,
  );
  expect(restarted.applications.getResumeArtifact(app1.id, 2)?.sha256).toBe(
    sha2,
  );
  expect(restarted.applications.getResumeArtifact(app1.id)?.sha256).toBe(sha2);
  expect(restarted.applications.resumePathsByHash(jobDelayed1, sha1)).toEqual([
    resume1.filePath,
  ]);
  expect(restarted.applications.resumePathsByHash(jobDelayed1, sha2)).toEqual([
    resume2.filePath,
  ]);

  // Delayed receipt confirms Attempt 1: upgrades Attempt 1's preserved details
  // to submitted while keeping Attempt 2's staged draft archived separately.
  const delayedAttempt1Receipt = SubmissionOutcomeRecordSchema.parse({
    id: "out_delayed_1",
    preflightId: "pre_delayed_1",
    idempotencyKey: "key_delayed_1",
    authorityEnvelopeId: "env_attempt_1",
    authorityRevision: 1,
    jobId: String(jobDelayed1),
    applicationRecordId: `application_${app1.id}`,
    runId: `application_run_${app1.id}`,
    resultId: `application_${app1.id}_attempt_1`,
    outcome: "submitted",
    attemptedAt: at,
    verifiedAt: at,
    evidence: [
      {
        id: "ev_delayed_1",
        kind: "employer_site_state",
        observedAt: at,
        destination: {
          origin: "https://ats.acme.test",
          safePath: "/jobs/1/thanks",
        },
        artifactRefId: null,
        summary: "Delayed confirmation for Attempt 1.",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
  expect(
    restarted.applications.followSendLedger(
      app2.id,
      app2.attempt,
      delayedAttempt1Receipt,
    ),
  ).toBe(true);
  const submittedWork1 = restarted.applications.getWork(app1.id);
  expect(submittedWork1?.attempt).toBe(1);
  expect(submittedWork1?.execution.state).toBe("submitted");
  expect(submittedWork1?.execution.checkpoints[0]?.id).toBe("cp_action_1");
  expect(submittedWork1?.reviewCard?.answers[0]?.answer).toBe(
    "Distributed systems work",
  );
  expect(submittedWork1?.reviewCard?.letter?.text).toBe("Cover letter body");
  expect(restarted.applications.getResumeArtifact(app1.id)?.sha256).toBe(sha1);
  expect(restarted.applications.getResumeArtifact(app1.id, 2)?.sha256).toBe(
    sha2,
  );

  // Case 2: Attempt 1 saved non-submitted ready work; Attempt 2 staged resume
  // via setResumeArtifact, captured a pre-press sendSnapshot in attempt progress,
  // and crashed after Attempt 2 confirmed in the send ledger (before saveWork).
  restarted.applications.applyJobs({ selection: { ids: [jobConfirm2] } });
  const c1 = restarted.applications.claimNext()!;
  const cRes1 = makeResume(jobConfirm2, "c1", "3".repeat(64), "c1.pdf");
  const cRes2 = makeResume(jobConfirm2, "c2", "4".repeat(64), "c2.pdf");
  expect(
    restarted.applications.saveWork(c1.id, {
      attempt: 1,
      resumeArtifact: cRes1,
      execution: ApplyExecutionResultSchema.parse({
        state: "ready",
        summary: "Ready",
        detail: "Ready",
        submittedAt: null,
        outcome: null,
        nextActionLabel: "Send",
      }),
      reviewCard: {
        siteLabel: "Beta",
        pageUrl: "https://ats.beta.test/jobs/2/apply",
        answers: [
          {
            question: "Note",
            answer: "Attempt 1 draft",
            source: "your profile",
            written: false,
            groundedIn: [],
          },
        ],
        attachments: [],
        letter: null,
        waitingOnYou: [],
        preparedAt: at,
      },
      authorityEnvelopeId: "env_c1",
      profileDigest: "digest-c1",
    }),
  ).toBe(true);
  restarted.applications.finishPreparation({
    id: c1.id,
    attempt: 1,
    state: "ready",
  });
  restarted.applications.retryPreparation(c1.id, 1);
  const c2 = restarted.applications.claimNext()!;
  expect(c2.attempt).toBe(2);
  expect(
    restarted.applications.setResumeArtifact(c2.id, 2, cRes2, "digest-c2"),
  ).toBe(true);
  expect(
    restarted.applications.saveAttemptProgress(c2.id, 2, {
      pageUrl: "https://ats.beta.test/jobs/2/apply",
      step: { label: "Review", index: 1, total: 1 },
      filledFields: ["Note"],
      uploadedFiles: [{ field: "Resume", fileName: "c2.pdf" }],
      sends: [
        {
          sendCallId: "key_confirm_2",
          observation: {
            pageUrl: "https://ats.beta.test/jobs/2/apply",
            step: { label: "Review", index: 1, total: 1 },
            headings: [],
            answeredFields: ["Note"],
            missingRequiredFields: [],
            invalidFields: [],
          },
          review: {
            siteLabel: "Beta",
            pageUrl: "https://ats.beta.test/jobs/2/apply",
            answers: [
              {
                question: "Note",
                answer: "Attempt 2 sent answer",
                source: "your profile",
                written: false,
                groundedIn: [],
              },
            ],
            attachments: [
              {
                field: "Resume",
                label: "Your CV",
                fileName: "c2.pdf",
                savedSha256: cRes2.sha256!,
              },
            ],
            letter: null,
            waitingOnYou: [],
            preparedAt: at,
          },
        },
      ],
    }),
  ).toBe(true);
  const attempt2Receipt = SubmissionOutcomeRecordSchema.parse({
    id: "out_confirm_2",
    preflightId: "pre_confirm_2",
    idempotencyKey: "key_confirm_2",
    authorityEnvelopeId: "env_c2",
    authorityRevision: 1,
    jobId: String(jobConfirm2),
    applicationRecordId: `application_${c2.id}`,
    runId: `application_run_${c2.id}`,
    resultId: `application_${c2.id}_attempt_2`,
    outcome: "submitted",
    attemptedAt: at,
    verifiedAt: at,
    evidence: [
      {
        id: "ev_confirm_2",
        kind: "employer_site_state",
        observedAt: at,
        destination: {
          origin: "https://ats.beta.test",
          safePath: "/jobs/2/thanks",
        },
        artifactRefId: null,
        summary: "Confirmed Attempt 2.",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
  expect(
    restarted.applications.followSendLedger(c2.id, 2, attempt2Receipt),
  ).toBe(true);
  const promotedWork2 = restarted.applications.getWork(c2.id);
  expect(promotedWork2?.attempt).toBe(2);
  expect(promotedWork2?.execution.state).toBe("submitted");
  expect(promotedWork2?.resumeArtifact.sha256).toBe(cRes2.sha256);
  expect(promotedWork2?.reviewCard?.answers[0]?.answer).toBe(
    "Attempt 2 sent answer",
  );
  // Attempt 1's older resume was cleanly archived when Attempt 2 was promoted.
  expect(restarted.applications.getResumeArtifact(c2.id, 1)?.sha256).toBe(
    cRes1.sha256,
  );
});

it("cross-ATS exact-key remember preserves explicit employer/site/eligibility scopes, drafts, and confirmed facts", () => {
  const { jobs, applications } = open();
  const memory = applications.needsYou;
  const ids = add(jobs, 8);
  applications.applyJobs({ selection: { ids } });
  const [
    ghLead,
    ghLinked,
    leverLinkedDiffKey,
    leverEmployerScoped,
    leverDrafted,
    ghEligDe,
    leverEligDe,
    leverEligGb,
  ] = ids.map(() => applications.claimNext()!) as [
    ReturnType<typeof applications.claimNext> & object,
    ReturnType<typeof applications.claimNext> & object,
    ReturnType<typeof applications.claimNext> & object,
    ReturnType<typeof applications.claimNext> & object,
    ReturnType<typeof applications.claimNext> & object,
    ReturnType<typeof applications.claimNext> & object,
    ReturnType<typeof applications.claimNext> & object,
    ReturnType<typeof applications.claimNext> & object,
  ];

  const ghAsk = memory.request(
    question(ghLead.id, ghLead.attempt, {
      fieldKey: "spanish_gh",
      key: "spanish_proficiency",
      scope: { siteOrigin: "https://boards.greenhouse.io" },
      prompt: "Do you speak Spanish?",
      input: "boolean",
      reusePrompt: false,
      factKey: "spanish_fact",
    }),
    { reuseAnswers: false },
  );
  if (ghAsk.status !== "needs_you") throw new Error("Expected ghAsk");

  // Same-site different-key linked via factKey SHOULD recheck.
  memory.request(
    question(ghLinked.id, ghLinked.attempt, {
      fieldKey: "spanish_level_gh",
      key: "spanish_level_gh",
      scope: { siteOrigin: "https://boards.greenhouse.io" },
      prompt: "Spanish level?",
      input: "choice",
      options: ["Basic", "Fluent"],
      reusePrompt: false,
      factKey: "spanish_fact",
    }),
    { reuseAnswers: false },
  );

  // Cross-ATS different-key linked via factKey stays paused without answerScope:"global".
  memory.request(
    question(leverLinkedDiffKey.id, leverLinkedDiffKey.attempt, {
      fieldKey: "spanish_level_lever",
      key: "spanish_level_lever",
      scope: { siteOrigin: "https://jobs.lever.co" },
      prompt: "Spanish level?",
      input: "choice",
      options: ["Basic", "Fluent"],
      reusePrompt: false,
      factKey: "spanish_fact",
    }),
    { reuseAnswers: false },
  );

  // Cross-ATS exact-key marked employer-scoped stays paused.
  memory.request(
    question(leverEmployerScoped.id, leverEmployerScoped.attempt, {
      fieldKey: "spanish_emp",
      key: "spanish_proficiency",
      scope: { siteOrigin: "https://jobs.lever.co" },
      prompt: "Do you speak Spanish?",
      input: "boolean",
      reusePrompt: false,
      answerScope: "employer",
    }),
    { reuseAnswers: false },
  );

  // Cross-ATS exact-key with an unfinished draft stays paused.
  const draftedAsk = memory.request(
    question(leverDrafted.id, leverDrafted.attempt, {
      fieldKey: "spanish_draft",
      key: "spanish_proficiency",
      scope: { siteOrigin: "https://jobs.ashbyhq.com" },
      prompt: "Do you speak Spanish?",
      input: "boolean",
      reusePrompt: false,
    }),
    { reuseAnswers: false },
  );
  if (draftedAsk.status !== "needs_you") throw new Error("Expected draftedAsk");
  memory.saveDraft({
    id: draftedAsk.task.id,
    answer: "No",
    remember: false,
    revision: 0,
  });

  // Unconfirmed suggestion never wakes paused apps.
  memory.remember({
    key: "spanish_proficiency",
    prompt: "Do you speak Spanish?",
    scope: {},
    input: "boolean",
    options: [],
    answer: "Yes",
    needsConfirmation: true,
  });
  const eligible = {
    settledBy: Date.now() + 60_000,
    activeIds: [] as number[],
  };
  expect(applications.claimNext(new Set(), eligible)).toBeNull();

  // Answer GH lead with remember:true (no answerScope): wakes ghLead + same-site ghLinked,
  // leaves cross-ATS different-key, employer-scoped, and drafted tasks paused.
  memory.answer({ id: ghAsk.task.id, answer: "Yes", remember: true });
  const claimed1 = applications.claimNext(new Set(), eligible);
  const claimed2 = applications.claimNext(new Set(), eligible);
  expect([claimed1?.id, claimed2?.id].sort()).toEqual(
    [ghLead.id, ghLinked.id].sort(),
  );
  expect(applications.claimNext(new Set(), eligible)).toBeNull();
  expect(readSavedFitAnswers(jobs)).toEqual([]);

  // Country-scoped eligibility answered without answerScope:"global" stays site-only.
  const eligReason = (country: string, seed: string) => ({
    kind: "no_source" as const,
    detail: "Confirm permit.",
    eligibilityContext: {
      kind: "visa_sponsorship" as const,
      country,
      jobId: null,
      fingerprint: seed.repeat(64),
    },
  });
  const ghEligAsk = memory.request(
    question(ghEligDe.id, ghEligDe.attempt, {
      fieldKey: "sponsor_gh",
      key: "sponsor_key",
      scope: { siteOrigin: "https://boards.greenhouse.io", country: "DE" },
      prompt: "Need sponsorship in Germany?",
      input: "boolean",
      reusePrompt: false,
      askReason: eligReason("DE", "a"),
    }),
    { reuseAnswers: false },
  );
  if (ghEligAsk.status !== "needs_you") throw new Error("Expected ghEligAsk");
  memory.request(
    question(leverEligDe.id, leverEligDe.attempt, {
      fieldKey: "sponsor_lever_de",
      key: "sponsor_key",
      scope: { siteOrigin: "https://jobs.lever.co", country: "DE" },
      prompt: "Need sponsorship in Germany?",
      input: "boolean",
      reusePrompt: false,
      askReason: eligReason("DE", "b"),
    }),
    { reuseAnswers: false },
  );
  memory.request(
    question(leverEligGb.id, leverEligGb.attempt, {
      fieldKey: "sponsor_lever_gb",
      key: "sponsor_key",
      scope: { siteOrigin: "https://jobs.lever.co", country: "GB" },
      prompt: "Need sponsorship in UK?",
      input: "boolean",
      reusePrompt: false,
      askReason: eligReason("GB", "c"),
    }),
    { reuseAnswers: false },
  );

  memory.answer({ id: ghEligAsk.task.id, answer: "No", remember: true });
  expect(applications.claimNext(new Set(), eligible)?.id).toBe(ghEligDe.id);
  expect(applications.claimNext(new Set(), eligible)).toBeNull();
  expect(applications.getApplication(leverEligDe.id)?.state).toBe("needs_you");
  expect(applications.getApplication(leverEligGb.id)?.state).toBe("needs_you");

  // Promoting that site-scoped DE answer to global wakes Lever DE (with undo), never Lever GB.
  const siteSaved = memory.getAnswerByKey({
    key: "sponsor_key",
    scope: { country: "DE", siteOrigin: "https://boards.greenhouse.io" },
  })!;
  const promoted = memory.promoteAnswers({ ids: [siteSaved.id] });
  expect(promoted).toMatchObject({ promoted: 1, rechecking: 1 });
  expect(memory.undoBulk({ undoId: promoted.undoId! }).skipped).toBe(0);
  expect(applications.claimNext(new Set(), eligible)).toBeNull();
  memory.promoteAnswers({ ids: [siteSaved.id] });
  expect(applications.claimNext(new Set(), eligible)?.id).toBe(leverEligDe.id);
  expect(applications.claimNext(new Set(), eligible)).toBeNull();
  expect(applications.getApplication(leverEligGb.id)?.state).toBe("needs_you");
});

it("marks only untouched quota-paused rows recoverable for bulk re-queue after cooldown expiry without polluting prior_verdict_json", () => {
  const { jobs, applications } = open();
  const [untouchedRunning, attemptedRunning, untouchedQueued] = add(
    jobs,
    3,
  ) as [number, number, number];
  const origin = "https://quota-recover.example.test";
  for (const [idx, jobId] of [
    untouchedRunning,
    attemptedRunning,
    untouchedQueued,
  ].entries()) {
    jobs
      .sql("UPDATE jobs SET url = ?, apply_url = ? WHERE id = ?")
      .run(`${origin}/jobs/${idx + 1}`, `${origin}/apply/${idx + 1}`, jobId);
  }

  applications.applyJobs(
    {
      selection: { ids: [untouchedRunning, attemptedRunning, untouchedQueued] },
      bulk: true,
    },
    "autonomous_submit",
  );

  // Claim two rows: one has no prior attempt (untouchedRunning), one gets a recorded failure then retries (attemptedRunning).
  const runningUntouchedClaimed = applications.claimNext()!;
  const attemptedClaimed = applications.claimNext()!;
  expect(runningUntouchedClaimed.jobId).toBe(untouchedRunning);
  expect(attemptedClaimed.jobId).toBe(attemptedRunning);
  applications.finishPreparation({
    id: attemptedClaimed.id,
    attempt: attemptedClaimed.attempt,
    state: "failed",
    error: "Temporary page error.",
  });
  expect(
    applications.retryPreparation(
      attemptedClaimed.id,
      attemptedClaimed.attempt,
      {
        automatic: true,
      },
    ),
  ).toBe(true);
  // Queue order has untouchedQueued ahead of the retry; exclude it so we claim the retry cleanly.
  const untouchedQueuedId = applications.forJobs([untouchedQueued])[0]!.id;
  const thirdRetryClaimed = applications.claimNext(
    new Set(),
    undefined,
    new Set([untouchedQueuedId]),
  )!;
  expect(thirdRetryClaimed.jobId).toBe(attemptedRunning);
  expect(thirdRetryClaimed.attempt).toBe(2);

  // Active cooldown pauses queued untouched row and running untouched row (restoring attempt=0),
  // while leaving previously attempted row at attempt=2 and non-recoverable in bulk.
  const now = Date.now();
  applications.recordSiteQuotaCooldown({
    origin,
    quote: "Site quota reached.",
    scope: "site",
    cooldownHours: 24,
    now,
  });
  expect(
    applications.pauseQueuedForSiteQuota(origin, "Paused by site quota."),
  ).toBe(1);
  expect(
    applications.pauseRunningForSiteQuota(
      runningUntouchedClaimed.id,
      runningUntouchedClaimed.attempt,
      "Paused by site quota.",
    ),
  ).toBe(true);
  expect(
    applications.pauseRunningForSiteQuota(
      thirdRetryClaimed.id,
      thirdRetryClaimed.attempt,
      "Paused by site quota.",
    ),
  ).toBe(true);

  expect(applications.forJobs([untouchedQueued])[0]).toMatchObject({
    state: "stopped",
    attempt: 0,
  });
  expect(applications.forJobs([untouchedRunning])[0]).toMatchObject({
    state: "stopped",
    attempt: 0,
  });
  expect(applications.forJobs([attemptedRunning])[0]).toMatchObject({
    state: "stopped",
    attempt: 2,
  });

  // While cooldown is active, bulk apply skips both untouched rows with site_quota_cooldown.
  const whileActive = applications.applyJobs(
    {
      selection: { ids: [untouchedQueued, untouchedRunning, attemptedRunning] },
      bulk: true,
    },
    "autonomous_submit",
  );
  expect(whileActive.queued).toBe(0);
  expect(whileActive.skipped).toMatchObject([
    { jobId: untouchedRunning, reason: "site_quota_cooldown" },
    { jobId: untouchedQueued, reason: "site_quota_cooldown" },
  ]);

  // Once cooldown expires, bulk apply re-queues only the untouched quota-paused rows
  // and keeps prior_verdict_json null on them.
  jobs
    .sql("UPDATE site_quota_cooldowns SET expires_at = ? WHERE origin = ?")
    .run(now - 1000, origin);
  const afterExpiry = applications.applyJobs(
    {
      selection: { ids: [untouchedQueued, untouchedRunning, attemptedRunning] },
      bulk: true,
    },
    "autonomous_submit",
  );
  expect(afterExpiry.queuedJobIds).toEqual([untouchedRunning, untouchedQueued]);
  expect(
    jobs
      .sql(
        "SELECT prior_verdict_json, site_quota_paused FROM applications WHERE job_id IN (?, ?) ORDER BY job_id",
      )
      .all(untouchedQueued, untouchedRunning),
  ).toEqual([
    { prior_verdict_json: null, site_quota_paused: 0 },
    { prior_verdict_json: null, site_quota_paused: 0 },
  ]);
  expect(applications.forJobs([attemptedRunning])[0]).toMatchObject({
    state: "stopped",
    attempt: 2,
  });
});

it("persists companion docx artifacts across archive and restart, protects docx paths in pdfPathsInUse, and resolves child docx digests in findResumeArtifact and resumePathsByHash", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-docx-lookup-"));
  folders.push(folder);
  const dbPath = path.join(folder, "job-finder.sqlite");
  const { jobs, applications } = open(dbPath);
  applications.applyJobs({ selection: { ids: add(jobs, 1) } });
  const first = applications.claimNext()!;

  const v1PdfSha = "1".repeat(64);
  const v1DocxSha = "2".repeat(64);
  const v2PdfSha = "3".repeat(64);
  const v2DocxSha = "4".repeat(64);

  const v1Artifact: ApplicationResumeArtifact = {
    id: `resume_${first.jobId}_${v1PdfSha}`,
    jobId: String(first.jobId),
    source: "tailored_export",
    sourceDocumentId: null,
    exportArtifactId: `job_resume:${first.jobId}:2026-12-13T10:00:00.000Z:${v1PdfSha}`,
    fileName: "jamie-v1.pdf",
    filePath: path.join(folder, "v1", "jamie-v1.pdf"),
    sha256: v1PdfSha,
    docx: {
      fileName: "jamie-v1.docx",
      filePath: path.join(folder, "v1", "jamie-v1.docx"),
      sha256: v1DocxSha,
    },
    approvedAt: "2026-12-13T10:00:00.000Z",
    level: "aggressive",
    textContent: "V1 approved words",
  };

  expect(
    applications.setResumeArtifact(
      first.id,
      first.attempt,
      v1Artifact,
      "profile-v1",
    ),
  ).toBe(true);
  applications.recoverPreparation();
  const second = applications.claimNext()!;

  const v2Artifact: ApplicationResumeArtifact = {
    ...v1Artifact,
    id: `resume_${first.jobId}_${v2PdfSha}`,
    exportArtifactId: `job_resume:${first.jobId}:2026-12-13T11:00:00.000Z:${v2PdfSha}`,
    fileName: "jamie-v2.pdf",
    filePath: path.join(folder, "v2", "jamie-v2.pdf"),
    sha256: v2PdfSha,
    docx: {
      fileName: "jamie-v2.docx",
      filePath: path.join(folder, "v2", "jamie-v2.docx"),
      sha256: v2DocxSha,
    },
    approvedAt: "2026-12-13T11:00:00.000Z",
    textContent: "V2 approved words",
  };
  expect(
    applications.setResumeArtifact(
      second.id,
      second.attempt,
      v2Artifact,
      "profile-v2",
    ),
  ).toBe(true);

  jobs.close();
  stores.splice(stores.indexOf(jobs), 1);

  const { jobs: reopenedJobs, applications: reopenedApps } = open(dbPath);
  const reopenedResumes = createResumeStore(reopenedJobs);

  // Active and archived artifacts preserve their docx metadata across restart.
  expect(reopenedApps.getResumeArtifact(first.id, first.attempt)).toEqual(
    v1Artifact,
  );
  expect(reopenedApps.getResumeArtifact(first.id, second.attempt)).toEqual(
    v2Artifact,
  );

  // Cleanup protection includes both active and archived docx paths.
  const inUse = reopenedResumes.pdfPathsInUse();
  expect(inUse).toContain(v1Artifact.docx!.filePath);
  expect(inUse).toContain(v2Artifact.docx!.filePath);

  // resumePathsByHash resolves both PDF and child DOCX digests across active and archived rows.
  expect(reopenedApps.resumePathsByHash(first.jobId, v1DocxSha)).toEqual([
    v1Artifact.docx!.filePath,
  ]);
  expect(reopenedApps.resumePathsByHash(first.jobId, v2DocxSha)).toEqual([
    v2Artifact.docx!.filePath,
  ]);

  // findResumeArtifact supports parent ID + PDF digest, parent ID + child DOCX digest,
  // and `${parentId}_docx` + child DOCX digest, while rejecting mismatched digests.
  expect(
    reopenedApps.findResumeArtifact(
      first.id,
      v1Artifact.id,
      second.attempt,
      v1PdfSha,
    ),
  ).toEqual(v1Artifact);
  expect(
    reopenedApps.findResumeArtifact(
      first.id,
      v1Artifact.id,
      second.attempt,
      v1DocxSha,
    ),
  ).toEqual(v1Artifact);
  expect(
    reopenedApps.findResumeArtifact(
      first.id,
      `${v1Artifact.id}_docx`,
      second.attempt,
      v1DocxSha,
    ),
  ).toEqual(v1Artifact);
  expect(
    reopenedApps.findResumeArtifact(
      first.id,
      `${v1Artifact.id}_docx`,
      second.attempt,
    ),
  ).toEqual(v1Artifact);
  expect(
    reopenedApps.findResumeArtifact(
      first.id,
      `${v1Artifact.id}_docx`,
      second.attempt,
      v1PdfSha,
    ),
  ).toBeNull();
  expect(
    reopenedApps.findResumeArtifact(
      first.id,
      v1Artifact.id,
      second.attempt,
      v2DocxSha,
    ),
  ).toBeNull();
});

it("stores single-attempt submitted snapshots in application_details + resume_pdf_assets and archives displaced attempts in application_resume_archive", () => {
  const { jobs, applications } = open();
  const resumes = createResumeStore(jobs);
  const [jobId] = add(jobs, 1);
  const pdf1 = "/tmp/archive-contract-v1.pdf";
  const pdf2 = "/tmp/archive-contract-v2.pdf";
  const sha1 = "a1".repeat(32);
  const sha2 = "b2".repeat(32);

  // Attempt 1: single-attempt preparation/submission stays in application_details + resume_pdf_assets,
  // with 0 rows in application_resume_archive (which holds displaced prior attempts).
  applications.applyJobs({ selection: { ids: [jobId!] } });
  const a1 = applications.claimNext()!;
  const artifact1: ApplicationResumeArtifact = {
    id: `export_${jobId}_v1`,
    jobId: String(jobId),
    source: "tailored_export",
    sourceDocumentId: null,
    level: "tailored",
    fileName: "v1.pdf",
    filePath: pdf1,
    sha256: sha1,
    textContent: "Attempt 1 tailored resume",
    exportArtifactId: `exp_${jobId}_v1`,
    approvedAt: "2026-12-14T10:00:00.000Z",
  };
  expect(
    applications.setResumeArtifact(a1.id, a1.attempt, artifact1, "d1"),
  ).toBe(true);
  expect(
    jobs
      .sql(
        "SELECT COUNT(*) AS count FROM application_resume_archive WHERE application_id = ?",
      )
      .get(a1.id),
  ).toEqual({ count: 0 });
  expect(applications.getResumeArtifact(a1.id, 1)?.sha256).toBe(sha1);
  expect(applications.resumePathsByHash(jobId!, sha1)).toEqual([pdf1]);
  expect(resumes.applicationResumeFile(`exp_${jobId}_v1`)).toEqual({
    path: pdf1,
    sha256: sha1,
  });

  // Attempt 2 displaces Attempt 1 -> Attempt 1 moves into application_resume_archive,
  // while Attempt 2 occupies application_details and both remain resolvable.
  applications.recoverPreparation();
  const a2 = applications.claimNext()!;
  expect(a2.attempt).toBe(2);
  const artifact2: ApplicationResumeArtifact = {
    ...artifact1,
    id: `export_${jobId}_v2`,
    fileName: "v2.pdf",
    filePath: pdf2,
    sha256: sha2,
    textContent: "Attempt 2 tailored resume",
    exportArtifactId: `exp_${jobId}_v2`,
  };
  expect(
    applications.setResumeArtifact(a2.id, a2.attempt, artifact2, "d2"),
  ).toBe(true);
  const archivedRows = jobs
    .sql(
      "SELECT attempt FROM application_resume_archive WHERE application_id = ? ORDER BY attempt",
    )
    .all(a2.id);
  expect(archivedRows).toEqual([{ attempt: 1 }]);
  expect(applications.getResumeArtifact(a2.id, 1)?.sha256).toBe(sha1);
  expect(applications.getResumeArtifact(a2.id, 2)?.sha256).toBe(sha2);
  expect(resumes.applicationResumeFile(`exp_${jobId}_v1`)).toEqual({
    path: pdf1,
    sha256: sha1,
  });
  expect(resumes.applicationResumeFile(`exp_${jobId}_v2`)).toEqual({
    path: pdf2,
    sha256: sha2,
  });
});

it("keeps applyHistory cached across unrelated saveFoundJobs inserts while invalidating immediately when an applied job updates or merges", () => {
  const { jobs, applications } = open();
  const [appliedJobId] = add(jobs, 1);
  applications.applyJobs({ selection: { ids: [appliedJobId!] } });

  const first = applications.applyHistory();
  expect(applications.applyHistory()).toBe(first);

  // Saving unrelated discovery jobs must not bust applyHistory().
  jobs.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        title: "Unrelated Discovery Role",
        company: "UnrelatedCo",
        location: "Remote",
        url: "https://unrelated.example.test/jobs/9001",
        applyUrl: null,
        sourceId: "board",
        sourceLabel: "Board",
        sourceJobId: "9001",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        summary: null,
        description: "Unrelated posting",
        workModes: ["remote"],
        employmentType: "full_time",
      },
    ],
  });
  expect(applications.applyHistory()).toBe(first);

  // Adding a sighting or board key on the applied job invalidates immediately.
  jobs
    .sql(
      "INSERT INTO job_sightings (job_id, source_id, url, apply_url, seen_at) VALUES (?, 'mirror', 'https://mirror.example.test/jobs/1', NULL, 100)",
    )
    .run(appliedJobId!);
  const afterSighting = applications.applyHistory();
  expect(afterSighting).not.toBe(first);
  expect(afterSighting.history.applications[0]?.sightings).toEqual([
    { url: "https://mirror.example.test/jobs/1" },
  ]);

  // Updating the applied job's title invalidates immediately.
  jobs
    .sql("UPDATE jobs SET title = 'Principal Engineer' WHERE id = ?")
    .run(appliedJobId!);
  const afterTitle = applications.applyHistory();
  expect(afterTitle).not.toBe(afterSighting);
  expect(afterTitle.history.applications[0]?.title).toBe("Principal Engineer");
});

it("caches readFitCompanyApplicationHistory across batches and invalidates cleanly on application, tracker, and send_outcomes mutations", () => {
  const { jobs, applications } = open();
  const [jobId] = jobs.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        title: "Staff Platform Engineer",
        company: "CacheCheckCo",
        location: "Remote",
        url: "https://cachecheck.example.test/jobs/1",
        applyUrl: null,
        sourceId: "board",
        sourceLabel: "Board",
        sourceJobId: "1",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        summary: null,
        description: "Build systems",
        workModes: ["remote"],
        employmentType: "full_time",
      },
    ],
  }).added as [number];

  // Empty initially; mutating returned map never poisons the cache.
  const empty = readFitCompanyApplicationHistory(jobs, ["CacheCheckCo"]);
  expect(empty.size).toBe(0);
  empty.set("cachecheckco", { priorSends: [], priorStops: [] });
  expect(readFitCompanyApplicationHistory(jobs, ["CacheCheckCo"]).size).toBe(0);

  // Recording a stopped application invalidates the cache.
  approveOriginalResumesForTests(jobs, [jobId]);
  applications.applyJobs({ selection: { ids: [jobId] } });
  const app = applications.claimNext()!;
  jobs
    .sql(
      "UPDATE applications SET state = 'stopped', error = 'Role filled', updated_at = 500 WHERE id = ?",
    )
    .run(app.id);
  const afterStop = readFitCompanyApplicationHistory(jobs, ["CacheCheckCo"]);
  expect(afterStop.get("cachecheckco")?.priorStops).toHaveLength(1);
  // Mutating the returned array must not affect subsequent cached reads.
  (
    afterStop.get("cachecheckco")!.priorStops as Array<
      FitCompanyApplicationHistory["priorStops"][number]
    >
  ).push({
    company: "Mutated",
    title: "Mutated",
    applyUrl: null,
    updatedAt: "2026-12-18T00:00:00.000Z",
    reason: "Mutated",
  });
  expect(
    readFitCompanyApplicationHistory(jobs, ["CacheCheckCo"]).get("cachecheckco")
      ?.priorStops,
  ).toHaveLength(1);

  // Recording a tracker stage invalidates the cache.
  jobs
    .sql(
      "INSERT INTO tracker (job_id, status, status_at, applied_at) VALUES (?, 'rejected', 600, NULL)",
    )
    .run(jobId);
  const afterTracker = readFitCompanyApplicationHistory(jobs, ["CacheCheckCo"]);
  expect(
    afterTracker
      .get("cachecheckco")
      ?.recordedOutcomes?.some((o) => o.state === "tracker:rejected"),
  ).toBe(true);

  // Recording a confirmed send_outcomes row invalidates the cache.
  jobs
    .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
    .run(
      "out_cache_check_1",
      String(jobId),
      JSON.stringify({
        id: "out_cache_check_1",
        idempotencyKey: "idem_cache_check_1",
        preflightId: "pf_cache_check_1",
        outcome: "submitted",
        attemptedAt: "2026-12-18T10:00:00.000Z",
        verifiedAt: "2026-12-18T10:00:05.000Z",
        evidence: [],
      }),
    );
  const afterOutcome = readFitCompanyApplicationHistory(jobs, ["CacheCheckCo"]);
  expect(afterOutcome.get("cachecheckco")?.priorSends).toHaveLength(1);
});
