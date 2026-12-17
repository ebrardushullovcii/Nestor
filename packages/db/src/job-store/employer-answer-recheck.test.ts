/**
 * An answer kept to one employer is a fact for that employer's other waiting
 * roles. The review of waiting forms after a change of facts must show it to
 * the model, as Apply already does; otherwise a sibling role that parked on
 * the same question keeps asking until some unrelated fact changes.
 * Synthetic employers only.
 */
import {
  AiBehaviorPreferenceSchema,
  defaultPreApprovedDeclarations,
  ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER,
  ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS,
  eligibilityConflictConfirmKey,
  NEW_PROFILE_BROWSER_PERMISSIONS,
  type FoundJob,
} from "@nestor/contracts";
import { afterEach, expect, it } from "vitest";

import { createApplicationStore } from "./applications";
import { advanceApplicationFacts } from "./answer-recheck";
import {
  approveOriginalResumesForTests,
  openJobStore,
  type JobStore,
} from "./job-store";
import {
  createPreferencesStore,
  readApplyingPermissions,
} from "./preferences-store";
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

it("shows why Apply stopped at a required declaration before reconsidering representation", () => {
  const { jobs, applications, orbitA } = setup();
  const detail = "The person must certify that no AI was used. Drafting permission cannot make that true.";
  applications.needsYou.request({
    applicationId: orbitA.id,
    attempt: orbitA.attempt,
    fieldKey: "certification",
    kind: "question",
    key: "certification",
    prompt: "Confirm the declaration",
    scope: { siteOrigin: ORIGIN, country: "GB" },
    input: "choice",
    options: ["I certify"],
    askReason: { kind: "no_source", detail },
  });
  createPreferencesStore(jobs).settings.patch({
    fields: { "aiBehavior.applying.representMe": true },
  });
  const review = applications.factsRecheck.review(Date.now() + 60_000)!;
  expect(review.applications[0]?.openQuestions[0]).toMatchObject({
    question: "Confirm the declaration",
    previousReason: detail,
    choices: ["I certify"],
    country: "GB",
  });
});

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

it("passes structured ask metadata even through null question_context askReasonJson, reviews a form that also waits on a file, settles an undone permission with zero review apps, and withdraws unstarted permission reopenings", () => {
  const { jobs, applications, orbitA, orbitB, meadow } = setup();
  const settled = () => Date.now() + 60_000;
  const prefs = createPreferencesStore(jobs);

  // Orbit A: personal declaration whose question_context_json has askReasonJson: null (as after card consolidation).
  const certReq = applications.needsYou.request({
    applicationId: orbitA.id,
    attempt: orbitA.attempt,
    fieldKey: "no-ai-cert",
    kind: "question",
    key: "no-ai-cert",
    scope: { siteOrigin: ORIGIN, country: "GB" },
    prompt: "I certify I did not use AI to complete this application.",
    input: "choice",
    options: ["I certify"],
    askReason: {
      kind: "no_source",
      check: "personal_declaration",
      roleSpecific: true,
      detail: "Mandatory certification of unaided human authorship.",
    },
  });
  if (certReq.status !== "needs_you") throw new Error(certReq.status);
  jobs
    .sql(
      "UPDATE application_needs_you SET question_context_json=? WHERE application_id=? AND task_id=?",
    )
    .run(
      JSON.stringify({ prompt: certReq.task.prompt, askReasonJson: null }),
      orbitA.id,
      certReq.task.id,
    );

  // Orbit B: waiting on BOTH a text question AND an open file upload. The
  // upload stays with the person; the text question can still be answered.
  const orbitBMotiv = applications.needsYou.request({
    applicationId: orbitB.id,
    attempt: orbitB.attempt,
    fieldKey: "motiv-b",
    kind: "question",
    key: "motiv-b",
    scope: { siteOrigin: ORIGIN },
    prompt: "In your own words, why Orbit?",
    input: "text",
    options: [],
  });
  const orbitBPortfolio = applications.needsYou.request({
    applicationId: orbitB.id,
    attempt: orbitB.attempt,
    fieldKey: "portfolio-b",
    kind: "question",
    key: "portfolio-b",
    scope: { siteOrigin: ORIGIN },
    prompt: "Upload portfolio PDF",
    input: "file",
    options: [],
  });
  if (
    orbitBMotiv.status !== "needs_you" ||
    orbitBPortfolio.status !== "needs_you"
  )
    throw new Error("expected needs_you");

  // Meadow: ordinary own-words motivation question that representMe=true helps.
  const meadowReq = applications.needsYou.request({
    applicationId: meadow.id,
    attempt: meadow.attempt,
    fieldKey: "motiv-m",
    kind: "question",
    key: "motiv-m",
    scope: { siteOrigin: ORIGIN },
    prompt: "In your own words, why Meadow?",
    input: "text",
    options: [],
  });
  if (meadowReq.status !== "needs_you") throw new Error(meadowReq.status);

  // Turning representMe ON: Orbit B is reviewed with its upload shown beside
  // its text question; Orbit A preserves previousReason/askCheck/roleSpecific
  // despite null askReasonJson in link context.
  prefs.settings.patch({ fields: { "aiBehavior.applying.representMe": true } });
  const reviewOn = applications.factsRecheck.review(settled())!;
  expect(reviewOn.considered).toEqual([orbitA.id, orbitB.id, meadow.id]);
  expect(reviewOn.applications.map((form) => form.applicationId)).toEqual([
    orbitA.id,
    orbitB.id,
    meadow.id,
  ]);
  expect(reviewOn.applications[0]?.openQuestions[0]).toMatchObject({
    question: "I certify I did not use AI to complete this application.",
    previousReason: "Mandatory certification of unaided human authorship.",
    askCheck: "personal_declaration",
    roleSpecific: true,
  });
  expect(
    reviewOn.applications[1]?.openQuestions.map((question) => [
      question.questionId,
      question.input,
    ]),
  ).toEqual([
    [orbitBMotiv.task.id, "text"],
    [orbitBPortfolio.task.id, "file"],
  ]);

  // Model reopens ONLY Meadow; Orbit A and B stay parked at facts_triaged = reviewOn.revision.
  expect(
    applications.factsRecheck.record(reviewOn.revision, reviewOn.considered, [
      meadow.id,
    ]),
  ).toEqual([meadow.id]);

  // Turning representMe back OFF BEFORE Meadow is claimed withdraws Meadow's
  // unstarted permission reopening. Every form is back to the facts it last
  // read, so nothing is new and no application goes to the model.
  prefs.settings.patch({ fields: { "aiBehavior.applying.representMe": false } });
  const meadowRow = jobs
    .sql(
      "SELECT answer_recheck_at, answer_recheck_revision FROM applications WHERE id=?",
    )
    .get(meadow.id) as {
    answer_recheck_at: number | null;
    answer_recheck_revision: number | null;
  };
  expect(meadowRow).toEqual({
    answer_recheck_at: null,
    answer_recheck_revision: null,
  });

  const reviewOff = applications.factsRecheck.review(settled())!;
  expect(reviewOff.considered).toEqual([orbitA.id, orbitB.id, meadow.id]);
  expect(reviewOff.applications).toEqual([]);
  expect(reviewOff.changes).toEqual({});
  applications.factsRecheck.record(
    reviewOff.revision,
    reviewOff.considered,
    [],
  );
  expect(applications.factsRecheck.review(settled())).toBeNull();
});

it("reconsiders only the affected multi-question form once a person-only question is answered privately after an earlier permission change", () => {
  const { jobs, applications, orbitA, meadow } = setup();
  const settled = () => Date.now() + 60_000;
  const prefs = createPreferencesStore(jobs);

  // Orbit A waits on BOTH an own-words motivation question AND a personal no-AI certification.
  const motiv = applications.needsYou.request({
    applicationId: orbitA.id,
    attempt: orbitA.attempt,
    fieldKey: "motiv-a",
    kind: "question",
    key: "motiv-a",
    scope: { siteOrigin: ORIGIN },
    prompt: "In your own words, why Orbit?",
    input: "text",
    options: [],
  });
  const cert = applications.needsYou.request({
    applicationId: orbitA.id,
    attempt: orbitA.attempt,
    fieldKey: "cert-a",
    kind: "question",
    key: "cert-a",
    scope: { siteOrigin: ORIGIN },
    prompt: "Confirm you wrote this application without AI.",
    input: "choice",
    options: ["I confirm"],
  });
  // Meadow waits only on an unrelated personal fact.
  const meadowQ = applications.needsYou.request({
    applicationId: meadow.id,
    attempt: meadow.attempt,
    fieldKey: "call-m",
    kind: "question",
    key: "call-m",
    scope: { siteOrigin: ORIGIN },
    prompt: "When can we schedule an intro call?",
    input: "text",
    options: [],
  });
  if (
    motiv.status !== "needs_you" ||
    cert.status !== "needs_you" ||
    meadowQ.status !== "needs_you"
  ) {
    throw new Error("expected needs_you");
  }

  // Turning representMe ON: model defers Orbit A while cert is still unresolved, and declines Meadow.
  prefs.settings.patch({ fields: { "aiBehavior.applying.representMe": true } });
  const firstReview = applications.factsRecheck.review(settled())!;
  expect(firstReview.applications.map((form) => form.applicationId)).toEqual([
    orbitA.id,
    meadow.id,
  ]);
  applications.factsRecheck.record(
    firstReview.revision,
    firstReview.considered,
    [],
  );
  expect(applications.factsRecheck.review(settled())).toBeNull();

  // Person answers Orbit A's personal certification privately (remember: false -> revision does NOT advance).
  const revBefore = revision(jobs);
  expect(
    applications.needsYou.answer({
      id: cert.task.id,
      answer: "I confirm",
      remember: false,
    }),
  ).toEqual({ resolved: true, queued: 0 });
  expect(revision(jobs)).toBe(revBefore);

  // ONLY Orbit A re-enters factsRecheck with just its remaining motivation question and the unseen representMe=true diff; Meadow stays untouched.
  const followUp = applications.factsRecheck.review(settled())!;
  expect(followUp.considered).toEqual([orbitA.id]);
  expect(followUp.applications).toHaveLength(1);
  expect(followUp.applications[0]).toMatchObject({
    applicationId: orbitA.id,
    openQuestions: [
      expect.objectContaining({
        questionId: motiv.task.id,
        question: "In your own words, why Orbit?",
      }),
    ],
  });
  expect(followUp.changes[followUp.applications[0]!.changesSince]).toEqual(
    expect.arrayContaining([
      { fact: "permissions.representMe", before: false, after: true },
    ]),
  );
});

it("keeps initial, legacy and new profile defaults explicit and preserves new-profile defaults when Always apply is chosen before preferences initialization", () => {
  // 1) Initial DB (before createPreferencesStore has created profile_settings):
  const initialDb = openJobStore(":memory:");
  stores.push(initialDb);
  expect(readApplyingPermissions(initialDb)).toEqual({
    representMe: false,
    preApprovedDeclarations: [...defaultPreApprovedDeclarations].sort(),
    salaryDisclosure: "answer_from_profile",
    convertSalaryCurrency: true,
  });

  // Choosing "Always apply" on an eligibility conflict card on an initial DB must seed
  // full new-profile defaults (4 declarations, salaryDisclosure=answer_from_profile, all 4 browser permissions ON).
  const apps = createApplicationStore(initialDb);
  const { added } = initialDb.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        title: "Backend Engineer",
        company: "Initial Co",
        location: "London, United Kingdom",
        workModes: ["hybrid"],
        url: `${ORIGIN}/jobs/init-1`,
        applyUrl: null,
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: "init-1",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Synthetic listing",
      },
    ],
  });
  approveOriginalResumesForTests(initialDb, added);
  apps.applyJobs({ selection: { ids: added } });
  const claimed = apps.claimNext()!;
  const confirmKey = eligibilityConflictConfirmKey(claimed.id);
  const req = apps.needsYou.request(
    {
      applicationId: claimed.id,
      attempt: claimed.attempt,
      fieldKey: confirmKey,
      kind: "question",
      key: confirmKey,
      scope: { siteOrigin: ORIGIN },
      prompt: "Confirm applying despite UK right-to-work conflict?",
      input: "choice",
      options: [...ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS],
      reusePrompt: false,
      answerScope: "employer",
      askReason: {
        kind: "no_source",
        check: "eligibility_conflict_confirmation",
        detail: "UK right to work required.",
        eligibilityConflict: {
          kind: "work_authorization",
          requirement: "UK right to work required.",
          applicantFact: "No UK permit.",
        },
      },
    },
    { reuseAnswers: false, degradeOnConflict: true },
  );
  if (req.status !== "needs_you") throw new Error(req.status);

  // Eligibility confirmation cards must NEVER leak into openQuestions or openFactQuestions.
  expect(apps.needsYou.openQuestions()).toEqual([]);
  expect(apps.needsYou.openFactQuestions(claimed.id)).toEqual([]);

  const answered = apps.needsYou.answerGroup({
    taskIds: [req.task.id],
    applicationIds: [claimed.id],
    answerScope: "employer",
    answer: ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER,
  });
  expect(answered.resolved).toBe(1);
  expect(answered.undoId).not.toBeNull();

  const prefs = createPreferencesStore(initialDb);
  const afterAlways = prefs.settings.read();
  const afterApplying = AiBehaviorPreferenceSchema.parse(
    afterAlways.aiBehavior ?? {},
  );
  expect(afterAlways.salaryDisclosure).toBe("answer_from_profile");
  expect(afterApplying.browserPermissions).toEqual(
    NEW_PROFILE_BROWSER_PERMISSIONS,
  );
  expect(afterApplying.applying).toMatchObject({
    representMe: false,
    workHistoryComplete: false,
    eligibilityConflictBehavior: "always_apply",
    preApprovedDeclarations: [...defaultPreApprovedDeclarations],
  });

  // Undo restores ask_once while keeping all new-profile defaults intact.
  expect(apps.needsYou.undoBulk({ undoId: answered.undoId! }).skipped).toBe(0);
  const afterUndo = prefs.settings.read();
  expect(afterUndo.salaryDisclosure).toBe("answer_from_profile");
  expect(
    AiBehaviorPreferenceSchema.parse(afterUndo.aiBehavior ?? {}).applying,
  ).toMatchObject({
    representMe: false,
    workHistoryComplete: false,
    eligibilityConflictBehavior: "ask_once",
    preApprovedDeclarations: [...defaultPreApprovedDeclarations],
  });

  // 2) Legacy DB row with NULL optional columns reads explicit safe legacy defaults.
  const legacyDb = openJobStore(":memory:");
  stores.push(legacyDb);
  const legacyPrefs = createPreferencesStore(legacyDb);
  legacyDb
    .sql(
      `UPDATE profile_settings SET
         salary_disclosure = NULL,
         ai_behavior_applying_represent_me = NULL,
         ai_behavior_applying_work_history_complete = NULL,
         ai_behavior_applying_eligibility_conflict_behavior = NULL,
         ai_behavior_browser_permissions_solve_captchas = NULL,
         ai_behavior_browser_permissions_sign_in = NULL,
         ai_behavior_browser_permissions_google_sign_in = NULL,
         ai_behavior_browser_permissions_create_accounts = NULL
       WHERE id = 1`,
    )
    .run();
  const legacyRead = legacyPrefs.settings.read();
  expect(legacyRead.salaryDisclosure).toBe("pause_for_user");
  expect(
    AiBehaviorPreferenceSchema.parse(legacyRead.aiBehavior ?? {}),
  ).toMatchObject({
    applying: {
      representMe: false,
      workHistoryComplete: false,
      eligibilityConflictBehavior: "ask_once",
      preApprovedDeclarations: [...defaultPreApprovedDeclarations],
    },
    browserPermissions: {
      solveCaptchas: true,
      signIn: true,
      googleSignIn: true,
      createAccounts: true,
    },
  });
  expect(readApplyingPermissions(legacyDb)).toEqual({
    representMe: false,
    preApprovedDeclarations: [...defaultPreApprovedDeclarations].sort(),
    salaryDisclosure: "pause_for_user",
    convertSalaryCurrency: true,
  });
});
