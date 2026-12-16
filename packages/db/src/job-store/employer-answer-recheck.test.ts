/**
 * An answer kept to one employer is a fact for that employer's other waiting
 * roles. The review of waiting forms after a change of facts must show it to
 * the model, as Apply already does; otherwise a sibling role that parked on
 * the same question keeps asking until some unrelated fact changes.
 * Synthetic employers only.
 */
import type { FoundJob } from "@nestor/contracts";
import { afterEach, expect, it } from "vitest";

import { createApplicationStore } from "./applications";
import { advanceApplicationFacts } from "./answer-recheck";
import {
  approveOriginalResumesForTests,
  openJobStore,
  type JobStore,
} from "./job-store";
import { createPreferencesStore } from "./preferences-store";
import { createProfileStore } from "./profile-store";

const stores: JobStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.db.isOpen) store.close();
});

const ORIGIN = "https://board.example.test";
const TRAVEL =
  "Can you commit to meeting in person 2-4 times a year at company events?";

function setup() {
  const jobs = openJobStore(":memory:");
  stores.push(jobs);
  const applications = createApplicationStore(jobs);
  const roles = [
    ["Orbit Systems", "Software Engineer"],
    ["Orbit Systems", "Frontend Engineer, Console"],
    ["Meadow Labs", "Backend Engineer"],
  ] as const;
  const { added } = jobs.saveFoundJobs({
    searchId: "search",
    jobs: roles.map(
      ([company, title], i): FoundJob => ({
        title,
        company,
        location: "Remote",
        workModes: ["remote"],
        url: `${ORIGIN}/jobs/${i}`,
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
    ),
  });
  approveOriginalResumesForTests(jobs, added);
  applications.applyJobs({ selection: { ids: added } });
  // Every role reads its facts now, before the person answers anything.
  const [orbitA, orbitB, meadow] = added.map(() => applications.claimNext()!);
  applications.factsRecheck.ensureSnapshot();
  const ask = (
    app: { id: number; attempt: number },
    key: string,
    prompt: string,
  ) => {
    const result = applications.needsYou.request({
      applicationId: app.id,
      attempt: app.attempt,
      fieldKey: key,
      kind: "question",
      key,
      scope: { siteOrigin: ORIGIN },
      prompt,
      input: "boolean",
      options: ["Yes", "No"],
      answerScope: "employer",
    });
    if (result.status !== "needs_you") throw new Error(result.status);
    return result.task;
  };
  return {
    jobs,
    applications,
    orbitA: orbitA!,
    orbitB: orbitB!,
    meadow: meadow!,
    ask,
  };
}

const revision = (jobs: JobStore) =>
  (
    jobs
      .sql("SELECT revision FROM application_facts_revision WHERE id=1")
      .get() as { revision: number }
  ).revision;

it("shows the model an answer kept to one employer when it reviews that employer's other waiting roles", () => {
  const { jobs, applications, orbitA, orbitB, meadow, ask } = setup();
  const memory = applications.needsYou;
  const task = ask(orbitA, "travel-a", TRAVEL);
  // Meadow waits on its own question, Orbit's second role on Orbit's
  // events in other words (its own card).
  ask(meadow, "meadow-office", "Can you work from our Porto office?");
  memory.answerGroup({
    taskIds: [task.id],
    applicationIds: [orbitA.id],
    answerScope: "employer",
    answer: "Yes",
  });
  // The second Orbit role was already filling its form; it parks after the
  // answer, on facts read before it.
  ask(
    orbitB,
    "travel-b",
    "Are you able to attend in-person company events a few times a year, with international travel?",
  );

  const review = applications.factsRecheck.review(Date.now() + 60_000);
  expect(review).not.toBeNull();
  expect(review!.considered).toEqual(
    expect.arrayContaining([orbitB.id, meadow.id]),
  );
  const forms = review!.applications.map((form) => form.applicationId);
  expect(forms).toEqual(expect.arrayContaining([orbitB.id, meadow.id]));
  const changes = Object.values(review!.changes).flat();
  expect(changes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        fact: "savedAnswers",
        added: [
          expect.objectContaining({
            question: TRAVEL,
            answer: "Yes",
            keptToEmployer: "Orbit Systems",
            askedBy: [{ employer: "Orbit Systems", role: "Software Engineer" }],
          }),
        ],
      }),
    ]),
  );
  expect(jobs).toBeDefined();
});

it("records each change to a kept answer as a change of facts, and its undo too", () => {
  const { jobs, applications, orbitA, orbitB, ask } = setup();
  const memory = applications.needsYou;
  const task = ask(orbitA, "travel-a", TRAVEL);
  memory.answerGroup({
    taskIds: [task.id],
    applicationIds: [orbitA.id],
    answerScope: "employer",
    answer: "Yes",
  });
  ask(orbitB, "travel-b", "Will you travel to company events?");
  const settled = () => Date.now() + 60_000;
  /** What the second role, which read its facts before the answer, is shown. */
  const reviewed = () => {
    const review = applications.factsRecheck.review(settled())!;
    expect(review.considered).toEqual([orbitB.id]);
    // The model judged that nothing here helps the second role.
    applications.factsRecheck.record(review.revision, review.considered, []);
    return review.applications.length
      ? Object.values(review.changes).flat()
      : [];
  };
  const kept = (answer: string): unknown[] => [
    expect.objectContaining({
      fact: "savedAnswers",
      added: [
        expect.objectContaining({ answer, keptToEmployer: "Orbit Systems" }),
      ],
    }),
  ];
  expect(reviewed()).toEqual(kept("Yes"));
  expect(applications.factsRecheck.review(settled())).toBeNull();

  // In Profile, the person corrects it for later Orbit forms.
  let before = revision(jobs);
  memory.changeEmployerAnswer({ taskId: task.id, answer: "No" });
  expect(revision(jobs)).toBeGreaterThan(before);
  expect(reviewed()).toEqual(kept("No"));

  // Kept to the role it was given for, the second role has nothing new.
  before = revision(jobs);
  const narrowed = memory.changeEmployerAnswer({
    taskId: task.id,
    use: "role",
  });
  expect(revision(jobs)).toBeGreaterThan(before);
  expect(reviewed()).toEqual([]);

  // Undo still works after the review moved the revision, and is a change.
  before = revision(jobs);
  expect(
    memory.undoEmployerAnswerChange(narrowed.undoId!).changed,
  ).toBeGreaterThan(0);
  expect(revision(jobs)).toBeGreaterThan(before);
  expect(reviewed()).toEqual(kept("No"));
});

it("leaves a stopped Orbit role and one the person set aside as they are", () => {
  const { jobs, applications, orbitA, orbitB, meadow, ask } = setup();
  const memory = applications.needsYou;
  const task = (id: number) =>
    jobs
      .sql("SELECT resolved_at, parked_at FROM needs_you WHERE id=?")
      .get(id) as { resolved_at: number | null; parked_at: number | null };
  const first = ask(orbitA, "travel-a", TRAVEL);
  const stopped = ask(orbitB, "travel-b", "Will you travel to company events?");
  const aside = ask(
    meadow,
    "meadow-office",
    "Can you work from our Porto office?",
  );
  // The person stops the second Orbit role and sets Meadow's question aside.
  expect(applications.stop(orbitB.id)).toBe(true);
  memory.park({ taskIds: [aside.id], parked: true });
  memory.answerGroup({
    taskIds: [first.id],
    applicationIds: [orbitA.id],
    answerScope: "employer",
    answer: "Yes",
  });
  // Nothing for the model to review: neither waits on a fact now.
  expect(applications.factsRecheck.review(Date.now() + 60_000)).toBeNull();
  expect(applications.getApplication(orbitB.id)?.state).toBe("stopped");
  // Stopping closed its question; the queue takes only the answered role.
  expect(task(stopped.id).resolved_at).toEqual(expect.any(Number));
  const settled = { settledBy: Date.now() + 60_000, activeIds: [] };
  expect(applications.claimNext(new Set(), settled)?.id).toBe(orbitA.id);
  expect(applications.claimNext(new Set(), settled)).toBeNull();
  expect(task(aside.id).parked_at).toEqual(expect.any(Number));
  // Bringing Meadow's question back reviews it against what changed then.
  memory.park({ taskIds: [aside.id], parked: false });
  const review = applications.factsRecheck.review(Date.now() + 60_000)!;
  expect(review.considered).toEqual([meadow.id]);
});

it("does not recheck older triaged applications after an unremembered role-only answer or identical-facts revision", () => {
  const { jobs, applications, orbitA, orbitB, meadow } = setup();
  const memory = applications.needsYou;
  const settled = () => Date.now() + 60_000;

  // Two older waiting apps park at rev 1, then a real shared fact changes at rev 2.
  const olderA = applications.needsYou.request({
    applicationId: orbitA.id,
    attempt: orbitA.attempt,
    fieldKey: "older-a",
    kind: "question",
    key: "older-a",
    scope: { siteOrigin: ORIGIN },
    prompt: "Describe a research project you led.",
    input: "text",
    options: [],
    answerScope: "employer",
  });
  const olderB = applications.needsYou.request({
    applicationId: orbitB.id,
    attempt: orbitB.attempt,
    fieldKey: "older-b",
    kind: "question",
    key: "older-b",
    scope: { siteOrigin: ORIGIN },
    prompt: "Share a link to published benchmarks.",
    input: "text",
    options: [],
    answerScope: "employer",
  });
  expect(olderA.status).toBe("needs_you");
  expect(olderB.status).toBe("needs_you");

  // Unrelated shared edit advances facts; the model reviews and declines both older apps.
  memory.remember({
    key: "notice-period",
    scope: { country: "PL", siteOrigin: "" },
    prompt: "What is your notice period?",
    input: "text",
    options: [],
    answer: "1 month",
  });
  const firstReview = applications.factsRecheck.review(settled())!;
  expect(firstReview.applications.map((form) => form.applicationId)).toEqual([
    orbitA.id,
    orbitB.id,
  ]);
  applications.factsRecheck.record(
    firstReview.revision,
    firstReview.considered,
    [],
  );
  expect(applications.factsRecheck.review(settled())).toBeNull();

  // Third company asks a labeled salary question; user answers with Remember unchecked.
  const salaryAsk = applications.needsYou.request({
    applicationId: meadow.id,
    attempt: meadow.attempt,
    fieldKey: "salary-pln",
    kind: "question",
    key: "salary-pln",
    scope: { country: "PL", siteOrigin: ORIGIN },
    prompt: "Expected monthly gross salary in PLN?",
    input: "number",
    options: [],
    answerScope: "global",
    factKey: "expected_monthly_gross_pln",
  });
  if (salaryAsk.status !== "needs_you") throw new Error(salaryAsk.status);
  const waitingRow = memory
    .waitingQuestions([salaryAsk.task.id])
    .find((q) => q.taskId === salaryAsk.task.id)!;
  const draft = memory.saveDraft({
    id: salaryAsk.task.id,
    answer: "25000",
    revision: 0,
    remember: false,
    workbench: {
      taskIds: [salaryAsk.task.id],
      applicationIds: [meadow.id],
      profileTarget: null,
    },
  });
  const revBeforePrivate = revision(jobs);
  const savedPrivate = memory.answerReviewedQuestions({
    answers: [
      {
        question: waitingRow,
        answer: "25000",
        draftRevision: draft.revision,
      },
    ],
  });
  expect(savedPrivate).toMatchObject({ queued: 1, changed: [] });
  expect(memory.fieldAnswer(meadow.id, "salary-pln")?.answer).toBe("25000");
  expect(
    jobs
      .sql(
        "SELECT answer_scope, question_employer_key FROM needs_you WHERE id=?",
      )
      .get(salaryAsk.task.id),
  ).toEqual({ answer_scope: "employer", question_employer_key: null });
  expect(revision(jobs)).toBe(revBeforePrivate);
  expect(applications.factsRecheck.review(settled())).toBeNull();

  // Even if a no-op revision advance occurs (identical profile, answers, permissions JSON),
  // older already-triaged apps are settled with zero AI review applications.
  advanceApplicationFacts(jobs);
  const noopReview = applications.factsRecheck.review(settled())!;
  expect(noopReview.considered).toEqual([orbitA.id, orbitB.id]);
  expect(noopReview.applications).toEqual([]);
  expect(noopReview.changes).toEqual({});
  applications.factsRecheck.record(
    noopReview.revision,
    noopReview.considered,
    [],
  );
  expect(applications.factsRecheck.review(settled())).toBeNull();

  // A legacy review that lacked a permissions snapshot cannot establish
  // that the reviewer saw the same permissions as we have now.
  advanceApplicationFacts(jobs);
  jobs
    .sql(
      "UPDATE application_facts_snapshot SET permissions_json=NULL WHERE revision=?",
    )
    .run(noopReview.revision);
  const legacyReview = applications.factsRecheck.review(settled())!;
  expect(legacyReview.applications.map((form) => form.applicationId)).toEqual([
    orbitA.id,
    orbitB.id,
  ]);
  applications.factsRecheck.record(
    legacyReview.revision,
    legacyReview.considered,
    [],
  );

  // A real shared fact edit afterward still reaches both older apps with full delta since rev 1.
  createProfileStore(jobs).patch({
    fields: { "applicationFacts.noticePeriod": "2 weeks" },
  });
  const realReview = applications.factsRecheck.review(settled())!;
  expect(realReview.applications.map((form) => form.applicationId)).toEqual([
    orbitA.id,
    orbitB.id,
  ]);
  expect(realReview.changes["since_1"]).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        fact: "profile.applicationFacts.noticePeriod",
        after: "2 weeks",
      }),
    ]),
  );
  applications.factsRecheck.record(
    realReview.revision,
    realReview.considered,
    [],
  );

  // Applying permissions change also still reaches both older apps.
  createPreferencesStore(jobs).settings.patch({
    fields: { "aiBehavior.applying.representMe": true },
  });
  const permReview = applications.factsRecheck.review(settled())!;
  expect(permReview.applications.map((form) => form.applicationId)).toEqual([
    orbitA.id,
    orbitB.id,
  ]);
  expect(permReview.changes["since_1"]).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        fact: "permissions.representMe",
        after: true,
      }),
    ]),
  );
});

it("keeps parked forms' triaged snapshots and skips AI review when a shared edit is undone before review", () => {
  const { jobs, applications, orbitA, orbitB, meadow } = setup();
  const memory = applications.needsYou;
  const settled = () => Date.now() + 60_000;

  const taskA = applications.needsYou.request({
    applicationId: orbitA.id,
    attempt: orbitA.attempt,
    fieldKey: "q-a",
    kind: "question",
    key: "q-a",
    scope: { siteOrigin: ORIGIN },
    prompt: "Describe your distributed systems work.",
    input: "text",
    options: [],
    answerScope: "employer",
  });
  const taskB = applications.needsYou.request({
    applicationId: orbitB.id,
    attempt: orbitB.attempt,
    fieldKey: "q-b",
    kind: "question",
    key: "q-b",
    scope: { siteOrigin: ORIGIN },
    prompt: "Describe your frontend architecture work.",
    input: "text",
    options: [],
    answerScope: "employer",
  });
  const taskM = applications.needsYou.request({
    applicationId: meadow.id,
    attempt: meadow.attempt,
    fieldKey: "q-m",
    kind: "question",
    key: "q-m",
    scope: { country: "DE", siteOrigin: ORIGIN },
    prompt: "Are you willing to relocate?",
    input: "boolean",
    options: ["Yes", "No"],
    answerScope: "global",
  });
  if (
    taskA.status !== "needs_you" ||
    taskB.status !== "needs_you" ||
    taskM.status !== "needs_you"
  )
    throw new Error("expected needs_you");

  // Shared edit -> triage orbitA and orbitB, leave meadow parked so meadow stays untriaged.
  memory.park({ taskIds: [taskM.task.id], parked: true });
  memory.remember({
    key: "languages",
    scope: { country: "DE", siteOrigin: "" },
    prompt: "Languages spoken?",
    input: "text",
    options: [],
    answer: "English",
  });
  const rev2Review = applications.factsRecheck.review(settled())!;
  expect(rev2Review.applications.map((f) => f.applicationId)).toEqual([
    orbitA.id,
    orbitB.id,
  ]);
  applications.factsRecheck.record(
    rev2Review.revision,
    rev2Review.considered,
    [],
  );

  // Park orbitB while orbitA settles a no-op revision; orbitB's triaged snapshot is retained.
  memory.park({ taskIds: [taskB.task.id], parked: true });
  advanceApplicationFacts(jobs);
  const rev3Review = applications.factsRecheck.review(settled())!;
  expect(rev3Review.considered).toEqual([orbitA.id]);
  expect(rev3Review.applications).toEqual([]);
  applications.factsRecheck.record(
    rev3Review.revision,
    rev3Review.considered,
    [],
  );
  memory.park({ taskIds: [taskB.task.id], parked: false });
  const unparkedNoop = applications.factsRecheck.review(settled())!;
  expect(unparkedNoop.considered).toEqual([orbitB.id]);
  expect(unparkedNoop.applications).toEqual([]);
  applications.factsRecheck.record(
    unparkedNoop.revision,
    unparkedNoop.considered,
    [],
  );

  // Unpark meadow, answer it globally, then immediately Undo before review settles:
  // orbitA and orbitB match their triaged snapshot (0 AI calls), while meadow (untriaged) still sees languages.
  memory.park({ taskIds: [taskM.task.id], parked: false });
  const answered = memory.answerGroup({
    taskIds: [taskM.task.id],
    answer: "Yes",
    answerScope: "global",
    profileTarget: null,
  });
  expect(memory.undoBulk({ undoId: answered.undoId! }).skipped).toBe(0);
  const afterUndo = applications.factsRecheck.review(settled())!;
  expect(afterUndo.considered).toEqual([orbitA.id, orbitB.id, meadow.id]);
  expect(afterUndo.applications.map((f) => f.applicationId)).toEqual([
    meadow.id,
  ]);
});

it("only advances facts revision in changeEmployerAnswer when employer-wide scope is affected and preserves send history", () => {
  const { jobs, applications, orbitA, orbitB, meadow } = setup();
  const memory = applications.needsYou;
  const settled = () => Date.now() + 60_000;

  // Older unrelated waiting app triaged on an earlier shared fact.
  const older = applications.needsYou.request({
    applicationId: meadow.id,
    attempt: meadow.attempt,
    fieldKey: "meadow-q",
    kind: "question",
    key: "meadow-q",
    scope: { siteOrigin: ORIGIN },
    prompt: "Describe a challenging migration.",
    input: "text",
    options: [],
    answerScope: "employer",
  });
  if (older.status !== "needs_you") throw new Error(older.status);
  memory.remember({
    key: "start-date",
    scope: { country: "PL", siteOrigin: "" },
    prompt: "Earliest start date?",
    input: "text",
    options: [],
    answer: "Immediate",
  });
  const initialReview = applications.factsRecheck.review(settled())!;
  applications.factsRecheck.record(
    initialReview.revision,
    initialReview.considered,
    [],
  );

  // Orbit A answers a labeled global question privately (role-only: question_employer_key IS NULL).
  const roleTask = applications.needsYou.request({
    applicationId: orbitA.id,
    attempt: orbitA.attempt,
    fieldKey: "pay-pln",
    kind: "question",
    key: "pay-pln",
    scope: { country: "PL", siteOrigin: ORIGIN },
    prompt: "Expected monthly gross salary in PLN?",
    input: "number",
    options: [],
    answerScope: "global",
    factKey: "expected_monthly_gross_pln",
  });
  if (roleTask.status !== "needs_you") throw new Error(roleTask.status);
  memory.answerGroup({
    taskIds: [roleTask.task.id],
    applicationIds: [orbitA.id],
    answerScope: "employer",
    answer: "20000",
  });
  // Record Orbit A as sent to verify send history stays untouched.
  const sentAt = Date.now();
  jobs
    .sql(
      "UPDATE applications SET state='submitted', submitted_at=?, submission_outcome_json=? WHERE id=?",
    )
    .run(sentAt, JSON.stringify({ receipt: "synthetic" }), orbitA.id);
  const sentBefore = jobs
    .sql("SELECT * FROM applications WHERE id=?")
    .get(orbitA.id);

  // Editing and withdrawing a role-only answer must NOT advance facts revision or recheck Meadow.
  const revBeforeRoleEdit = revision(jobs);
  const edited = memory.changeEmployerAnswer({
    taskId: roleTask.task.id,
    answer: "22000",
  });
  expect(edited.changed).toBe(true);
  expect(revision(jobs)).toBe(revBeforeRoleEdit);
  expect(applications.factsRecheck.review(settled())).toBeNull();

  const withdrawn = memory.changeEmployerAnswer({
    taskId: roleTask.task.id,
    use: "withdrawn",
  });
  expect(withdrawn.changed).toBe(true);
  expect(revision(jobs)).toBe(revBeforeRoleEdit);
  expect(applications.factsRecheck.review(settled())).toBeNull();

  expect(memory.undoEmployerAnswerChange(withdrawn.undoId!).changed).toBe(2);
  expect(revision(jobs)).toBe(revBeforeRoleEdit);
  expect(applications.factsRecheck.review(settled())).toBeNull();

  // Send history and original answered value stay intact.
  expect(
    jobs.sql("SELECT answer FROM needs_you WHERE id=?").get(roleTask.task.id),
  ).toEqual({ answer: "20000" });
  expect(
    jobs.sql("SELECT * FROM applications WHERE id=?").get(orbitA.id),
  ).toEqual(sentBefore);

  // Widening the role-only answer to employer-wide DOES advance facts revision and reach waiting forms.
  const orbitBTask = applications.needsYou.request({
    applicationId: orbitB.id,
    attempt: orbitB.attempt,
    fieldKey: "pay-pln-b",
    kind: "question",
    key: "pay-pln-b",
    scope: { country: "PL", siteOrigin: ORIGIN },
    prompt: "Salary expectation in PLN?",
    input: "number",
    options: [],
    answerScope: "employer",
  });
  if (orbitBTask.status !== "needs_you") throw new Error(orbitBTask.status);
  const widened = memory.changeEmployerAnswer({
    taskId: roleTask.task.id,
    use: "employer",
  });
  expect(widened.changed).toBe(true);
  expect(revision(jobs)).toBeGreaterThan(revBeforeRoleEdit);
  const reviewAfterWiden = applications.factsRecheck.review(settled())!;
  expect(
    reviewAfterWiden.applications.map((form) => form.applicationId),
  ).toEqual(expect.arrayContaining([orbitB.id, meadow.id]));
  const savedChange = Object.values(reviewAfterWiden.changes)
    .flat()
    .find((change) => change?.fact === "savedAnswers");
  expect(savedChange?.added).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        answer: "22000",
        keptToEmployer: "Orbit Systems",
      }),
    ]),
  );
  // Undo of widening also advances revision.
  const revBeforeUndoWiden = revision(jobs);
  expect(memory.undoEmployerAnswerChange(widened.undoId!).changed).toBe(2);
  expect(revision(jobs)).toBeGreaterThan(revBeforeUndoWiden);
});

it("does not advance facts revision for local-only conditional eligibility answers, while reusable country eligibility does", () => {
  const { jobs, applications, orbitA, orbitB, meadow } = setup();
  const memory = applications.needsYou;
  const settled = () => Date.now() + 60_000;

  // Older waiting app triaged at rev 2.
  const older = applications.needsYou.request({
    applicationId: meadow.id,
    attempt: meadow.attempt,
    fieldKey: "meadow-q",
    kind: "question",
    key: "meadow-q",
    scope: { siteOrigin: ORIGIN },
    prompt: "Share your portfolio.",
    input: "text",
    options: [],
    answerScope: "employer",
  });
  if (older.status !== "needs_you") throw new Error(older.status);
  memory.remember({
    key: "timezone",
    scope: { country: "DE", siteOrigin: "" },
    prompt: "Time zone?",
    input: "text",
    options: [],
    answer: "CET",
  });
  const firstReview = applications.factsRecheck.review(settled())!;
  applications.factsRecheck.record(
    firstReview.revision,
    firstReview.considered,
    [],
  );

  // Conditional job-specific eligibility question (cannot be saved to form_answers or standingFacts).
  const condAsk = applications.needsYou.request({
    applicationId: orbitA.id,
    attempt: orbitA.attempt,
    fieldKey: "cond-auth",
    kind: "question",
    key: "cond-auth",
    scope: { country: "DE", siteOrigin: ORIGIN },
    prompt: "Are you authorized to work 20h/week on-site for this contract?",
    input: "boolean",
    options: ["Yes", "No"],
    answerScope: "global",
    askReason: {
      kind: "no_source",
      detail: "Conditional work authorization.",
      eligibilityContext: {
        kind: "work_authorization",
        country: "DE",
        fingerprint: "a".repeat(64),
        jobId: orbitA.jobId,
      },
    },
  });
  if (condAsk.status !== "needs_you") throw new Error(condAsk.status);
  const revBeforeCond = revision(jobs);
  const condSaved = memory.answerGroup({
    taskIds: [condAsk.task.id],
    answer: "Yes",
    answerScope: "global",
  });
  expect(condSaved).toMatchObject({
    resolved: 1,
    queued: 1,
    savedToProfile: false,
  });
  expect(revision(jobs)).toBe(revBeforeCond);
  expect(applications.factsRecheck.review(settled())).toBeNull();
  expect(memory.answeredFields(orbitA.id)).toContainEqual(
    expect.objectContaining({
      fieldKey: "cond-auth",
      answer: "Yes",
      eligibilityKind: "work_authorization",
    }),
  );
  // Undo also leaves revision untouched and never rechecks Meadow.
  expect(memory.undoBulk({ undoId: condSaved.undoId! }).skipped).toBe(0);
  expect(revision(jobs)).toBe(revBeforeCond);
  const reviewAfterCondUndo = applications.factsRecheck.review(settled());
  expect(
    reviewAfterCondUndo?.applications.map((form) => form.applicationId) ?? [],
  ).not.toContain(meadow.id);

  // Reusable country-scoped eligibility question DOES save to form_answers, advance revision, and review waiting apps.
  const reusableElig = applications.needsYou.request({
    applicationId: orbitB.id,
    attempt: orbitB.attempt,
    fieldKey: "de-work-auth",
    kind: "question",
    key: "de-work-auth",
    scope: { country: "DE", siteOrigin: ORIGIN },
    prompt: "Are you legally authorized to work in Germany?",
    input: "boolean",
    options: ["Yes", "No"],
    answerScope: "global",
    askReason: {
      kind: "no_source",
      detail: "Germany work authorization.",
      eligibilityContext: {
        kind: "work_authorization",
        country: "DE",
        fingerprint: "b".repeat(64),
        jobId: null,
      },
    },
  });
  if (reusableElig.status !== "needs_you") throw new Error(reusableElig.status);
  const revBeforeReusable = revision(jobs);
  const reusableSaved = memory.answerGroup({
    taskIds: [reusableElig.task.id],
    answer: "Yes",
    answerScope: "global",
  });
  expect(reusableSaved).toMatchObject({
    resolved: 1,
    queued: 1,
    savedToProfile: false,
  });
  expect(revision(jobs)).toBeGreaterThan(revBeforeReusable);
  const reviewAfterElig = applications.factsRecheck.review(settled())!;
  expect(
    reviewAfterElig.applications.map((form) => form.applicationId),
  ).toContain(meadow.id);
  const eligChange = reviewAfterElig.changes["since_1"]?.find(
    (change) => change.fact === "savedAnswers",
  );
  expect(eligChange?.added).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        question: "Are you legally authorized to work in Germany?",
        answer: "Yes",
        country: "DE",
      }),
    ]),
  );
  // Undo withdraws reusable answer and advances revision.
  const revBeforeUndoElig = revision(jobs);
  expect(memory.undoBulk({ undoId: reusableSaved.undoId! }).skipped).toBe(0);
  expect(revision(jobs)).toBeGreaterThan(revBeforeUndoElig);
});
