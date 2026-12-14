/**
 * Answers the person keeps to one employer or role: what Apply reuses for
 * another role at that employer, and the person's view and correction of
 * it. Synthetic employers only.
 */
import {
  ELIGIBILITY_CONFLICT_APPLY_ONCE_ANSWER,
  ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS,
  eligibilityConflictConfirmKey,
  type FoundJob,
  type RequestNeedsYouInput,
} from "@nestor/contracts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

const anyNumber: unknown = expect.any(Number);
const anyString: unknown = expect.any(String);

import {
  createApplicationStore,
  readSavedApplicationAnswers,
} from "./applications";
import {
  approveOriginalResumesForTests,
  createProfileStore,
  openJobStore,
  type JobStore,
} from "./job-store";

const stores: JobStore[] = [];
const folders: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.db.isOpen) store.close();
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});

function open(file = ":memory:") {
  const jobs = openJobStore(file);
  stores.push(jobs);
  return { jobs, applications: createApplicationStore(jobs) };
}

function tempFile() {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-employer-answers-"));
  folders.push(folder);
  return path.join(folder, "jobs.sqlite");
}

const ORIGIN = "https://board.example.test";
const PRIOR = "Have you previously worked at this company?";

/** Running applications for synthetic roles, in order. */
function running(
  { jobs, applications }: ReturnType<typeof open>,
  roles: readonly (readonly [company: string, title: string])[],
) {
  const { added } = jobs.saveFoundJobs({
    searchId: "search",
    jobs: roles.map(
      ([company, title], i): FoundJob => ({
        title,
        company,
        location: "Remote",
        workModes: ["remote"],
        url: `${ORIGIN}/${company.toLowerCase().replace(/\W+/gu, "-")}/jobs/${i}`,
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
  return added.map(() => applications.claimNext()!);
}

function ask(
  applications: ReturnType<typeof open>["applications"],
  app: { id: number; attempt: number },
  overrides: Partial<RequestNeedsYouInput> = {},
) {
  const result = applications.needsYou.request({
    applicationId: app.id,
    attempt: app.attempt,
    fieldKey: "prior",
    kind: "question",
    key: "prior",
    scope: { siteOrigin: ORIGIN },
    prompt: PRIOR,
    input: "boolean",
    options: ["Yes", "No"],
    answerScope: "employer",
    ...overrides,
  });
  if (result.status !== "needs_you") throw new Error(result.status);
  return result.task;
}

/** Rosa answers Yes on one role; a second Rosa role, Meadow and Linden wait. */
function rosaAnswered(file?: string) {
  const store = open(file);
  const [rosaA, rosaB, meadow, linden] = running(store, [
    ["Rosa Software", "Backend Engineer"],
    ["Rosa Software", "Platform Engineer"],
    ["Meadow Labs", "Backend Engineer"],
    ["Linden Systems", "Backend Engineer"],
  ]);
  const memory = store.applications.needsYou;
  const task = ask(store.applications, rosaA!);
  const saved = memory.answerGroup({
    taskIds: [task.id],
    applicationIds: [rosaA!.id],
    answerScope: "employer",
    answer: "Yes",
  });
  return {
    store,
    memory,
    task,
    saved,
    rosaA: rosaA!,
    rosaB: rosaB!,
    meadow: meadow!,
    linden: linden!,
  };
}

it("shows a Rosa answer kept to the employer, which the Saved answers list alone never did", () => {
  const { store, memory, task, rosaA, rosaB, meadow, linden } = rosaAnswered();
  // The gap: neither saved-answer list, the Profile nor its counts held it.
  expect(memory.listAnswers({}).total).toBe(0);
  expect(memory.counts().saved).toBe(0);
  expect(readSavedApplicationAnswers(store.jobs)).toEqual([]);
  expect(
    createProfileStore(store.jobs).read().applicationFacts?.standingFacts,
  ).toEqual([]);
  // Apply already reused it for the other Rosa role, and only there.
  expect(memory.earlierEmployerAnswers(rosaB.id, ORIGIN)).toMatchObject([
    {
      priorRole: { company: "Rosa Software", title: "Backend Engineer" },
      answer: "Yes",
    },
  ]);
  for (const other of [meadow, linden])
    expect(memory.earlierEmployerAnswers(other.id, ORIGIN)).toEqual([]);

  expect(memory.counts().employerAnswers).toBe(1);
  const [row, ...rest] = memory.employerAnswers({}).rows;
  expect(rest).toEqual([]);
  expect(row).toEqual({
    taskId: task.id,
    employer: "Rosa Software",
    roles: [
      {
        applicationId: rosaA.id,
        jobId: rosaA.jobId,
        title: "Backend Engineer",
        sentAt: null,
      },
    ],
    prompt: PRIOR,
    input: "boolean",
    options: ["Yes", "No"],
    siteOrigin: ORIGIN,
    country: "",
    answer: "Yes",
    originalAnswer: "Yes",
    answeredAt: anyString,
    use: "employer",
    originalUse: "employer",
    editedAt: null,
  });
  // Search finds it by employer, role, question or answer.
  for (const text of ["rosa", "backend", "previously", "yes"])
    expect(memory.employerAnswers({ text }).rows).toHaveLength(1);
  expect(memory.employerAnswers({ text: "meadow" }).rows).toEqual([]);
});

it("corrects an answer for later forms, keeps the given answer and the sent record, survives a restart and undoes", () => {
  const file = tempFile();
  const { store, memory, task, rosaA, rosaB, meadow } = rosaAnswered(file);
  // Rosa's first role was sent with Yes.
  const sentAt = Date.now() - 60_000;
  store.jobs
    .sql(
      "UPDATE applications SET state='submitted', submitted_at=?, submission_outcome_json=? WHERE id=?",
    )
    .run(sentAt, JSON.stringify({ receipt: "synthetic" }), rosaA.id);
  const sentBefore = store.jobs
    .sql("SELECT * FROM applications WHERE id=?")
    .get(rosaA.id);

  const corrected = memory.changeEmployerAnswer({
    taskId: task.id,
    answer: "No",
  });
  expect(corrected).toMatchObject({ changed: true, undoId: anyNumber });
  // Nothing else to change: no second journal entry.
  expect(
    memory.changeEmployerAnswer({ taskId: task.id, answer: "No" }),
  ).toEqual({
    changed: false,
    undoId: null,
  });
  store.jobs.close();

  const reopened = open(file);
  const after = reopened.applications.needsYou;
  expect(after.earlierEmployerAnswers(rosaB.id, ORIGIN)).toMatchObject([
    { answer: "No", correctedAt: anyNumber },
  ]);
  expect(after.earlierEmployerAnswers(meadow.id, ORIGIN)).toEqual([]);
  expect(after.employerAnswers({}).rows[0]).toMatchObject({
    answer: "No",
    originalAnswer: "Yes",
    use: "employer",
    editedAt: anyString,
    roles: [
      { applicationId: rosaA.id, sentAt: new Date(sentAt).toISOString() },
    ],
  });
  // The question, its link and the sent application keep what was used.
  expect(
    reopened.jobs.sql("SELECT answer FROM needs_you WHERE id=?").get(task.id),
  ).toEqual({ answer: "Yes" });
  expect(
    reopened.jobs.sql("SELECT * FROM applications WHERE id=?").get(rosaA.id),
  ).toEqual(sentBefore);
  expect(after.fieldAnswer(rosaA.id, "prior")?.answer).toBe("Yes");

  expect(after.undoBulk({ undoId: corrected.undoId! })).toEqual({
    changed: 1,
    skipped: 0,
  });
  expect(after.earlierEmployerAnswers(rosaB.id, ORIGIN)).toMatchObject([
    { answer: "Yes" },
  ]);
  expect(after.earlierEmployerAnswers(rosaB.id, ORIGIN)[0]).not.toHaveProperty(
    "correctedAt",
  );
  expect(
    reopened.jobs.sql("SELECT count(*) AS n FROM employer_answer_edits").get(),
  ).toEqual({ n: 0 });
});

it("narrows to the role, withdraws and restores, with the original role told it was withdrawn", () => {
  const { store, memory, task, rosaA, rosaB } = rosaAnswered();
  const narrowed = memory.changeEmployerAnswer({
    taskId: task.id,
    use: "role",
  });
  expect(memory.earlierEmployerAnswers(rosaB.id, ORIGIN)).toEqual([]);
  expect(memory.answeredFields(rosaA.id)).toMatchObject([
    { fieldKey: "prior", answer: "Yes", scoped: true },
  ]);
  expect(memory.employerAnswers({}).rows[0]).toMatchObject({
    use: "role",
    originalUse: "employer",
  });

  const withdrawn = memory.changeEmployerAnswer({
    taskId: task.id,
    use: "withdrawn",
  });
  expect(memory.earlierEmployerAnswers(rosaB.id, ORIGIN)).toEqual([]);
  expect(memory.answeredFields(rosaA.id)).toMatchObject([
    { fieldKey: "prior", answer: "Yes", withdrawnAt: anyNumber },
  ]);
  // A retry of the original role is asked again rather than reusing it.
  const retry = store.applications.claimNext()!;
  expect(retry.id).toBe(rosaA.id);
  const again = store.applications.needsYou.request({
    applicationId: rosaA.id,
    attempt: retry.attempt,
    fieldKey: "prior",
    kind: "question",
    key: "prior",
    scope: { siteOrigin: ORIGIN },
    prompt: PRIOR,
    input: "boolean",
    options: ["Yes", "No"],
    answerScope: "employer",
  });
  expect(again.status).toBe("needs_you");
  expect(
    memory.answersForQuestions(
      rosaA.id,
      [{ key: "prior", prompt: PRIOR, reusePrompt: false }],
      ORIGIN,
    ),
  ).toEqual([]);

  // Undo the withdrawal, then the narrowing: back to the employer.
  expect(memory.undoBulk({ undoId: withdrawn.undoId! }).skipped).toBe(0);
  expect(memory.employerAnswers({}).rows[0]).toMatchObject({ use: "role" });
  expect(memory.undoBulk({ undoId: narrowed.undoId! }).skipped).toBe(0);
  expect(memory.employerAnswers({}).rows[0]).toMatchObject({
    use: "employer",
    editedAt: null,
  });
  expect(memory.earlierEmployerAnswers(rosaB.id, ORIGIN)).toMatchObject([
    { answer: "Yes" },
  ]);
});

it("keeps a role-only decision with its role until the person widens it, and never to another employer", () => {
  const store = open();
  const [rosaA, rosaB, meadow] = running(store, [
    ["Rosa Software", "Backend Engineer"],
    ["Rosa Software", "Platform Engineer"],
    ["Meadow Labs", "Backend Engineer"],
  ]);
  const memory = store.applications.needsYou;
  // The model asked it as a general question; the person kept it to one role.
  const task = ask(store.applications, rosaA!, {
    answerScope: "global",
    key: "notice",
    fieldKey: "notice",
    prompt: "Notice period?",
    input: "text",
    options: [],
  });
  memory.answerGroup({
    taskIds: [task.id],
    applicationIds: [rosaA!.id],
    answerScope: "employer",
    answer: "Three weeks",
  });
  expect(memory.earlierEmployerAnswers(rosaB!.id, ORIGIN)).toEqual([]);
  expect(memory.employerAnswers({}).rows).toMatchObject([
    {
      employer: "Rosa Software",
      use: "role",
      originalUse: "role",
      answer: "Three weeks",
    },
  ]);
  const widened = memory.changeEmployerAnswer({
    taskId: task.id,
    use: "employer",
  });
  expect(memory.earlierEmployerAnswers(rosaB!.id, ORIGIN)).toMatchObject([
    { priorRole: { company: "Rosa Software" }, answer: "Three weeks" },
  ]);
  expect(memory.earlierEmployerAnswers(meadow!.id, ORIGIN)).toEqual([]);
  expect(memory.undoBulk({ undoId: widened.undoId! }).skipped).toBe(0);
  expect(memory.earlierEmployerAnswers(rosaB!.id, ORIGIN)).toEqual([]);
});

it("lists a legacy employer answer without an employer key as kept to its role", () => {
  const { store, memory, task, rosaB } = rosaAnswered();
  store.jobs
    .sql("UPDATE needs_you SET question_employer_key=NULL WHERE id=?")
    .run(task.id);
  expect(memory.employerAnswers({}).rows).toMatchObject([
    { taskId: task.id, use: "role", originalUse: "role" },
  ]);
  expect(memory.earlierEmployerAnswers(rosaB.id, ORIGIN)).toEqual([]);
});

it("never lists or reuses an Apply anyway decision for one job", () => {
  const store = open();
  const [rosaA, rosaB] = running(store, [
    ["Rosa Software", "Backend Engineer"],
    ["Rosa Software", "Platform Engineer"],
  ]);
  const memory = store.applications.needsYou;
  const key = eligibilityConflictConfirmKey(rosaA!.id);
  const confirm = ask(store.applications, rosaA!, {
    key,
    fieldKey: key,
    prompt: "This job requires EU work authorization. Apply anyway?",
    input: "choice",
    options: [...ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS],
    reusePrompt: false,
  });
  memory.answer({
    id: confirm.id,
    answer: ELIGIBILITY_CONFLICT_APPLY_ONCE_ANSWER,
    remember: false,
  });
  expect(memory.fieldAnswer(rosaA!.id, key)?.answer).toBe(
    ELIGIBILITY_CONFLICT_APPLY_ONCE_ANSWER,
  );
  expect(memory.employerAnswers({}).rows).toEqual([]);
  expect(memory.counts().employerAnswers).toBeUndefined();
  expect(memory.earlierEmployerAnswers(rosaB!.id, ORIGIN)).toEqual([]);
  expect(() =>
    memory.changeEmployerAnswer({ taskId: confirm.id, use: "employer" }),
  ).toThrow("no longer kept for an employer");
});

it("drops a correction when its answer is undone, so a new answer never inherits it", () => {
  const { memory, task, saved, rosaB } = rosaAnswered();
  const corrected = memory.changeEmployerAnswer({
    taskId: task.id,
    answer: "No",
  });
  expect(memory.undoBulk({ undoId: saved.undoId! }).skipped).toBe(0);
  expect(memory.employerAnswers({}).rows).toEqual([]);
  expect(memory.earlierEmployerAnswers(rosaB.id, ORIGIN)).toEqual([]);
  // The correction's own Undo finds nothing left to restore.
  expect(memory.undoBulk({ undoId: corrected.undoId! })).toEqual({
    changed: 0,
    skipped: 1,
  });
});

it("refuses a correction that does not fit the question's choices", () => {
  const { memory, task } = rosaAnswered();
  expect(() =>
    memory.changeEmployerAnswer({ taskId: task.id, answer: "Maybe" }),
  ).toThrow();
  expect(memory.employerAnswers({}).rows[0]).toMatchObject({
    answer: "Yes",
    editedAt: null,
  });
});
