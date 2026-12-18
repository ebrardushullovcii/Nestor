import type { FoundJob, RequestNeedsYouInput } from "@nestor/contracts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";

import {
  createApplicationStore,
  readSavedApplicationAnswers,
  readSavedFitAnswers,
} from "./applications";
import { readOpenEmployerNeedsYouRows } from "./employer-needs-you";
import { createHomeStore } from "./home";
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

/** One running application per company, in order. */
function running(
  { jobs, applications }: ReturnType<typeof open>,
  companies: readonly string[],
) {
  const { added } = jobs.saveFoundJobs({
    searchId: "search",
    jobs: companies.map(
      (company, i): FoundJob => ({
        title: `Engineer ${i}`,
        company,
        location: "Remote",
        workModes: ["remote"],
        url: `https://${company.toLowerCase().replace(/\W+/gu, "")}.example.test/jobs/${i}`,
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
    fieldKey: overrides.key ?? "notice",
    kind: "question",
    key: "notice",
    scope: {},
    prompt: "What is your notice period?",
    input: "text",
    options: [],
    ...overrides,
  });
  if (result.status !== "needs_you") throw new Error(result.status);
  return result.task;
}

it.each([1, 2])(
  "keeps the claimed role's answer on partial Undo across %i listed roles",
  (count) => {
    const folder = mkdtempSync(path.join(tmpdir(), "nestor-partial-undo-"));
    folders.push(folder);
    const file = path.join(folder, "jobs.sqlite");
    const store = open(file);
    const { applications } = store;
    const roles = running(store, ["Acme", "Globex"].slice(0, count));
    const memory = applications.needsYou;
    const [task] = roles.map((role) => ask(applications, role));
    const answer = "Four weeks";
    const draft = memory.saveDraft({
      id: task!.id,
      answer,
      remember: false,
      revision: 0,
    });
    const saved = memory.answerGroup({
      taskIds: [task!.id],
      answerScope: "listed",
      applicationIds: roles.map((role) => role.id),
      answer,
      draftRevision: draft.revision,
    });
    expect(saved.queued).toBe(count);
    const claimed = applications.claimNext()!;
    const undone = memory.undoBulk({ undoId: saved.undoId! });
    expect(undone.skipped).toBeGreaterThan(0);
    expect(undone.alreadyResumed).toBe(1);
    const remaining = roles.filter((role) => role.id !== claimed.id);
    expect(memory.counts().question).toBe(remaining.length);
    expect(memory.fieldAnswer(claimed.id, "notice")?.answer).toBe(answer);
    expect(applications.getApplication(claimed.id)?.state).toBe("running");
    store.jobs.close();

    const reopened = open(file);
    const after = reopened.applications.needsYou;
    expect(after.triage().total).toBe(remaining.length);
    expect(after.answerProgress().map((role) => role.id)).toEqual([claimed.id]);
    expect(after.answeredFields(claimed.id)).toMatchObject([{ answer }]);
    if (remaining.length) {
      const other = remaining[0]!;
      const details = after.details(task!.id);
      expect(details?.applications.map((role) => role.id)).toEqual([other.id]);
      expect(details?.draft?.answer).toBe(answer);
      expect(after.fieldAnswer(other.id, "notice")).toBeNull();
      expect(after.answerGroup({
        taskIds: [task!.id],
        applicationIds: [other.id],
        answerScope: "listed",
        answer: "Next week",
        draftRevision: draft.revision,
      }).queued).toBe(1);
      expect(after.fieldAnswer(claimed.id, "notice")?.answer).toBe(answer);
      expect(after.fieldAnswer(other.id, "notice")?.answer).toBe("Next week");
    } else {
      expect(reopened.jobs.sql("SELECT * FROM needs_you_drafts").all()).toEqual([]);
    }
    expect(reopened.jobs.sql("PRAGMA foreign_key_check").all()).toEqual([]);
  },
);

it("remembers one field from a private role draft with a single Undo across restarts", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-remember-"));
  folders.push(folder);
  const file = path.join(folder, "jobs.sqlite");
  const store = open(file);
  const [a, b] = running(store, ["Field", "Wood"]);
  const memory = store.applications.needsYou;
  const portable = {
    answerScope: "global" as const,
    scope: { country: "FR" },
    key: "notice",
    prompt: "When can you start?",
  };
  const task = ask(store.applications, a!, portable);
  expect(ask(store.applications, b!, portable).id).toBe(task.id);
  const question = memory.waitingQuestions().find(q => q.applicationId === a!.id)!;
  const edit = {question, answer: "Four weeks", saveForFuture: true as const};
  expect(memory.answerReviewedQuestions({answers: [edit]}).saved).toEqual([]);
  const draft = memory.saveDraft({
    id: task.id, revision: 0, answer: edit.answer, remember: false,
    workbench: {applicationIds: [a!.id], taskIds: [task.id], profileTarget: null},
  });
  expect(memory.answerReviewedQuestions({answers: [{...edit, draftRevision: draft.revision + 1}]}).saved).toEqual([]);
  expect(memory.counts().saved).toBe(0);
  const result = memory.answerReviewedQuestions({answers: [{...edit, draftRevision: draft.revision}]});
  expect(result).toMatchObject({queued: 1, changed: [], saved: [task.id + "/" + a!.id]});
  expect(store.applications.getApplication(b!.id)?.state).toBe("needs_you");
  store.jobs.close();
  const after = open(file);
  expect(after.jobs.sql("select answer_key, country, site_origin, prompt, answer from form_answers").all()).toEqual([
    {answer_key: "notice", country: "FR", site_origin: "", prompt: portable.prompt, answer: edit.answer}
  ]);
  expect(after.applications.needsYou.undoBulk({undoId: result.undoId!}).skipped).toBe(0);
  expect(after.applications.needsYou.counts().saved).toBe(0);
  expect(after.applications.needsYou.waitingQuestions()).toHaveLength(2);
  expect(after.applications.needsYou.details(task.id)?.draft?.remember).toBe(false);
});

it("saves only reviewed roles together, without remembering answers, and undoes the whole edit after restart", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-answer-review-"));
  folders.push(folder);
  const file = path.join(folder, "jobs.sqlite");
  const store = open(file);
  const rows = running(store, ["Acme", "Globex", "Port"]);
  const memory = store.applications.needsYou;
  for (const row of rows) ask(store.applications, row);
  const questions = memory.waitingQuestions();
  expect(questions).toHaveLength(3);
  expect(new Set(questions.map((q) => q.taskId)).size).toBe(1);
  expect(memory.waitingQuestions([])).toEqual([]);
  const result = memory.answerReviewedQuestions({
    answers: questions.slice(0, 2).map((question, i) => ({
      question,
      answer: i ? "After 1 July" : "Two weeks",
    })),
  });
  expect(result).toMatchObject({ queued: 2, changed: [] });
  expect(result.saved).toHaveLength(2);
  expect(memory.waitingQuestions()).toEqual([questions[2]]);
  expect(memory.counts().saved).toBe(0);
  expect(
    rows.map((row) => store.applications.getApplication(row.id)?.state),
  ).toEqual(["queued", "queued", "needs_you"]);
  expect(
    store.jobs
      .sql(
        "SELECT t.answer FROM application_needs_you n JOIN needs_you t ON t.id=n.task_id ORDER BY n.application_id",
      )
      .all()
      .map((row) => row.answer),
  ).toEqual(["Two weeks", "After 1 July", null]);
  store.jobs.close();
  const reopened = open(file).applications.needsYou;
  expect(
    reopened
      .answerProgress()
      .map((r) => r.id)
      .sort(),
  ).toEqual([1, 2]);
  expect(reopened.undoBulk({ undoId: result.undoId! }).skipped).toBe(0);
  expect(reopened.waitingQuestions()).toEqual(questions);
  expect(reopened.answerProgress()).toEqual([]);
});

it("distinguishes an automatic restart after an answer from a later manual retry", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-reply-"));
  folders.push(folder);
  const file = path.join(folder, "jobs.sqlite");
  const store = open(file);
  const [first, second, third] = running(store, ["One", "Two", "Three"]);
  const { applications } = store;
  for (const row of [first!, second!, third!]) ask(applications, row);
  const memory = applications.needsYou;
  ask(applications, third!, { key: "reason", prompt: "Why this team?" });
  expect(
    memory.answerReviewedQuestions({
      answers: memory
        .waitingQuestions()
        .filter((q) => q.prompt === "What is your notice period?")
        .map((question) => ({ question, answer: "Two weeks" })),
    }).queued,
  ).toBe(2);
  expect(
    memory
      .answerProgress()
      .map((r) => r.id)
      .sort(),
  ).toEqual([first!.id, second!.id]);
  expect(memory.answerProgress().every((r) => r.startedAttempt === null)).toBe(
    true,
  );
  store.jobs.close();
  const reopened = open(file);
  const queue = reopened.applications;
  const auto = queue.claimNext()!;
  expect(auto.id).toBe(first!.id);
  const after = queue.needsYou.answerProgress();
  const entry = after.find((row) => row.id === auto.id)!;
  expect(entry.startedAttempt).toBe(auto.attempt);
  expect(queue.stop(second!.id)).toBe(true);
  expect(queue.retryPreparation(second!.id, second!.attempt)).toBe(true);
  expect(queue.claimNext()?.id).toBe(second!.id);
  expect(
    queue.needsYou.answerProgress().find((r) => r.id === second!.id)
      ?.startedAttempt,
  ).toBeNull();
  const before = queue.getApplication(first!.id);
  queue.needsYou.dismissAnswerProgress([entry.progressId]);
  expect(queue.getApplication(first!.id)).toEqual(before);
  reopened.jobs.close();
  const again = open(file);
  expect(again.applications.needsYou.answerProgress().map((r) => r.id)).toEqual(
    [second!.id],
  );
  expect(
    again.jobs
      .sql(
        "SELECT COUNT(*) AS n FROM application_answer_runs WHERE started_at IS NOT NULL",
      )
      .get(),
  ).toMatchObject({ n: 1 });
});

it("identifies the rejected review row and rolls back earlier answers in that save", () => {
  const store = open();
  const { applications } = store;
  const rows = running(store, ["Alpha", "Beta"]);
  const memory = applications.needsYou;
  for (const row of rows)
    ask(applications, row, {
      prompt: "Country?",
      input: "choice",
      options: ["France", "Italy"],
    });
  const questions = memory.waitingQuestions();
  const [first, second] = questions;
  expect(questions).toHaveLength(2);
  expect(second!.taskId).toBe(first!.taskId);
  const save = (answer: string) =>
    memory.answerReviewedQuestions({
      answers: [
        { question: first!, answer: "France" },
        { question: second!, answer },
      ],
    });
  expect(() => save("Canada")).toThrow(
    `Choose a valid answer for reviewed question ${second!.taskId}/${second!.applicationId}.`,
  );
  expect(memory.waitingQuestions()).toEqual(questions);
  expect(rows.map((row) => applications.getApplication(row.id)?.state)).toEqual(
    ["needs_you", "needs_you"],
  );
  expect(save("Italy")).toMatchObject({ queued: 2, changed: [] });
});

it("reviews the actual question, site and reason for each role on a shared task", () => {
  const store = open();
  const { applications } = store;
  const [alpha, beta] = running(store, ["Alpha", "Beta"]);
  const memory = applications.needsYou;
  const first = {
    prompt: "How long is your notice at Alpha?",
    scope: { siteOrigin: "https://alpha.example.test" },
    askReason: { kind: "no_source" as const, detail: "Alpha asks for notice." },
  };
  const second = {
    prompt: "What notice does Beta need to allow?",
    scope: { siteOrigin: "https://beta.example.test" },
    askReason: { kind: "no_source" as const, detail: "Beta asks for notice." },
  };
  const shared = ask(applications, alpha!, first);
  expect(
    ask(applications, beta!, { ...second, existingQuestionId: shared.id }).id,
  ).toBe(shared.id);
  expect(memory.waitingQuestions()).toMatchObject([
    { ...first, applicationId: alpha!.id, fieldPrompts: [first.prompt] },
    { ...second, applicationId: beta!.id, fieldPrompts: [second.prompt] },
  ]);
});

it("answers a draft for the reviewed roles only, with no saved fact or change to another role on Undo", () => {
  const store = open();
  const { applications } = store;
  const [alpha, beta, gamma, delta] = running(store, [
    "Alpha",
    "Beta",
    "Gamma",
    "Delta",
  ]);
  const memory = applications.needsYou;
  const shared = ask(applications, alpha!);
  for (const row of [beta!, gamma!])
    expect(ask(applications, row).id).toBe(shared.id);
  const extra = ask(applications, delta!, {
    key: "reason",
    prompt: "Why this company?",
  });
  const before = memory.waitingQuestions();
  const question = before.find((q) => q.applicationId === alpha!.id)!;
  const second = before.find((q) => q.applicationId === beta!.id)!;
  const different = before.find((q) => q.taskId === extra.id)!;
  const answer = "Four weeks";
  const draft = memory.saveDraft({
    id: shared.id,
    revision: 0,
    answer,
    remember: false,
    workbench: {
      applicationIds: [alpha!.id],
      taskIds: [shared.id],
      profileTarget: null,
    },
  });
  const save = (alsoFor: typeof before, draftRevision?: number) =>
    memory.answerReviewedQuestions({
      answers: [{ question, answer, alsoFor, draftRevision }],
    });
  const opened = memory.waitingQuestions();
  for (const selection of [
    [{ ...second, attempt: second.attempt + 1 }],
    [{ ...second, prompt: "A later edit" }],
    [different],
    [second, second],
    [question],
  ]) {
    const result = save(selection, draft.revision);
    expect(result.saved).toEqual([]);
    expect(result.changed).toContain(`${shared.id}/${alpha!.id}`);
    expect(memory.waitingQuestions()).toEqual(opened);
  }
  expect(save([second]).saved).toEqual([]);
  const result = save([second], draft.revision);
  expect(result.saved).toEqual(
    [alpha!, beta!].map((a) => `${shared.id}/${a.id}`),
  );
  expect(result.queued).toBe(2);
  for (const app of [alpha!, beta!])
    expect(memory.fieldAnswer(app.id, "notice")?.answer).toBe(answer);
  for (const app of [gamma!, delta!])
    expect(applications.getApplication(app.id)?.state).toBe("needs_you");
  expect(memory.counts().saved).toBe(0);
  expect(memory.details(shared.id)?.draft).toBeNull();
  expect(memory.undoBulk({ undoId: result.undoId! }).skipped).toBe(0);
  expect(memory.waitingQuestions()).toEqual(opened);
  expect(memory.details(shared.id)?.draft?.workbench?.applicationIds).toEqual([
    alpha!.id,
  ]);
});

it("finishes one role in one edit, keeps another role waiting and restores the exact drafts on Undo", () => {
  const store = open();
  const { applications } = store;
  const [alpha, beta] = running(store, ["Alpha", "Beta"]);
  const memory = applications.needsYou;
  const shared = ask(applications, alpha!);
  expect(ask(applications, beta!).id).toBe(shared.id);
  const extra = ask(applications, alpha!, {
    key: "why",
    prompt: "Why Alpha?",
    answerScope: "employer",
  });
  const initial = memory.waitingQuestions();
  const answers = initial
    .filter((q) => q.applicationId === alpha!.id)
    .map((question) => {
      const answer =
        question.taskId === shared.id ? "Two weeks" : "The new product";
      const draft = memory.saveDraft({
        id: question.taskId,
        revision: 0,
        answer,
        remember: false,
        workbench: {
          taskIds: [question.taskId],
          applicationIds: [alpha!.id],
          profileTarget: null,
        },
      });
      expect(draft.saved).toBe(true);
      return { question, answer, draftRevision: draft.revision };
    });
  expect(answers).toHaveLength(2);
  const drafted = memory.waitingQuestions();
  const other = drafted.find((q) => q.applicationId === beta!.id)!;
  const stale = [
    { ...answers[0]!, question: other },
    { ...answers[0]!, answer: "Overwritten" },
    { ...answers[1]!, draftRevision: 2 },
    { ...answers[1]!, question: { ...answers[1]!.question, attempt: 3 } },
    { question: drafted[0]!, answer: "A suggestion" },
  ];
  for (const edit of stale) {
    expect(memory.answerReviewedQuestions({ answers: [edit] })).toMatchObject({
      saved: [],
      queued: 0,
    });
  }
  expect(memory.waitingQuestions()).toEqual(drafted);
  const result = memory.answerReviewedQuestions({ answers });
  expect(result).toMatchObject({ changed: [], queued: 1 });
  expect(result.saved).toHaveLength(2);
  expect(memory.waitingQuestions()).toEqual(
    initial.filter((q) => q.applicationId === beta!.id),
  );
  expect(memory.counts().saved).toBe(0);
  expect(applications.getApplication(alpha!.id)?.state).toBe("queued");
  expect(applications.getApplication(beta!.id)?.state).toBe("needs_you");
  expect(memory.undoBulk({ undoId: result.undoId! }).skipped).toBe(0);
  expect(memory.waitingQuestions()).toEqual(drafted);
  expect(memory.details(extra.id)?.draft?.answer).toBe("The new product");
  expect(memory.details(shared.id)?.draft?.workbench?.applicationIds).toEqual([
    alpha!.id,
  ]);
});

it("keeps parked, changed and drafted steps out of a stale answer review while continuing the still-current role", () => {
  const store = open();
  const memory = store.applications.needsYou;
  const rows = running(store, ["Acme", "Globex", "Port", "Small"]);
  const tasks = rows.map((row, i) =>
    ask(store.applications, row, { key: "notice-" + i }),
  );
  const questions = memory.waitingQuestions();
  expect(questions).toHaveLength(4);
  memory.park({ taskIds: [tasks[0]!.id], parked: true });
  memory.saveDraft({
    id: tasks[1]!.id,
    answer: "My unsaved answer",
    revision: 0,
    remember: false,
  });
  store.jobs
    .sql("UPDATE needs_you SET prompt=? WHERE id=?")
    .run("New question", tasks[2]!.id);
  const current = memory.waitingQuestions();
  expect(current).toHaveLength(3);
  expect(current[0]?.hasDraft).toBe(true);
  expect(JSON.stringify(current)).not.toContain("My unsaved answer");
  const answers = questions.map((question) => ({
    question,
    answer: "One month",
  }));
  const result = memory.answerReviewedQuestions({ answers });
  expect(result.changed).toHaveLength(3);
  expect(result.saved).toHaveLength(1);
  expect(result.queued).toBe(1);
  expect(memory.details(tasks[1]!.id)?.draft?.answer).toBe("My unsaved answer");
  expect(memory.answerReviewedQuestions({ answers })).toMatchObject({
    queued: 0,
    saved: [],
    undoId: null,
  });
});

it("includes every role beyond the first 50 and never mistakes an upload for an answer", () => {
  const store = open();
  const rows = running(
    store,
    Array.from({ length: 52 }, (_, i) => "Company" + i),
  );
  const memory = store.applications.needsYou;
  const ids = rows.map((row) => ask(store.applications, row).id);
  const file = ask(store.applications, rows[0]!, {
    key: "resume",
    prompt: "Attach résumé",
    input: "file",
  });
  expect(new Set(ids).size).toBe(1);
  expect(memory.details(ids[0]!)?.applications).toHaveLength(52);
  expect(memory.waitingQuestions([file.id])).toEqual([]);
  expect(memory.waitingQuestions()).toHaveLength(52);
});

it("lets a cleared All items answer take part in a reviewed set", () => {
  const store = open();
  const memory = store.applications.needsYou;
  const roles = running(store, ["Acme", "Globex"]);
  const tasks = roles.map((role, i) =>
    ask(store.applications, role, { key: "notice-" + i }),
  );
  const id = tasks[1]!.id;
  memory.saveDraft({ id, answer: "Two", revision: 0, remember: false });
  memory.saveDraft({ id, answer: "  ", revision: 1, remember: false });
  memory.saveDraft({
    id: tasks[0]!.id,
    answer: "",
    revision: 0,
    remember: true,
  });
  const answers = memory
    .waitingQuestions()
    .map((question) => ({ question, answer: "Two weeks" }));
  const saved = memory.answerReviewedQuestions({ answers });
  expect(saved).toMatchObject({ queued: 2, changed: [] });
  expect(memory.undoBulk({ undoId: saved.undoId! }).skipped).toBe(0);
  expect(memory.details(id)?.draft).toMatchObject({
    remember: false,
    answer: "  ",
  });
  expect(memory.details(tasks[0]!.id)?.draft).toMatchObject({
    remember: true,
    answer: "",
  });
});

it("keeps a parked role out of a linked answer until the person unparks it", () => {
  const store = open();
  const { applications } = store;
  const memory = applications.needsYou;
  const [a, b] = running(store, ["Acme", "Globex"]);
  const first = ask(applications, a!, { key: "notice-1", factKey: "notice" });
  const parked = ask(applications, b!, {
    key: "notice-2",
    factKey: "notice",
    prompt: "When could you start?",
  });
  memory.park({ taskIds: [parked.id], parked: true });
  const result = memory.answerGroup({
    taskIds: [first.id],
    answer: "Two weeks",
    answerScope: "global",
    profileTarget: null,
  });
  expect(result).toMatchObject({ queued: 1, resolved: 1 });
  expect(memory.triage().parked.map((item) => item.task.id)).toEqual([
    parked.id,
  ]);
  const claim = () =>
    applications.claimNext(new Set(), {
      settledBy: Date.now() + 60_000,
      activeIds: [],
    });
  expect(claim()?.id).toBe(a!.id);
  expect(claim()).toBeNull();
  memory.park({ taskIds: [parked.id], parked: false });
  expect(claim()?.id).toBe(b!.id);
});

it("defers a new saved answer for every member of a grouped draft and wakes them after clearing across restart", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-held-draft-"));
  folders.push(folder);
  const file = path.join(folder, "jobs.sqlite");
  const store = open(file);
  const { applications } = store;
  const memory = applications.needsYou;
  const roles = running(store, ["Acme", "Globex"]);
  const tasks = roles.map((role, i) =>
    ask(applications, role, {
      key: "notice-" + i,
      factKey: "notice",
      prompt: "Notice for role " + i + "?",
    }),
  );
  const draft = {
    id: tasks[0]!.id,
    remember: true,
    workbench: {
      taskIds: tasks.map((task) => task.id),
      applicationIds: roles.map((role) => role.id),
      profileTarget: null,
    },
  };
  memory.saveDraft({ ...draft, answer: "A draft", revision: 0 });
  memory.remember({
    key: "notice-1",
    scope: { country: "", siteOrigin: "" },
    prompt: "Notice for role 1?",
    answer: "Two weeks",
    input: "text",
    options: [],
  });
  expect(memory.waitingQuestions().map((row) => row.hasDraft)).toEqual([
    true,
    true,
  ]);
  store.jobs.close();
  const reopened = open(file).applications;
  expect(reopened.needsYou.reconcileSavedQuestions()).toBe(0);
  expect(
    reopened.needsYou.waitingQuestions().map((row) => row.hasDraft),
  ).toEqual([true, true]);
  const claim = () =>
    reopened.claimNext(new Set(), {
      settledBy: Date.now() + 60_000,
      activeIds: [],
    });
  expect(claim()).toBeNull();
  reopened.needsYou.saveDraft({ ...draft, answer: "", revision: 1 });
  expect([claim()?.id, claim()?.id].sort()).toEqual(
    roles.map((role) => role.id).sort(),
  );
  expect(claim()).toBeNull();
});

it("clearing a Workbench draft frees the question for a later shared answer", () => {
  const store = open();
  const [a, b] = running(store, ["Acme", "Globex"]);
  const memory = store.applications.needsYou;
  const first = ask(store.applications, a!, {
    key: "notice-1",
    factKey: "notice",
  });
  const second = ask(store.applications, b!, {
    key: "notice-2",
    factKey: "notice",
    prompt: "How much notice do you have to give?",
  });
  const draft = {
    id: second.id,
    remember: true,
    workbench: { applicationIds: [b!.id], profileTarget: null },
  };
  memory.saveDraft({ ...draft, answer: "Two", revision: 0 });
  expect(memory.saveDraft({ ...draft, answer: "", revision: 1 })).toEqual({
    saved: true,
    revision: 0,
  });
  expect(memory.details(second.id)?.draft).toBeNull();
  expect(
    memory.answerGroup({
      taskIds: [first.id],
      answer: "Three weeks",
      answerScope: "global",
      draftRevision: 0,
    }),
  ).toMatchObject({ resolved: 2, queued: 2 });
});

it("restores the right Workbench editor after restart and preserves a second draft for the same fact", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-drafts-"));
  folders.push(folder);
  const file = path.join(folder, "jobs.sqlite");
  const store = open(file);
  const [a, b] = running(store, ["Acme", "Globex"]);
  const memory = store.applications.needsYou;
  const first = ask(store.applications, a!, {
    key: "notice-1",
    factKey: "notice",
  });
  const second = ask(store.applications, b!, {
    key: "notice-2",
    factKey: "notice",
    prompt: "How much notice do you have to give?",
  });
  const draft = {
    answer: "Two weeks",
    remember: false,
    revision: 0,
    workbench: { applicationIds: [b!.id], profileTarget: null },
  };
  expect(memory.saveDraft({ ...draft, id: second.id }).saved).toBe(true);
  const group = memory.triage().answerOnce[0]!;
  expect(group.lead.id).toBe(second.id);
  expect(group.taskIds).toEqual([second.id, first.id]);
  memory.saveDraft({
    ...draft,
    id: first.id,
    answer: "Six weeks",
    workbench: { applicationIds: [a!.id], profileTarget: null },
  });
  store.jobs.close();
  const reopened = open(file).applications.needsYou;
  expect(
    reopened
      .triage()
      .answerOnce.map((g) => [
        g.lead.id,
        g.draft?.answer,
        g.draft?.workbench?.applicationIds,
      ]),
  ).toEqual([
    [first.id, "Six weeks", [a!.id]],
    [second.id, "Two weeks", [b!.id]],
  ]);
  const answer = {
    answer: "Two weeks",
    answerScope: "global" as const,
    draftRevision: 1,
  };
  expect(() =>
    reopened.answerGroup({ ...answer, taskIds: group.taskIds }),
  ).toThrow(/changed/);
  expect(() =>
    reopened.answerGroup({ ...answer, taskIds: [second.id], draftRevision: 0 }),
  ).toThrow(/changed/);
  expect(
    reopened.answerGroup({ ...answer, taskIds: [second.id] }),
  ).toMatchObject({ resolved: 1, queued: 1 });
  expect(reopened.details(first.id)?.draft?.answer).toBe("Six weeks");
});

const state = (jobs: JobStore, id: number) =>
  jobs
    .sql("SELECT state, disposition FROM applications WHERE id = ?")
    .get(id) as { state: string; disposition: string | null };

it("persists the apply model's fact links and sorts open items into three buckets by structure", () => {
  const store = open();
  const [acme, globex, initech, umbrella] = running(store, [
    "Acme",
    "Globex",
    "Initech",
    "Umbrella",
  ]);
  const { applications } = store;
  const notice = ask(applications, acme!, {
    key: "notice-acme",
    factKey: "notice_period",
    profileTarget: "applicationFacts.noticePeriod",
    answerScope: "global",
  });
  expect(notice).toMatchObject({
    factKey: "notice_period",
    profileTarget: "applicationFacts.noticePeriod",
    answerScope: "global",
  });
  // Different words and key, same fact: the model linked it.
  ask(applications, globex!, {
    key: "notice-globex",
    prompt: "How soon could you start?",
    factKey: "notice_period",
  });
  // An essay only this employer asks.
  ask(applications, initech!, {
    key: "why-initech",
    prompt: "Why Initech?",
    answerScope: "employer",
  });
  ask(applications, initech!, {
    key: "cover",
    prompt: "Upload a cover letter",
    input: "file",
  });
  ask(applications, umbrella!, {
    kind: "captcha",
    key: "captcha",
    prompt: "Solve the CAPTCHA",
    scope: { siteOrigin: "https://umbrella.example.test" },
  });

  const triage = applications.needsYou.triage();
  expect(triage.total).toBe(5);
  expect(triage.answerOnce).toHaveLength(1);
  expect(triage.answerOnce[0]).toMatchObject({
    unlocks: 2,
    waiting: 2,
    suggestedScope: "global",
    profileTarget: "applicationFacts.noticePeriod",
  });
  expect(triage.answerOnce[0]!.companies.sort()).toEqual(["Acme", "Globex"]);
  expect(triage.writeUpload.map((item) => item.task.prompt).sort()).toEqual([
    "Upload a cover letter",
    "Why Initech?",
  ]);
  expect(triage.onPage).toHaveLength(1);
  expect(triage.onPage[0]).toMatchObject({ label: "Umbrella", waiting: 1 });
  expect(triage.onPage[0]!.items[0]).toMatchObject({
    antiBot: true,
    bucket: "on_page",
  });
});

it.each(["global", "employer"] as const)(
  "keeps a six-part Rails essay (%s) apart from Talk360 years when answering, and shows the model's shared links on one card",
  (answerScope) => {
    const store = open();
    const { applications } = store;
    const memory = applications.needsYou;
    const [rails, talk, versions, project, role] = running(store, [
      "Workshop",
      "Talk360",
      "Orchard",
      "Harbor",
      "Skyline",
    ]);
    // A legacy card even carried the same portable key as the years picker.
    const essay = ask(applications, rails!, {
      key: "rails_essay",
      prompt:
        "Describe your Rails years, versions, largest project, role, scaling challenges and results.",
      factKey: "rails_years",
      answerScope,
    });
    const years = ask(applications, talk!, {
      key: "years_picker",
      prompt: "How many years of Rails experience do you have?",
      input: "choice",
      options: ["0–2", "3–5", "6+"],
      factKey: "rails_years",
      sameAsTaskId: essay.id,
      answerScope: "global",
    });
    const other = ask(applications, versions!, {
      key: "versions",
      prompt: "Which Rails versions have you used?",
      factKey: "rails_versions",
      sameAsTaskId: essay.id,
      answerScope: "global",
    });
    for (const [app, key] of [
      [project!, "project"],
      [role!, "role"],
    ] as const) {
      ask(applications, app, {
        key,
        prompt: `What was your last ${key}?`,
        profileTarget: "applicationFacts.standingFacts",
        answerScope: "global",
      });
    }
    const { answerOnce, writeUpload } = memory.triage();
    expect(writeUpload.map((item) => item.task.id)).toEqual(
      answerScope === "employer" ? [essay.id] : [],
    );
    if (answerScope === "employer") {
      // An employer's own essay never joins another employer's question.
      expect(answerOnce.every((card) => card.taskIds.length === 1)).toBe(true);
      expect(memory.counts()).toMatchObject({ cards: 5, question: 5 });
    } else {
      // The asking models linked the years picker and the versions question
      // to the essay: the person sees one card. Versions keeps its own fact
      // key, so answering the card never fills it; its form rereads it.
      expect(
        answerOnce.find((card) => card.taskIds.includes(essay.id))?.taskIds,
      ).toEqual([essay.id, years.id, other.id]);
      expect(memory.counts()).toMatchObject({ cards: 3, question: 5 });
    }
    const answer = {
      taskIds: [years.id],
      answer: "3–5",
      answerScope: "global" as const,
    };
    expect(memory.previewAnswerReuse(answer)).toEqual([]);
    expect(memory.answerGroup(answer)).toMatchObject({ resolved: 1 });
    expect(memory.openFactQuestions(rails!.id)[0]?.task.id).toBe(essay.id);
    expect(memory.openFactQuestions(versions!.id)[0]?.task.id).toBe(other.id);
  },
);

it("tells each card what else its waiting roles still need after the answer", () => {
  const store = open();
  const { applications } = store;
  const [acme, globex] = running(store, ["Acme", "Globex"]);
  const consent = ask(applications, acme!, {
    key: "consent-acme",
    prompt: "Do you consent to AI screening?",
    factKey: "ai_screening_consent",
  });
  ask(applications, globex!, {
    key: "consent-globex",
    prompt: "May we use AI tools to review your application?",
    factKey: "ai_screening_consent",
  });
  const portfolio = ask(applications, globex!, {
    key: "portfolio",
    prompt: "Upload your portfolio",
    input: "file",
  });

  const triage = applications.needsYou.triage();
  const card = triage.answerOnce.find((group) =>
    group.taskIds.includes(consent.id),
  )!;
  expect(card).toMatchObject({ unlocks: 1, waiting: 2 });
  expect(card.alsoWaiting).toEqual([
    {
      applicationId: globex!.id,
      items: [
        { id: portfolio.id, kind: "question", prompt: "Upload your portfolio" },
      ],
    },
  ]);
  const upload = triage.writeUpload.find(
    (item) => item.task.id === portfolio.id,
  )!;
  expect(upload.alsoWaiting).toEqual([
    {
      applicationId: globex!.id,
      items: [
        expect.objectContaining({
          kind: "question",
          prompt: "May we use AI tools to review your application?",
        }),
      ],
    },
  ]);
});

it("records which forms asked a saved answer, for the model reading it later", () => {
  const store = open();
  const { applications } = store;
  const [acme, globex] = running(store, ["Acme", "Globex"]);
  const task = ask(applications, acme!, {
    key: "contract",
    prompt: "Are you open to B2B?",
    input: "boolean",
    options: ["Yes", "No"],
  });
  ask(applications, globex!, {
    key: "contract",
    prompt: "Are you open to B2B?",
    input: "boolean",
    options: ["Yes", "No"],
  });
  applications.needsYou.answerGroup({
    taskIds: [task.id],
    answer: "Yes",
    answerScope: "global",
    profileTarget: null,
  });
  const [saved] = readSavedApplicationAnswers(store.jobs);
  expect(saved?.answer).toBe("Yes");
  expect(
    saved?.context?.askedBy
      ?.map(({ company, title }) => `${company} · ${title}`)
      .sort(),
  ).toEqual(["Acme · Engineer 0", "Globex · Engineer 1"]);
  expect(typeof saved?.context?.askedBy?.[0]?.askedAt).toBe("number");
});

it("withdraws every local copy of one global answer across keys and restores them on Undo", () => {
  const store = open();
  const roles = running(store, ["Acme", "Globex"]);
  const memory = store.applications.needsYou;
  const questions = roles.map((role, index) => {
    const key = index ? "start-delay" : "notice";
    const siteOrigin = `https://site${index}.example.test`;
    const prompt = index ? "Time until available?" : "Notice period?";
    const task = ask(store.applications, role, {
      key,
      prompt,
      scope: { siteOrigin },
      answerScope: "global",
      factKey: "notice_period",
    });
    const lookup = () =>
      memory.answersForQuestions(
        role.id,
        [{ key, prompt, reusePrompt: false }],
        siteOrigin,
      );
    return { task, lookup };
  });
  const answer = "Four weeks";
  expect(
    memory.answerGroup({
      taskIds: [questions[0]!.task.id],
      answerScope: "global",
      answer,
      profileTarget: null,
    }).resolved,
  ).toBe(2);
  const saved = memory.listAnswers({}).rows;
  expect(saved).toHaveLength(1);
  const lookups = () => questions.map(({ lookup }) => lookup());
  const before = lookups();
  expect(before).toMatchObject([[{ answer }], [{ answer }]]);
  const change = memory.changeAnswers(() =>
    memory.forgetAnswers({ ids: [saved[0]!.id] }),
  );
  expect(change.value).toBe(1);
  expect(lookups()).toEqual([[], []]);
  expect(memory.undoAnswerChange(change.undoId!)).toEqual({
    changed: 1,
    skipped: 0,
  });
  expect(lookups()).toEqual(before);
  expect(memory.forgetAnswers({ ids: [saved[0]!.id] })).toBe(1);
  expect(lookups()).toEqual([[], []]);
});

it("answers a global fact once: saves it for every site, fills Profile, continues every linked application, and undoes it", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme, globex, initech] = running(store, ["Acme", "Globex", "Initech"]);
  const first = ask(applications, acme!, {
    key: "github",
    prompt: "GitHub profile",
    scope: { siteOrigin: "https://acme.example.test" },
    factKey: "github_url",
  });
  ask(applications, globex!, {
    key: "github-url",
    prompt: "Link to your GitHub",
    scope: { siteOrigin: "https://globex.example.test" },
    factKey: "github_url",
  });
  // A copy kept to one site from before is replaced by the global answer.
  jobs
    .sql(
      `INSERT INTO form_answers(answer_key,country,site_origin,prompt,answer,input,options_json,updated_at)
       VALUES ('github','','https://acme.example.test','GitHub profile','https://github.com/old','text','[]',1)`,
    )
    .run();
  // Initech is also waiting on another question: it does not continue yet.
  ask(applications, initech!, {
    key: "github",
    prompt: "GitHub profile",
    scope: { siteOrigin: "https://initech.example.test" },
    factKey: "github_url",
  });
  ask(applications, initech!, {
    key: "salary",
    prompt: "Salary expectation",
    scope: { siteOrigin: "https://initech.example.test" },
  });

  const result = applications.needsYou.answerGroup({
    taskIds: [first.id],
    answer: "https://github.com/someone",
    answerScope: "global",
    profileTarget: "githubUrl",
  });
  expect(result).toMatchObject({
    resolved: 3,
    queued: 2,
    recipients: [{ id: acme!.id }, { id: globex!.id }, { id: initech!.id }],
    leftOpen: [],
    savedToProfile: true,
  });
  expect(result.undoId).toEqual(expect.any(Number));
  expect(state(jobs, acme!.id).state).toBe("queued");
  expect(state(jobs, globex!.id).state).toBe("queued");
  expect(state(jobs, initech!.id).state).toBe("needs_you");
  const saved = jobs
    .sql(
      "SELECT answer_key, site_origin, prompt, answer FROM form_answers ORDER BY answer_key",
    )
    .all();
  // Provenance stays attached to the actual lead question answered; no
  // fabricated row is created under the sibling task's key or prompt.
  expect(saved).toEqual([
    {
      answer_key: "github",
      site_origin: "",
      prompt: "GitHub profile",
      answer: "https://github.com/someone",
    },
  ]);
  expect(createProfileStore(jobs).read().githubUrl).toBe(
    "https://github.com/someone",
  );

  expect(
    applications.needsYou.undoBulk({ undoId: result.undoId! }),
  ).toMatchObject({ skipped: 0 });
  expect(state(jobs, acme!.id).state).toBe("needs_you");
  expect(state(jobs, globex!.id).state).toBe("needs_you");
  expect(createProfileStore(jobs).read().githubUrl).toBeNull();
  expect(
    jobs.sql("SELECT site_origin, answer FROM form_answers ORDER BY id").all(),
  ).toEqual([
    {
      site_origin: "https://acme.example.test",
      answer: "https://github.com/old",
    },
  ]);
  expect(applications.needsYou.counts().question).toBe(4);
});

it("adds a global answer without a Profile field as one standing fact, replacing an older one", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme, globex] = running(store, ["Acme", "Globex"]);
  const one = ask(applications, acme!, {
    key: "b2b",
    prompt: "Are you open to a B2B contract?",
    input: "boolean",
  });
  applications.needsYou.answerGroup({
    taskIds: [one.id],
    answer: "No",
    answerScope: "global",
  });
  const two = ask(applications, globex!, {
    key: "b2b-2",
    prompt: "Are you open to a B2B contract?",
    input: "boolean",
  });
  applications.needsYou.answerGroup({
    taskIds: [two.id],
    answer: "Yes",
    answerScope: "global",
  });
  expect(
    createProfileStore(jobs).read().applicationFacts?.standingFacts,
  ).toEqual(["Are you open to a B2B contract?: Yes"]);
});

it("isolates one role or both roles at the chosen employer on a shared draft, with undo", () => {
  const store = open();
  const { jobs, applications } = store;
  const [one, two, other] = running(store, ["Acme", "Acme", "Globex"]);
  const memory = applications.needsYou;
  const task = ask(applications, one!, { factKey: "notice" });
  for (const row of [two!, other!])
    expect(ask(applications, row, { factKey: "notice" }).id).toBe(task.id);
  const extra = ask(applications, two!, {
    key: "city",
    prompt: "Where do you live?",
  });
  memory.saveDraft({
    id: task.id,
    revision: 0,
    answer: "Draft",
    remember: true,
  });
  const input = {
    taskIds: [task.id],
    answerScope: "employer" as const,
    answer: "Two weeks",
  };
  expect(memory.triage().answerOnce[0]?.applications.map((a) => a.id)).toEqual([
    one!.id,
    two!.id,
    other!.id,
  ]);
  for (const applicationIds of [undefined, [one!.id, other!.id], [99999]])
    expect(() => memory.answerGroup({ ...input, applicationIds })).toThrow(
      "Choose a waiting role",
    );
  for (const applicationIds of [[one!.id], [one!.id, two!.id]]) {
    const saved = memory.answerGroup({ ...input, applicationIds });
    expect(saved).toMatchObject({ queued: 1, resolved: 1, rechecking: 0 });
    expect(memory.fieldAnswer(one!.id, "notice")?.answer).toBe("Two weeks");
    expect(memory.fieldAnswer(two!.id, "notice")?.answer).toBe(
      applicationIds.length === 2 ? "Two weeks" : undefined,
    );
    expect(memory.answeredFields(other!.id)).toEqual([]);
    expect(memory.details(task.id)?.draft?.answer).toBe("Draft");
    expect(memory.details(task.id)?.applications).toHaveLength(
      3 - applicationIds.length,
    );
    expect(memory.details(extra.id)?.applications).toHaveLength(1);
    expect(state(jobs, two!.id).state).toBe("needs_you");
    expect(readSavedApplicationAnswers(jobs)).toEqual([]);
    expect(
      createProfileStore(jobs).read().applicationFacts?.standingFacts,
    ).toEqual([]);
    expect(memory.undoBulk({ undoId: saved.undoId! }).skipped).toBe(0);
    expect(memory.details(task.id)?.applications).toHaveLength(3);
    expect(memory.details(task.id)?.draft?.answer).toBe("Draft");
    expect(memory.answeredFields(one!.id)).toEqual([]);
    expect(
      applications.claimNext(new Set(), {
        settledBy: Date.now(),
        activeIds: [],
      }),
    ).toBeNull();
  }
});

it("restores the last waiting role on Undo without changing a retired sibling", () => {
  const store = open();
  const { applications } = store;
  const [one, two] = running(store, ["Acme", "Globex"]);
  const memory = applications.needsYou;
  const task = ask(applications, one!);
  ask(applications, two!);
  expect(applications.stop(two!.id)).toBe(true);
  const saved = memory.answerGroup({
    taskIds: [task.id],
    applicationIds: [one!.id],
    answerScope: "employer",
    answer: "Monday",
  });
  expect(memory.answeredFields(two!.id)).toEqual([]);
  expect(memory.undoBulk({ undoId: saved.undoId! }).skipped).toBe(0);
  expect(memory.triage().writeUpload[0]?.applications.map((a) => a.id)).toEqual(
    [one!.id],
  );
  expect(applications.getApplication(two!.id)?.state).toBe("stopped");
  expect(memory.answeredFields(one!.id)).toEqual([]);
});

it("keeps a dated employer answer for a later role, without answering for it or another employer", () => {
  const store = open();
  const { jobs, applications } = store;
  const [first, next, other] = running(store, ["Rosa Software", "Rosa Software", "Rosa Support"]);
  const memory = applications.needsYou;
  const origin = "https://board.example.test";
  const prompt = "Have you previously worked at this company?";
  const options = ["Yes", "No"];
  const task = ask(applications, first!, {
    key: "prior",
    answerScope: "employer",
    scope: { siteOrigin: origin },
    prompt,
    input: "boolean",
    options,
  });
  expect(memory.earlierEmployerAnswers(next!.id, origin)).toEqual([]);
  const saved = memory.answerGroup({
    taskIds: [task.id], applicationIds: [first!.id],
    answerScope: "employer", answer: "Yes",
  });
  expect(memory.earlierEmployerAnswers(next!.id, origin)).toEqual([{
    priorRole: { company: "Rosa Software", title: "Engineer 0" },
    storedFactId: `employerAnswer.${task.id}`,
    prompt, options, answer: "Yes", country: "", siteOrigin: origin,
    savedAt: memory.answeredFields(first!.id)[0]!.savedAt,
  }]);
  expect(memory.answeredFields(next!.id)).toEqual([]);
  expect(memory.earlierEmployerAnswers(first!.id, origin)).toEqual([]);
  expect(memory.earlierEmployerAnswers(other!.id, origin)).toEqual([]);
  expect(readSavedApplicationAnswers(jobs)).toEqual([]);
  expect(memory.undoBulk({ undoId: saved.undoId! }).skipped).toBe(0);
  expect(memory.earlierEmployerAnswers(next!.id, origin)).toEqual([]);
});

it.each([true, false])(
  "keeps a shared question narrowed by the person on the chosen role (other roles waiting: %s)",
  (shared) => {
    const store = open();
    const { applications } = store;
    const [first, next] = running(store, ["Rosa Software", "Rosa Software"]);
    const memory = applications.needsYou;
    const origin = "https://board.example.test";
    const question = {
      answerScope: "global" as const,
      scope: { siteOrigin: origin },
      key: "notice",
    };
    const task = ask(applications, first!, question);
    if (shared) {
      expect(ask(applications, next!, question).id).toBe(task.id);
    }
    memory.answerGroup({
      taskIds: [task.id],
      applicationIds: [first!.id],
      answerScope: "employer",
      answer: "Three weeks",
    });
    expect(memory.answeredFields(first!.id)[0]?.answer).toBe("Three weeks");
    expect(memory.answeredFields(next!.id)).toEqual([]);
    expect(memory.earlierEmployerAnswers(next!.id, origin)).toEqual([]);
    expect(readSavedApplicationAnswers(store.jobs)).toEqual([]);
  },
);

it("applies explicit employer scope to answer_need even if remember was set", () => {
  const store = open();
  const { applications } = store;
  const [one, two] = running(store, ["Acme", "Globex"]);
  const memory = applications.needsYou;
  const task = ask(applications, one!);
  ask(applications, two!);
  const input = {
    id: task.id,
    answerScope: "employer" as const,
    answer: "Three weeks",
    remember: true,
  };
  expect(() => memory.answer(input)).toThrow("Choose a waiting role");
  expect(memory.answer({ ...input, applicationIds: [two!.id] })).toEqual({
    resolved: true,
    queued: 1,
  });
  expect(memory.answeredFields(one!.id)).toEqual([]);
  expect(memory.answeredFields(two!.id)).toMatchObject([
    { answer: input.answer, scoped: true },
  ]);
  expect(memory.listAnswers().total).toBe(0);
});

it("keeps a scoped fact through retry, field replacement and late Undo without reversing a send", () => {
  const store = open();
  const { jobs, applications } = store;
  const [one, other] = running(store, ["Acme", "Globex"]);
  const memory = applications.needsYou;
  const task = ask(applications, one!);
  expect(ask(applications, other!).id).toBe(task.id);
  const saved = memory.answerGroup({
    taskIds: [task.id],
    answerScope: "employer",
    applicationIds: [one!.id],
    answer: "Two weeks",
  });
  const retry = applications.claimNext()!;
  expect(retry.id).toBe(one!.id);
  expect(memory.answeredFields(retry.id)).toMatchObject([
    { answer: "Two weeks", scoped: true },
  ]);
  ask(applications, retry, {
    key: "new",
    fieldKey: "notice",
    prompt: "Other field",
  });
  expect(memory.answeredFields(retry.id)).toMatchObject([
    { answer: "Two weeks", scoped: true },
  ]);
  const late = memory.undoBulk({ undoId: saved.undoId! });
  expect(late.changed).toBe(0);
  expect(late.skipped).toBeGreaterThan(0);
  expect(memory.openFactQuestions(retry.id)[0]?.task.key).toBe("new");
  expect(memory.answeredFields(retry.id)).toMatchObject([
    { answer: "Two weeks" },
  ]);
  expect(memory.answeredFields(other!.id)).toEqual([]);
  const answered = memory.answerGroup({
    taskIds: [task.id],
    answerScope: "employer",
    applicationIds: [other!.id],
    answer: "Tomorrow",
  });
  const sent = applications.claimNext()!;
  jobs
    .sql(
      "UPDATE applications SET state='submitted',submitted_at=100 WHERE id=?",
    )
    .run(sent.id);
  expect(memory.undoBulk({ undoId: answered.undoId! }).skipped).toBeGreaterThan(
    0,
  );
  expect(state(jobs, other!.id).state).toBe("submitted");
  expect(memory.fieldAnswer(other!.id, "notice")?.answer).toBe("Tomorrow");
  expect(memory.details(task.id)).toBeNull();
});

it("keeps a mixed-format scoped fact for the selected role and rechecks just that open control", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme, globex] = running(store, ["Acme", "Acme"]);
  const choice = ask(applications, acme!, {
    key: "office",
    prompt: "Which office?",
    input: "choice",
    options: ["Berlin", "Paris"],
    scope: { siteOrigin: "https://acme.example.test" },
  });
  const other = ask(applications, globex!, {
    key: "office",
    prompt: "Which office?",
    input: "choice",
    options: ["London"],
    scope: { siteOrigin: "https://globex.example.test" },
  });
  const result = applications.needsYou.answerGroup({
    taskIds: [choice.id, other.id],
    applicationIds: [acme!.id, globex!.id],
    answer: "Berlin",
    answerScope: "employer",
  });
  expect(result).toMatchObject({
    resolved: 1,
    leftOpen: [other.id],
    recipients: [{ id: acme!.id }],
    rechecking: 1,
    // No model labeled it: the person's answer stays a Profile fact that
    // names where it was given, for later forms' models to judge.
    savedToProfile: true,
  });
  expect(
    createProfileStore(jobs).read().applicationFacts?.standingFacts,
  ).toEqual([
    'Asked by Acme for Engineer 0; Engineer 1: "Which office?" (choices: Berlin | Paris) — answered: Berlin',
  ]);
  expect(applications.needsYou.openFactQuestions(globex!.id)[0]?.task.id).toBe(
    other.id,
  );
  expect(applications.needsYou.answeredFields(globex!.id)).toMatchObject([
    { answer: "Berlin", scoped: true },
  ]);
  // An employer-only answer is never a saved answer code could reuse, not even
  // on its own site (a shared job board's host serves every employer).
  expect(jobs.sql("SELECT site_origin FROM form_answers").all()).toEqual([]);
  expect(
    jobs.sql("SELECT answer FROM needs_you WHERE id = ?").get(choice.id),
  ).toEqual({ answer: "Berlin" });
  expect(state(jobs, acme!.id).state).toBe("queued");
  expect(() =>
    applications.needsYou.answerGroup({
      taskIds: [other.id],
      answer: "Berlin",
      answerScope: "global",
    }),
  ).toThrow("Choose a valid answer");
  expect(
    applications.needsYou.undoBulk({ undoId: result.undoId! }).skipped,
  ).toBe(0);
  expect(applications.needsYou.answeredFields(globex!.id)).toEqual([]);
  expect(
    createProfileStore(jobs).read().applicationFacts?.standingFacts ?? [],
  ).toEqual([]);
  expect(
    applications.claimNext(new Set(), { settledBy: Date.now(), activeIds: [] }),
  ).toBeNull();
});

it("reopens a saved-only answer's linked form at once, leaves the rest to the model's review, and Undo withdraws both", () => {
  const store = open();
  const { jobs, applications } = store;
  const [first, second, third] = running(store, ["Acme", "Globex", "Initech"]);
  const lead = ask(applications, first!, { factKey: "notice_period" });
  const choice = ask(applications, second!, {
    key: "duration",
    input: "choice",
    options: ["14 days"],
    factKey: "notice_period",
  });
  // Asked in other words with no fact link: only its form's model can tell.
  ask(applications, third!, { key: "address", prompt: "Address?" });
  const input = {
    taskIds: [lead.id],
    answer: "Two weeks",
    answerScope: "global" as const,
    profileTarget: null,
  };
  const memory = applications.needsYou;
  const saved = memory.answerGroup(input);
  expect(saved).toMatchObject({
    leftOpen: [],
    queued: 1,
    rechecking: 1,
    savedToProfile: false,
  });
  const marked = () => {
    const triage = memory.triage();
    return [
      ...triage.answerOnce
        .filter((group) => group.rechecking)
        .flatMap((group) => group.taskIds),
      ...triage.writeUpload
        .filter((item) => item.rechecking)
        .map((item) => item.task.id),
    ];
  };
  // The model linked the choice to the same fact: its form reads it again.
  expect(marked()).toEqual([choice.id]);
  // The unlinked form is the model's to judge once the edit settles; here
  // it names it, and the card says so.
  const review = applications.factsRecheck.review(Date.now() + 60_000)!;
  expect(review.applications.map((form) => form.applicationId)).toEqual([
    third!.id,
  ]);
  expect(review.changes[review.applications[0]!.changesSince]).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        fact: "savedAnswers",
        added: [
          expect.objectContaining({
            answer: "Two weeks",
            usedOn: "every site",
          }),
        ],
      }),
    ]),
  );
  applications.factsRecheck.record(review.revision, review.considered, [
    third!.id,
  ]);
  expect(marked().sort()).toEqual(
    [choice.id, review.applications[0]!.openQuestions[0]!.questionId].sort(),
  );
  expect(memory.undoBulk({ undoId: saved.undoId! }).skipped).toBe(0);
  const next = () =>
    applications.claimNext(new Set(), { settledBy: Date.now(), activeIds: [] });
  expect(next()).toBeNull();
  // Nothing it read changed: its review needs no model.
  const after = applications.factsRecheck.review(Date.now() + 60_000)!;
  expect(after.applications).toEqual([]);
  applications.factsRecheck.record(after.revision, after.considered, []);
  const undone = memory.triage();
  expect(
    [...undone.answerOnce, ...undone.writeUpload].some(
      (entry) => entry.rechecking,
    ),
  ).toBe(false);
  memory.answerGroup(input);
  expect([next()?.id, next()?.id].sort()).toEqual(
    [first!.id, second!.id].sort(),
  );
  expect(next()).toBeNull();
  createProfileStore(jobs).patch({ fields: { postalCode: "12345" } });
  expect(next()).toBeNull();
});

it("targets only linked open questions on promotion and later edits across different formats", () => {
  const store = open();
  const { applications } = store;
  const [first, second, third] = running(store, ["Acme", "Globex", "Initech"]);
  const memory = applications.needsYou;
  const saved = memory.remember({
    key: "availability",
    scope: { siteOrigin: "https://source.example.test" },
    input: "text",
    options: [],
    prompt: "When can you start?",
    answer: "Two weeks",
  });
  const lead = ask(applications, first!, {
    key: "availability",
    prompt: "When can you start?",
    scope: { siteOrigin: "https://acme.example.test" },
    factKey: "start",
  });
  ask(applications, second!, {
    key: "timing",
    sameAsTaskId: lead.id,
    input: "choice",
    options: ["14 days"],
  });
  ask(applications, third!, { key: "address", prompt: "City?" });
  const next = () =>
    applications.claimNext(new Set(), { settledBy: Date.now(), activeIds: [] });
  const answer = memory.promoteAnswers({ ids: [saved.id] });
  expect(answer).toMatchObject({ queued: 1, rechecking: 1 });
  expect(memory.undoBulk({ undoId: answer.undoId! }).skipped).toBe(0);
  expect(next()).toBeNull();
  memory.promoteAnswers({ ids: [saved.id] });
  const claimed = [next()!, next()!];
  expect(claimed.map((row) => row.id).sort()).toEqual(
    [first!.id, second!.id].sort(),
  );
  const retry = claimed.find((row) => row.id === second!.id)!;
  memory.retainOpenFactQuestions(retry.id, retry.attempt);
  expect(next()).toBeNull();
  memory.saveAnswer({ id: saved.id, answer: "A month" });
  expect(next()?.id).toBe(second!.id);
  expect(next()).toBeNull();
});

it("skips the waiting applications, closes their items and releases the employer lock, with undo", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme, acme2, globex] = running(store, ["Acme", "Acme", "Globex"]);
  const captcha = ask(applications, acme!, {
    kind: "captcha",
    key: "captcha",
    prompt: "Solve the CAPTCHA",
    scope: { siteOrigin: "https://acme.example.test" },
  });
  const essay = ask(applications, acme2!, {
    key: "why",
    prompt: "Why Acme?",
  });
  ask(applications, globex!, { key: "why-g", prompt: "Why Globex?" });
  const employers = () =>
    new Set(readOpenEmployerNeedsYouRows(jobs).map((row) => row.company));
  expect(employers()).toEqual(new Set(["Acme", "Globex"]));

  const result = applications.needsYou.skip({
    taskIds: [captcha.id, essay.id],
  });
  expect(result).toMatchObject({ skipped: 2, closedItems: 2, kept: 0 });
  expect(state(jobs, acme!.id)).toEqual({
    state: "stopped",
    disposition: "skipped",
  });
  expect(employers()).toEqual(new Set(["Globex"]));
  expect(applications.needsYou.counts()).toMatchObject({
    captcha: 0,
    question: 1,
  });

  applications.needsYou.undoBulk({ undoId: result.undoId! });
  expect(state(jobs, acme!.id)).toEqual({
    state: "needs_you",
    disposition: null,
  });
  expect(employers()).toEqual(new Set(["Acme", "Globex"]));
  expect(applications.needsYou.counts()).toMatchObject({
    captcha: 1,
    question: 2,
  });
  expect(applications.needsYou.forApplication(acme!.id)).toHaveLength(1);
});

it("parks an anti-bot step without holding up the employer, and brings it back", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme] = running(store, ["Acme"]);
  const captcha = ask(applications, acme!, {
    kind: "captcha",
    key: "captcha",
    prompt: "Solve the CAPTCHA",
    scope: { siteOrigin: "https://acme.example.test" },
  });
  const parked = applications.needsYou.park({
    taskIds: [captcha.id],
    parked: true,
  });
  expect(parked.changed).toBe(1);
  const home = () => createHomeStore(jobs).summary({ utcOffsetMinutes: 0 });
  expect(applications.needsYou.counts()).toMatchObject({
    captcha: 1,
    parked: 1,
  });
  expect(home().needsYou.checks).toBe(0);
  expect(home().applyWaiting).toMatchObject({ needsYou: 1, parked: 1 });
  expect(readOpenEmployerNeedsYouRows(jobs)).toEqual([]);
  const triage = applications.needsYou.triage();
  expect(triage.onPage).toEqual([]);
  expect(triage.parked.map((item) => item.task.id)).toEqual([captcha.id]);
  expect(triage.parked[0]!.task.parkedAt).toEqual(expect.any(String));
  // Still waiting on the person: the application stays paused.
  expect(state(jobs, acme!.id).state).toBe("needs_you");
  applications.needsYou.undoBulk({ undoId: parked.undoId! });
  expect(readOpenEmployerNeedsYouRows(jobs)).toHaveLength(1);
  expect(applications.needsYou.counts().parked ?? 0).toBe(0);
  expect(home().needsYou.checks).toBe(1);
  expect(home().applyWaiting.parked ?? 0).toBe(0);
});

it("counts only reviewable forms and unresolved sends alongside open questions", () => {
  const store = open();
  const [first, second, closed] = running(store, ["Acme", "Globex", "Third"]);
  const mark = store.jobs.sql(
    "UPDATE applications SET state=?, posting_closed=? WHERE id=?",
  );
  mark.run("ready", 0, first!.id);
  mark.run("uncertain", 0, second!.id);
  mark.run("ready", 1, closed!.id);
  expect(store.applications.needsYou.counts().applicationActions).toBe(2);
  mark.run("submitted", 0, second!.id);
  expect(store.applications.needsYou.counts().applicationActions).toBe(1);
});

it("archives items whose postings closed without queueing their applications", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme, globex] = running(store, ["Acme", "Globex"]);
  const closed = ask(applications, acme!, { key: "a", prompt: "Why Acme?" });
  ask(applications, globex!, { key: "b", prompt: "Why Globex?" });
  jobs
    .sql("UPDATE applications SET posting_closed = 1 WHERE id = ?")
    .run(acme!.id);
  const triage = applications.needsYou.triage();
  expect(
    triage.writeUpload.find((item) => item.task.id === closed.id)?.closed,
  ).toBe(true);
  const result = applications.needsYou.archiveClosed({});
  expect(result.archived).toBe(1);
  expect(state(jobs, acme!.id).state).toBe("needs_you");
  expect(applications.needsYou.counts().question).toBe(1);
  applications.needsYou.undoBulk({ undoId: result.undoId! });
  expect(applications.needsYou.counts().question).toBe(2);
});

it.each(["promotion", "every-site reply"])(
  "withdraws the site resolution after %s and restores its source on Undo",
  (action) => {
    const store = open();
    const { applications, jobs } = store;
    const memory = applications.needsYou;
    const [role, other] = running(store, ["Acme", "Globex"]);
    const siteOrigin = "https://acme.example.test";
    const key = "notice";
    const prompt = "What is your notice period?";
    const question = { key, prompt, input: "text" as const, options: [] };
    ask(applications, role!, { scope: { siteOrigin } });
    const waiting =
      action === "every-site reply"
        ? ask(applications, other!, {
            scope: { siteOrigin: "https://globex.example.test" },
          })
        : null;
    const global = memory.remember({
      ...question,
      scope: {},
      answer: "One week",
    });
    const answer = "Four weeks";
    const site = memory.remember({
      ...question,
      scope: { siteOrigin },
      answer,
    });
    const lookup = () =>
      memory.answersForQuestions(
        role!.id,
        [{ key, prompt, reusePrompt: false }],
        siteOrigin,
      );
    const source = () =>
      jobs
        .sql(
          "SELECT json_extract(question_context_json, '$.resolvedByAnswerId') AS id FROM application_needs_you WHERE application_id = ?",
        )
        .get(role!.id)?.id;
    expect(source()).toBe(site.id);
    // A historical field can still supply a local answer on a later attempt.
    if (!waiting) expect(applications.claimNext()?.id).toBe(role!.id);
    const { undoId } = waiting
      ? memory.answerGroup({
          taskIds: [waiting.id],
          answerScope: "global",
          answer,
          profileTarget: null,
        })
      : memory.promoteAnswers({ ids: [site.id] });
    expect(memory.savedAnswer(site.id)).toBeNull();
    expect(memory.savedAnswer(global.id)?.answer).toBe(answer);
    expect(lookup()).toMatchObject([{ answer }]);
    const forgotten = memory.changeAnswers(() =>
      memory.forgetAnswers({ ids: [global.id] }),
    );
    expect(lookup()).toEqual([]);
    expect(memory.answeredFields(role!.id)[0]?.withdrawnAt).toBeTypeOf(
      "number",
    );
    expect(memory.undoAnswerChange(forgotten.undoId!).changed).toBe(1);
    expect(source()).toBe(global.id);
    expect(lookup()).toMatchObject([{ answer }]);
    memory.undoBulk({ undoId: undoId! });
    expect(source()).toBe(site.id);
    expect(memory.savedAnswer(global.id)?.answer).toBe("One week");
    expect(memory.savedAnswer(site.id)?.answer).toBe(answer);
  },
);

it("keeps every promoted site's fields linked when the first site becomes the global answer", () => {
  const store = open();
  const roles = running(store, ["Acme", "Globex", "Initech"]);
  const memory = store.applications.needsYou;
  const key = "notice";
  const prompt = "What is your notice period?";
  const sites = roles.map((role, i) => {
    const siteOrigin = `https://site${i}.example.test`;
    ask(store.applications, role, { scope: { siteOrigin } });
    const saved = memory.remember({
      key,
      prompt,
      input: "text",
      options: [],
      scope: { siteOrigin },
      answer: `${i + 1} weeks`,
    });
    return {
      id: saved.id,
      lookup: () =>
        memory.answersForQuestions(
          role.id,
          [{ key, prompt, reusePrompt: false }],
          siteOrigin,
        ),
    };
  });
  const ids = sites.map((site) => site.id);
  const before = sites.map((site) => site.lookup());
  const { undoId } = memory.promoteAnswers({ ids });
  const [global] = memory.listAnswers({}).rows;
  expect(global?.id).toBe(ids[0]);
  const forgotten = memory.changeAnswers(() =>
    memory.forgetAnswers({ ids: [global!.id] }),
  );
  expect(sites.map((site) => site.lookup())).toEqual([[], [], []]);
  memory.undoAnswerChange(forgotten.undoId!);
  memory.undoBulk({ undoId: undoId! });
  expect(sites.map((site) => site.lookup())).toEqual(before);
  memory.forgetAnswers({ ids: [ids[1]!] });
  expect(sites.map((site) => site.lookup())).toEqual([
    before[0],
    [],
    before[2],
  ]);
});

it("promotes a site-scoped saved answer to every site and continues the open item it answers", () => {
  const store = open();
  const { jobs, applications } = store;
  const [globex] = running(store, ["Globex"]);
  const saved = applications.needsYou.remember({
    key: "ai_consent",
    scope: { siteOrigin: "https://acme.example.test" },
    prompt: "Do you consent to AI screening?",
    input: "boolean",
    options: [],
    answer: "Yes",
  });
  ask(applications, globex!, {
    key: "ai_consent",
    prompt: "Do you consent to AI screening?",
    input: "boolean",
    scope: { siteOrigin: "https://globex.example.test" },
  });
  expect(applications.needsYou.listAnswers({ siteScoped: true }).total).toBe(1);
  const result = applications.needsYou.promoteAnswers({ ids: [saved.id] });
  expect(result).toMatchObject({ promoted: 1, queued: 1 });
  expect(applications.needsYou.listAnswers({ siteScoped: true }).total).toBe(0);
  expect(applications.needsYou.listAnswers({ siteScoped: false }).total).toBe(
    1,
  );
  expect(state(jobs, globex!.id).state).toBe("queued");
  applications.needsYou.undoBulk({ undoId: result.undoId! });
  expect(applications.needsYou.savedAnswer(saved.id)?.scope.siteOrigin).toBe(
    "https://acme.example.test",
  );
  expect(state(jobs, globex!.id).state).toBe("needs_you");
});

it("answer_need with a global scope takes the same path as the workbench", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme] = running(store, ["Acme"]);
  const task = ask(applications, acme!, {
    key: "consent",
    prompt: "Do you consent to AI screening?",
    input: "boolean",
    scope: { siteOrigin: "https://acme.example.test" },
  });
  expect(
    applications.needsYou.answer({
      id: task.id,
      answer: "Yes",
      remember: true,
      answerScope: "global",
      profileTarget: "applicationFacts.aiScreeningConsent",
    }),
  ).toEqual({ resolved: true, queued: 1 });
  expect(
    createProfileStore(jobs).read().applicationFacts?.aiScreeningConsent,
  ).toBe(true);
  expect(jobs.sql("SELECT site_origin FROM form_answers").all()).toEqual([
    { site_origin: "" },
  ]);
});

it("adds the workbench columns and Profile facts to an existing file, keeping its rows", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-needs-you-bulk-"));
  folders.push(folder);
  const file = path.join(folder, "job-store.sqlite");
  const first = open(file);
  const [acme] = running(first, ["Acme"]);
  const task = ask(first.applications, acme!, { key: "notice" });
  first.jobs.close();

  // A file from before this change: none of the new columns or tables.
  const db = new DatabaseSync(file);
  db.exec("DROP INDEX IF EXISTS needs_you_fact_key");
  db.exec("DROP INDEX IF EXISTS needs_you_parked");
  db.exec("DROP INDEX IF EXISTS needs_you_employer_answers");
  for (const column of [
    "answer_scope",
    "profile_target",
    "fact_key",
    "same_as_task_id",
    "parked_at",
  ])
    db.exec(`ALTER TABLE needs_you DROP COLUMN ${column}`);
  for (const column of [
    "application_facts_notice_period",
    "application_facts_contract_b2b_preference",
    "application_facts_ai_screening_consent",
  ])
    db.exec(`ALTER TABLE profile DROP COLUMN ${column}`);
  db.exec("DROP TABLE needs_you_bulk_undo");
  db.close();

  const again = open(file);
  expect(again.applications.needsYou.details(task.id)?.task.prompt).toBe(
    "What is your notice period?",
  );
  expect(createProfileStore(again.jobs).read().applicationFacts).toEqual({
    noticePeriod: null,
    contractB2bPreference: null,
    aiScreeningConsent: null,
    standingFacts: [],
  });
  const parked = again.applications.needsYou.park({
    taskIds: [task.id],
    parked: true,
  });
  expect(parked.undoId).toEqual(expect.any(Number));
});

const eligibility = (country: string, seed: string) => ({
  kind: "no_source" as const,
  detail: "The form asks about the right to work.",
  eligibilityContext: {
    kind: "work_authorization" as const,
    country,
    fingerprint: seed.repeat(64),
    jobId: null,
  },
});

it("saves a work permit on every site only for the country in the question context", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme, globex] = running(store, ["Acme", "Globex"]);
  const germany = ask(applications, acme!, {
    key: "work-permit",
    prompt: "Are you allowed to work here?",
    input: "boolean",
    factKey: "work_authorization",
    scope: { siteOrigin: "https://acme.example.test" },
    askReason: eligibility("DE", "a"),
  });
  const britain = ask(applications, globex!, {
    key: "work-permit",
    prompt: "Are you allowed to work here?",
    input: "boolean",
    factKey: "work_authorization",
    scope: { siteOrigin: "https://globex.example.test" },
    askReason: eligibility("GB", "b"),
  });
  expect(applications.needsYou.triage().answerOnce).toHaveLength(2);
  const result = applications.needsYou.answerGroup({
    taskIds: [germany.id],
    answer: "Yes",
    answerScope: "global",
    profileTarget: null,
  });
  expect(result).toMatchObject({ resolved: 1, savedToProfile: false });
  expect(state(jobs, globex!.id).state).toBe("needs_you");
  expect(
    jobs.sql("SELECT resolved_at FROM needs_you WHERE id = ?").get(britain.id),
  ).toEqual({ resolved_at: null });
  expect(
    jobs.sql("SELECT country,site_origin FROM form_answers").all(),
  ).toEqual([{ country: "DE", site_origin: "" }]);
});

it("keeps a shared permission's original site on each role without remembering it when declined", () => {
  const store = open();
  const { applications } = store;
  const [first, second] = running(store, ["First", "Second"]);
  const memory = applications.needsYou;
  const question = {
    key: "permit",
    prompt: "Work permit?",
    input: "boolean" as const,
    askReason: eligibility("DE", "a"),
  };
  const siteA = "https://a.example.test";
  const siteB = "https://b.example.test";
  const task = ask(applications, first!, {
    ...question,
    scope: { siteOrigin: siteA },
  });
  ask(applications, second!, {
    ...question,
    existingQuestionId: task.id,
    scope: { siteOrigin: siteB },
  });
  expect(
    memory.answer({
      id: task.id,
      answer: "No",
      remember: false,
      answerScope: "global",
    }),
  ).toEqual({ resolved: true, queued: 2 });
  expect(memory.listAnswers().total).toBe(0);
  for (const [app, siteOrigin] of [
    [first!, siteA],
    [second!, siteB],
  ] as const) {
    const fields = memory.answeredFields(app.id);
    expect(fields).toMatchObject([{ country: "DE", siteOrigin, answer: "No" }]);
    expect(fields[0]?.savedAt).toBeTypeOf("number");
  }
});

it("honors single-answer scope and edits across employers without broadening sponsorship", () => {
  const store = open();
  const { jobs, applications } = store;
  const memory = applications.needsYou;
  const [first, second, third, fourth] = running(store, [
    "First",
    "Second",
    "Third",
    "Fourth",
  ]);
  const site = "https://first.example.test";
  const reason = eligibility("DE", "a");
  const question = {
    key: "sponsor",
    prompt: "Will you need sponsorship here?",
    kind: "question" as const,
    input: "boolean" as const,
    options: [],
    reusePrompt: false,
    scope: { siteOrigin: site },
    askReason: {
      ...reason,
      eligibilityContext: {
        ...reason.eligibilityContext,
        kind: "visa_sponsorship" as const,
      },
    },
  };
  const firstTask = ask(applications, first!, {
    ...question,
    answerScope: "global",
  });
  memory.answer({ id: firstTask.id, answer: "Yes", remember: true });
  expect(
    memory.findAnswer("sponsor", { country: "DE", siteOrigin: site }),
  ).toBe("Yes");
  expect(readSavedFitAnswers(jobs)).toEqual([]);
  const otherSite = "https://second.example.test";
  const secondTask = ask(applications, second!, {
    ...question,
    scope: { siteOrigin: otherSite },
  });
  memory.answer({
    id: secondTask.id,
    answer: "No",
    remember: true,
    answerScope: "global",
  });
  const [saved] = memory.listAnswers({}).rows;
  expect(memory.listAnswers({}).total).toBe(1);
  expect(saved?.scope).toEqual({ country: "DE", siteOrigin: "" });
  expect(
    createProfileStore(jobs).read().workEligibility.requiresVisaSponsorship,
  ).toBeNull();
  expect(
    createProfileStore(jobs).read().applicationFacts?.standingFacts,
  ).toEqual([]);
  expect(memory.saveAnswer({ id: saved!.id, answer: "Yes" })).toBe(true);
  const [edited] = readSavedApplicationAnswers(
    jobs,
    undefined,
    "https://third.example.test",
  );
  expect(edited).toMatchObject({
    answer: "Yes",
    kind: "visa_sponsorship",
    context: {
      country: "DE",
      scope: "global",
      givenBy: "person",
    },
  });
  expect(edited?.context?.savedAt).toBeTypeOf("number");
  expect(readSavedFitAnswers(jobs)).toEqual([
    {
      question: question.prompt,
      answer: "Yes",
      country: "DE",
      savedAt: edited?.context?.savedAt,
    },
  ]);
  expect(
    memory.request({
      ...question,
      fieldKey: "sponsor",
      applicationId: third!.id,
      attempt: third!.attempt,
      scope: { siteOrigin: "https://third.example.test" },
    }),
  ).toEqual({ status: "answered", answer: "Yes" });
  const other = ask(applications, fourth!, {
    ...question,
    askReason: {
      ...question.askReason,
      eligibilityContext: {
        ...question.askReason.eligibilityContext,
        country: "GB",
      },
    },
  });
  expect(other.scope.country).toBe("GB");
  expect(memory.findAnswer("sponsor", { country: "GB" })).toBeNull();
  const lookup = {
    key: question.key,
    prompt: question.prompt,
    reusePrompt: false,
  };
  const thirdSite = "https://third.example.test";
  expect(
    memory.answersForQuestions(
      third!.id,
      [{ ...lookup, country: "GB" }, { ...lookup, country: "DE" }, lookup],
      thirdSite,
    ),
  ).toMatchObject([{ answer: "Yes", local: false }]);
});

it("saves to saved answers only when the person picks no Profile field, even if the model named one", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme] = running(store, ["Acme"]);
  const task = ask(applications, acme!, {
    key: "github",
    prompt: "GitHub profile",
    profileTarget: "githubUrl",
  });
  const result = applications.needsYou.answerGroup({
    taskIds: [task.id],
    answer: "https://github.com/someone",
    answerScope: "global",
    profileTarget: null,
  });
  expect(result).toMatchObject({ resolved: 1, savedToProfile: false });
  const profile = createProfileStore(jobs).read();
  expect(profile.githubUrl).toBeNull();
  expect(profile.applicationFacts?.standingFacts).toEqual([]);
  expect(jobs.sql("SELECT site_origin FROM form_answers").all()).toEqual([
    { site_origin: "" },
  ]);
});

it("skip leaves a form that may already have been sent and a closed posting as they are", () => {
  const store = open();
  const { jobs, applications } = store;
  const [sent, closed, open1] = running(store, ["Acme", "Acme", "Acme"]);
  const shared = { kind: "captcha" as const, key: "captcha" };
  for (const app of [sent!, closed!, open1!])
    ask(applications, app, {
      ...shared,
      prompt: "Solve the CAPTCHA",
      scope: { siteOrigin: "https://acme.example.test" },
    });
  jobs
    .sql(
      `UPDATE applications SET submission_outcome_json = '{"outcome":"outcome_uncertain"}' WHERE id = ?`,
    )
    .run(sent!.id);
  jobs
    .sql("UPDATE applications SET posting_closed = 1 WHERE id = ?")
    .run(closed!.id);
  const taskIds = [sent!, closed!, open1!].map(
    (app) => applications.needsYou.forApplication(app.id)[0]!.id,
  );
  const result = applications.needsYou.skip({ taskIds });
  expect(result).toMatchObject({ skipped: 1, closedItems: 1, kept: 2 });
  expect(state(jobs, open1!.id)).toEqual({
    state: "stopped",
    disposition: "skipped",
  });
  expect(state(jobs, sent!.id)).toEqual({
    state: "needs_you",
    disposition: null,
  });
  expect(state(jobs, closed!.id)).toEqual({
    state: "needs_you",
    disposition: null,
  });
});

it("skip skips applications with outcome not_submitted while still protecting submitted, uncertain, missing, and malformed outcomes", () => {
  const store = open();
  const { jobs, applications } = store;
  const [
    notSubmitted,
    uncertain,
    submitted,
    missingOutcome,
    unknownOutcome,
    malformedJson,
  ] = running(store, ["Acme", "Acme", "Acme", "Acme", "Acme", "Acme"]);
  for (const app of [
    notSubmitted!,
    uncertain!,
    submitted!,
    missingOutcome!,
    unknownOutcome!,
    malformedJson!,
  ])
    ask(applications, app, {
      kind: "captcha",
      key: "captcha",
      prompt: "Solve the CAPTCHA",
      scope: { siteOrigin: "https://acme.example.test" },
    });
  jobs
    .sql(
      `UPDATE applications SET submission_outcome_json = '{"id":"o1","outcome":"not_submitted"}' WHERE id = ?`,
    )
    .run(notSubmitted!.id);
  jobs
    .sql(
      `UPDATE applications SET submission_outcome_json = '{"id":"o2","outcome":"outcome_uncertain"}' WHERE id = ?`,
    )
    .run(uncertain!.id);
  jobs
    .sql(
      `UPDATE applications SET submission_outcome_json = '{"id":"o3","outcome":"submitted"}' WHERE id = ?`,
    )
    .run(submitted!.id);
  jobs
    .sql(`UPDATE applications SET submission_outcome_json = '{}' WHERE id = ?`)
    .run(missingOutcome!.id);
  jobs
    .sql(
      `UPDATE applications SET submission_outcome_json = '{"outcome":"unexpected"}' WHERE id = ?`,
    )
    .run(unknownOutcome!.id);
  jobs
    .sql(
      `UPDATE applications SET submission_outcome_json = '{malformed json' WHERE id = ?`,
    )
    .run(malformedJson!.id);

  const allApps = [
    notSubmitted!,
    uncertain!,
    submitted!,
    missingOutcome!,
    unknownOutcome!,
    malformedJson!,
  ];
  const taskIds = allApps.map(
    (app) => applications.needsYou.forApplication(app.id)[0]!.id,
  );
  const result = applications.needsYou.skip({ taskIds });
  expect(result).toMatchObject({ skipped: 1, closedItems: 1, kept: 5 });
  expect(state(jobs, notSubmitted!.id)).toEqual({
    state: "stopped",
    disposition: "skipped",
  });
  for (const protectedApp of [
    uncertain!,
    submitted!,
    missingOutcome!,
    unknownOutcome!,
    malformedJson!,
  ]) {
    expect(state(jobs, protectedApp.id)).toEqual({
      state: "needs_you",
      disposition: null,
    });
  }
});

it("skip never stops a newer attempt through a resolved or earlier-attempt item, and still skips a current open question on a not-submitted form", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme, globex, initech] = running(store, ["Acme", "Globex", "Initech"]);
  // Acme, attempt 1: a question the person answered long ago.
  const answered = ask(applications, acme!, { key: "notice" });
  applications.needsYou.answerGroup({
    taskIds: [answered.id],
    answer: "Four weeks",
    answerScope: "global",
    profileTarget: null,
  });
  expect(
    jobs
      .sql("SELECT resolved_at IS NOT NULL AS resolved FROM needs_you WHERE id = ?")
      .get(answered.id),
  ).toEqual({ resolved: 1 });
  // Globex, attempt 1: a question still open, but a later attempt moved on
  // without asking it again.
  const superseded = ask(applications, globex!, {
    key: "why-g",
    prompt: "Why Globex?",
  });
  // Both applications are now on attempt 4, which failed without sending.
  const notSent = `{"id":"o4","outcome":"not_submitted"}`;
  for (const app of [acme!, globex!])
    jobs
      .sql(
        "UPDATE applications SET attempt = 4, state = 'failed', submission_outcome_json = ? WHERE id = ?",
      )
      .run(notSent, app.id);

  const stale = applications.needsYou.skip({
    taskIds: [answered.id, superseded.id],
  });
  expect(stale).toMatchObject({ skipped: 0, closedItems: 1, kept: 0 });
  expect(
    jobs
      .sql("SELECT resolved_at IS NOT NULL AS resolved FROM needs_you WHERE id = ?")
      .get(superseded.id),
  ).toEqual({ resolved: 1 });
  for (const app of [acme!, globex!]) {
    expect(state(jobs, app.id)).toEqual({ state: "failed", disposition: null });
    expect(
      jobs.sql("SELECT attempt FROM applications WHERE id = ?").get(app.id),
    ).toEqual({ attempt: 4 });
  }

  // Initech's current attempt failed without sending, and its question is
  // open on that attempt: skipping it stops the form and closes the item.
  const current = ask(applications, initech!, {
    key: "why-i",
    prompt: "Why Initech?",
  });
  jobs
    .sql(
      "UPDATE applications SET state = 'failed', submission_outcome_json = ? WHERE id = ?",
    )
    .run(notSent, initech!.id);
  const skipped = applications.needsYou.skip({ taskIds: [current.id] });
  expect(skipped).toMatchObject({ skipped: 1, closedItems: 1, kept: 0 });
  expect(state(jobs, initech!.id)).toEqual({
    state: "stopped",
    disposition: "skipped",
  });
  for (const app of [acme!, globex!])
    expect(state(jobs, app.id)).toEqual({ state: "failed", disposition: null });
});

it("skip closes a task whose remaining link is only a superseded attempt while keeping tasks waited on by a current attempt", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme, globex, initech, umbrella] = running(store, [
    "Acme",
    "Globex",
    "Initech",
    "Umbrella",
  ]);
  const sharedOrphanSpec = {
    answerScope: "global" as const,
    scope: {},
    key: "superseded-orphan",
    prompt: "What is your preferred start date?",
  };
  const orphanAfterSkip = ask(applications, acme!, sharedOrphanSpec);
  expect(ask(applications, globex!, sharedOrphanSpec).id).toBe(
    orphanAfterSkip.id,
  );
  // Acme moved on to attempt 3 (running) while Globex stays waiting on attempt 1.
  jobs
    .sql("UPDATE applications SET attempt = 3, state = 'running' WHERE id = ?")
    .run(acme!.id);

  const liveSharedSpec = {
    answerScope: "global" as const,
    scope: {},
    key: "still-waited-on",
    prompt: "Do you require sponsorship?",
  };
  const liveShared = ask(applications, initech!, liveSharedSpec);
  expect(ask(applications, umbrella!, liveSharedSpec).id).toBe(liveShared.id);
  // Initech moved on to attempt 3 (failed), while Umbrella is still running on attempt 1.
  jobs
    .sql("UPDATE applications SET attempt = 3, state = 'failed' WHERE id = ?")
    .run(initech!.id);
  jobs
    .sql("UPDATE applications SET state = 'running' WHERE id = ?")
    .run(umbrella!.id);

  const result = applications.needsYou.skip({
    taskIds: [orphanAfterSkip.id, liveShared.id],
  });
  // Globex (attempt 1) is skipped and orphanAfterSkip closes because Acme's
  // link is only from superseded attempt 1. Umbrella (attempt 1, running) is
  // kept, so liveShared stays open.
  expect(result).toMatchObject({ skipped: 1, closedItems: 1, kept: 1 });
  expect(state(jobs, globex!.id)).toEqual({
    state: "stopped",
    disposition: "skipped",
  });
  expect(state(jobs, acme!.id)).toEqual({ state: "running", disposition: null });
  expect(state(jobs, initech!.id)).toEqual({
    state: "failed",
    disposition: null,
  });
  expect(state(jobs, umbrella!.id)).toEqual({
    state: "running",
    disposition: null,
  });
  expect(
    jobs
      .sql("SELECT resolved_at IS NOT NULL AS resolved FROM needs_you WHERE id = ?")
      .get(orphanAfterSkip.id),
  ).toEqual({ resolved: 1 });
  expect(
    jobs
      .sql("SELECT resolved_at IS NOT NULL AS resolved FROM needs_you WHERE id = ?")
      .get(liveShared.id),
  ).toEqual({ resolved: 0 });
});

it("undo leaves an application that moved on since the skip, and does not tie it back to the item", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme] = running(store, ["Acme"]);
  const captcha = ask(applications, acme!, {
    kind: "captcha",
    key: "captcha",
    prompt: "Solve the CAPTCHA",
    scope: { siteOrigin: "https://acme.example.test" },
  });
  const result = applications.needsYou.skip({ taskIds: [captcha.id] });
  // The person retried it from Applications meanwhile.
  jobs
    .sql(
      "UPDATE applications SET state = 'queued', disposition = NULL, error = NULL WHERE id = ?",
    )
    .run(acme!.id);
  const undone = applications.needsYou.undoBulk({ undoId: result.undoId! });
  expect(undone.skipped).toBeGreaterThan(0);
  expect(state(jobs, acme!.id).state).toBe("queued");
  expect(
    jobs
      .sql("SELECT count(*) AS n FROM application_needs_you WHERE task_id = ?")
      .get(captcha.id),
  ).toEqual({ n: 0 });
  expect(applications.needsYou.counts().captcha).toBe(0);
});

it("an answer never puts a closed posting back in the queue", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme, globex] = running(store, ["Acme", "Globex"]);
  const one = ask(applications, acme!, {
    key: "notice",
    factKey: "notice_period",
  });
  ask(applications, globex!, { key: "notice-2", factKey: "notice_period" });
  jobs
    .sql("UPDATE applications SET posting_closed = 1 WHERE id = ?")
    .run(acme!.id);
  const result = applications.needsYou.answerGroup({
    taskIds: [one.id],
    answer: "One month",
    answerScope: "global",
  });
  expect(result).toMatchObject({ resolved: 2, queued: 1 });
  expect(state(jobs, acme!.id).state).toBe("needs_you");
  expect(state(jobs, globex!.id).state).toBe("queued");
});

it("openQuestions exposes fact links and country, keeps sameAsTaskId isolated across countries, and wakes direct sameAsTaskId links for recheck without transitive auto-resolution", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme, globex, initech, umbrella] = running(store, [
    "Acme",
    "Globex",
    "Initech",
    "Umbrella",
  ]);
  const germany = ask(applications, acme!, {
    key: "work-auth-de",
    prompt: "Are you allowed to work here?",
    input: "boolean",
    answerScope: "global",
    factKey: "work_authorization",
    scope: { country: "DE", siteOrigin: "https://acme.example.test" },
    askReason: eligibility("DE", "a"),
  });
  const britain = ask(applications, globex!, {
    key: "work-auth-gb",
    prompt: "Are you eligible to work here?",
    input: "boolean",
    answerScope: "global",
    factKey: "work_authorization",
    sameAsTaskId: germany.id,
    scope: { country: "GB", siteOrigin: "https://globex.example.test" },
    askReason: eligibility("GB", "b"),
  });
  const noticeLead = ask(applications, initech!, {
    key: "notice-initech",
    prompt: "What is your notice period?",
    input: "text",
    answerScope: "global",
    profileTarget: "applicationFacts.noticePeriod",
    factKey: "notice_period",
    scope: { siteOrigin: "https://initech.example.test" },
  });
  const noticeSiblingA = ask(applications, umbrella!, {
    key: "notice-umbrella-a",
    prompt: "How soon can you join?",
    input: "text",
    sameAsTaskId: noticeLead.id,
    scope: { siteOrigin: "https://umbrella.example.test" },
  });
  const [fifth] = running(store, ["Hooli"]);
  const noticeSiblingB = ask(applications, fifth!, {
    key: "notice-hooli-b",
    prompt: "Earliest possible start notice?",
    input: "text",
    sameAsTaskId: noticeLead.id,
    scope: { siteOrigin: "https://hooli.example.test" },
  });

  // openQuestions surfaces structured links & effective country for the apply model.
  const openList = applications.needsYou.openQuestions();
  expect(openList.find((q) => q.id === germany.id)).toMatchObject({
    id: germany.id,
    country: "DE",
    answerScope: "global",
    factKey: "work_authorization",
  });
  expect(openList.find((q) => q.id === noticeLead.id)).toMatchObject({
    id: noticeLead.id,
    answerScope: "global",
    profileTarget: "applicationFacts.noticePeriod",
    factKey: "notice_period",
  });
  expect(openList.find((q) => q.id === noticeSiblingA.id)).toMatchObject({
    id: noticeSiblingA.id,
    sameAsTaskId: noticeLead.id,
  });
  expect(openList.find((q) => q.id === noticeSiblingB.id)).toMatchObject({
    id: noticeSiblingB.id,
    sameAsTaskId: noticeLead.id,
  });

  // triage() NEVER merges DE and GB even if sameAsTaskId pointed across countries.
  const triage = applications.needsYou.triage();
  const deGroup = triage.answerOnce.find((g) => g.taskIds.includes(germany.id));
  const gbGroup = triage.answerOnce.find((g) => g.taskIds.includes(britain.id));
  expect(deGroup?.taskIds).toEqual([germany.id]);
  expect(gbGroup?.taskIds).toEqual([britain.id]);

  // Keep one dated answer so edits cannot leave a stale Profile duplicate.
  applications.needsYou.answerGroup({
    taskIds: [germany.id],
    answer: "Yes",
    answerScope: "global",
  });
  expect(
    createProfileStore(jobs).read().applicationFacts?.standingFacts,
  ).toEqual([]);
  expect(state(jobs, globex!.id).state).toBe("needs_you");

  // sameAsTaskId does NOT transitively auto-resolve separate tasks without a
  // shared fact_key: answering noticeSiblingA resolves only noticeSiblingA,
  // records one answer under its own prompt, wakes its direct 1-hop target
  // (noticeLead) for recheck, and leaves 2-hop noticeSiblingB for model review.
  const answeredNotice = applications.needsYou.answerGroup({
    taskIds: [noticeSiblingA.id],
    answer: "One month",
    answerScope: "global",
  });
  expect(answeredNotice).toMatchObject({
    resolved: 1,
    queued: 1,
    rechecking: 1,
    savedToProfile: true,
  });
  expect(state(jobs, umbrella!.id).state).toBe("queued");
  expect(state(jobs, initech!.id).state).toBe("needs_you");
  expect(state(jobs, fifth!.id).state).toBe("needs_you");
  expect(
    (
      jobs
        .sql("SELECT answer_recheck_at FROM applications WHERE id = ?")
        .get(initech!.id) as { answer_recheck_at: number | null }
    ).answer_recheck_at,
  ).toBeTypeOf("number");
  expect(
    jobs
      .sql("SELECT answer_recheck_at FROM applications WHERE id = ?")
      .get(fifth!.id),
  ).toEqual({ answer_recheck_at: null });
  const saved = readSavedApplicationAnswers(jobs);
  expect(
    saved.some(
      (entry) =>
        entry.question === "How soon can you join?" &&
        entry.answer === "One month" &&
        entry.context?.scope === "global",
    ),
  ).toBe(true);
  expect(
    saved.some((entry) => entry.question === "Earliest possible start notice?"),
  ).toBe(false);
  expect(
    saved.some(
      (entry) =>
        entry.answer === "Yes" &&
        entry.context?.country === "DE" &&
        entry.context?.scope === "global",
    ),
  ).toBe(true);
});

it("isolates job-conditional and country-less eligibility, blocks cross-country existingQuestionId/consolidation, preserves multi-origin same-country answers, and safely handles mixed-input targets, decimal numbers, cycles, and undo", () => {
  const store = open();
  const { jobs, applications } = store;
  const [dePartTime, deFullTime, deEmployerA, deEmployerB, regionEu, gbApp] =
    running(store, [
      "PartTime DE",
      "FullTime DE",
      "Berlin A",
      "Berlin B",
      "EU Remote Co",
      "London Co",
    ]);

  // 1. Job-conditional eligibility (jobId !== null) never merges with country-wide DE
  //    or another conditional DE job, and never writes to global standingFacts.
  const condA = ask(applications, dePartTime!, {
    key: "cond-de-1",
    prompt: "Are you authorized to work here?",
    input: "boolean",
    factKey: "work_authorization",
    scope: { country: "DE", siteOrigin: "https://parttime.example.test" },
    askReason: {
      kind: "no_source",
      detail: "Conditional permit.",
      eligibilityContext: {
        kind: "work_authorization",
        country: "DE",
        fingerprint: "1".repeat(64),
        jobId: dePartTime!.jobId,
      },
    },
  });
  const condB = ask(applications, deFullTime!, {
    key: "cond-de-2",
    prompt: "Are you authorized to work here?",
    input: "boolean",
    factKey: "work_authorization",
    sameAsTaskId: condA.id,
    scope: { country: "DE", siteOrigin: "https://fulltime.example.test" },
    askReason: {
      kind: "no_source",
      detail: "Conditional permit.",
      eligibilityContext: {
        kind: "work_authorization",
        country: "DE",
        fingerprint: "2".repeat(64),
        jobId: deFullTime!.jobId,
      },
    },
  });
  // Country-less eligibility (country: null) also stays out of global standingFacts.
  const regionTask = ask(applications, regionEu!, {
    key: "region-eu",
    prompt: "Are you authorized to work here?",
    input: "boolean",
    factKey: "work_authorization",
    scope: { siteOrigin: "https://eu-remote.example.test" },
    askReason: {
      kind: "no_source",
      detail: "Regional permit.",
      eligibilityContext: {
        kind: "work_authorization",
        country: null,
        fingerprint: "3".repeat(64),
        jobId: null,
      },
    },
  });
  // Two distinct employers in the same country (DE) sharing the same answer_key:
  // both origins' form_answers rows must be written when answered together.
  const deA = ask(applications, deEmployerA!, {
    key: "shared-de-auth",
    prompt: "Are you authorized to work in Germany?",
    input: "boolean",
    factKey: "work_authorization",
    scope: { country: "DE", siteOrigin: "https://berlin-a.example.test" },
    askReason: eligibility("DE", "d"),
  });
  const deB = ask(applications, deEmployerB!, {
    key: "shared-de-auth",
    prompt: "Are you authorized to work in Germany?",
    input: "boolean",
    factKey: "work_authorization",
    scope: { country: "DE", siteOrigin: "https://berlin-b.example.test" },
    askReason: eligibility("DE", "d"),
  });
  // Cross-country existingQuestionId degrades cleanly to its own GB task instead of
  // binding UK onto Germany's row or overwriting DE's askReason.
  const gbRequested = applications.needsYou.request(
    {
      applicationId: gbApp!.id,
      attempt: gbApp!.attempt,
      fieldKey: "auth-gb",
      kind: "question",
      key: "gb-auth",
      scope: { country: "GB", siteOrigin: "https://london.example.test" },
      prompt: "Are you authorized to work in the UK?",
      input: "boolean",
      options: [],
      existingQuestionId: deA.id,
      consolidateQuestionIds: [deB.id],
      askReason: eligibility("GB", "e"),
    },
    { reuseAnswers: false, degradeOnConflict: true },
  );
  expect(gbRequested.status).toBe("needs_you");
  if (gbRequested.status !== "needs_you") throw new Error("Expected task");
  expect(gbRequested.task.id).not.toBe(deA.id);
  expect(gbRequested.task.scope.country).toBe("GB");
  expect(
    applications.needsYou.details(deA.id)?.task.askReason?.eligibilityContext
      ?.country,
  ).toBe("DE");

  const triageBefore = applications.needsYou.triage();
  // condA, condB, regionTask, gbTask are each isolated; deA + deB group together.
  expect(
    triageBefore.answerOnce.find((g) => g.taskIds.includes(condA.id))?.taskIds,
  ).toEqual([condA.id]);
  expect(
    triageBefore.answerOnce.find((g) => g.taskIds.includes(condB.id))?.taskIds,
  ).toEqual([condB.id]);
  expect(
    triageBefore.answerOnce.find((g) => g.taskIds.includes(deA.id))?.taskIds,
  ).toEqual([deA.id, deB.id]);

  // Answering conditional or country-less eligibility does not pollute global standingFacts.
  const condAnswered = applications.needsYou.answerGroup({
    taskIds: [condA.id],
    answer: "Yes",
    answerScope: "global",
  });
  expect(condAnswered).toMatchObject({ resolved: 1, savedToProfile: false });
  expect(state(jobs, deFullTime!.id).state).toBe("needs_you");
  const regionAnswered = applications.needsYou.answerGroup({
    taskIds: [regionTask.id],
    answer: "Yes",
    answerScope: "global",
  });
  expect(regionAnswered).toMatchObject({ resolved: 1, savedToProfile: false });
  expect(
    createProfileStore(jobs).read().applicationFacts?.standingFacts,
  ).toEqual([]);

  expect(readSavedApplicationAnswers(jobs)).toEqual([]);
  expect(applications.needsYou.answeredFields(dePartTime!.id)).toContainEqual(
    expect.objectContaining({
      answer: "Yes",
      eligibilityKind: "work_authorization",
    }),
  );

  // Both Berlin origins share one editable, dated answer within Germany.
  const deAnswered = applications.needsYou.answerGroup({
    taskIds: [deA.id, deB.id],
    answer: "Yes",
    answerScope: "global",
    profileTarget: null,
  });
  expect(deAnswered).toMatchObject({ resolved: 2, queued: 2 });
  const deOrigins = (
    jobs
      .sql(
        "SELECT site_origin FROM form_answers WHERE answer_key = 'shared-de-auth' AND country = 'DE' ORDER BY site_origin",
      )
      .all() as Array<{ site_origin: string }>
  ).map((row) => row.site_origin);
  expect(deOrigins).toEqual([""]);

  // 2. Mixed-input group: triage() skips incompatible number profileTarget on a text lead
  //    and picks the fitting text target; decimal number answer falls back to standingFacts.
  const [mixA, mixB, mixC, decApp, cycA, cycB] = running(store, [
    "Mix A",
    "Mix B",
    "Mix C",
    "Decimal Co",
    "Cycle A",
    "Cycle B",
  ]);
  const textLead = ask(applications, mixA!, {
    key: "mix-1",
    prompt: "Notice period?",
    input: "text",
    factKey: "mix_notice",
  });
  ask(applications, mixB!, {
    key: "mix-2",
    prompt: "Notice period in days?",
    input: "number",
    factKey: "mix_notice",
    profileTarget: "workEligibility.noticePeriodDays",
  });
  ask(applications, mixC!, {
    key: "mix-3",
    prompt: "What is your notice period?",
    input: "text",
    factKey: "mix_notice",
    profileTarget: "applicationFacts.noticePeriod",
  });
  const mixGroup = applications.needsYou
    .triage()
    .answerOnce.find((g) => g.taskIds.includes(textLead.id));
  expect(mixGroup?.profileTarget).toBe("applicationFacts.noticePeriod");

  const decimalYears = ask(applications, decApp!, {
    key: "decimal-years",
    prompt: "Years of TypeScript experience?",
    input: "number",
    profileTarget: "yearsExperience",
  });
  const decResult = applications.needsYou.answerGroup({
    taskIds: [decimalYears.id],
    answer: "3.5",
    answerScope: "global",
  });
  expect(decResult).toMatchObject({
    resolved: 1,
    queued: 1,
    savedToProfile: true,
  });
  expect(createProfileStore(jobs).read().yearsExperience).toBeNull();
  expect(
    createProfileStore(jobs).read().applicationFacts?.standingFacts,
  ).toContain("Years of TypeScript experience?: 3.5");

  // 3. Cyclic same_as_task_id (A -> B -> A) terminates cleanly: A resolves,
  //    B wakes for recheck without auto-resolving, and undo restores both.
  const taskCycleA = ask(applications, cycA!, {
    key: "cyc-a",
    prompt: "Preferred work timezone?",
    input: "text",
  });
  const taskCycleB = ask(applications, cycB!, {
    key: "cyc-b",
    prompt: "What timezone do you overlap with?",
    input: "text",
    sameAsTaskId: taskCycleA.id,
  });
  jobs
    .sql("UPDATE needs_you SET same_as_task_id = ? WHERE id = ?")
    .run(taskCycleB.id, taskCycleA.id);
  const cycAnswered = applications.needsYou.answerGroup({
    taskIds: [taskCycleA.id],
    answer: "CET",
    answerScope: "global",
  });
  expect(cycAnswered).toMatchObject({ resolved: 1, queued: 1, rechecking: 1 });
  expect(applications.needsYou.details(taskCycleB.id)).not.toBeNull();
  expect(cycAnswered.undoId).not.toBeNull();
  const undone = applications.needsYou.undoBulk({
    undoId: cycAnswered.undoId!,
  });
  expect(undone.changed).toBeGreaterThan(0);
  expect(applications.needsYou.details(taskCycleA.id)).not.toBeNull();
  expect(applications.needsYou.details(taskCycleB.id)).not.toBeNull();
  expect(
    jobs
      .sql("SELECT answer_recheck_at FROM applications WHERE id = ?")
      .get(cycB!.id),
  ).toEqual({ answer_recheck_at: null });
});

it("counts Needs you in Workbench cards and held-up applications, matching the cards across park, drafts, answers and restart", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-needs-cards-"));
  folders.push(folder);
  const file = path.join(folder, "jobs.sqlite");
  const store = open(file);
  const { jobs, applications } = store;
  // The live six-job run: one language question two forms ask, two office
  // questions the model linked to one fact, and two prior-employment Yes/No
  // questions, each for its own employer.
  const [a, b, c, d, rosa, meadow] = running(store, [
    "Acme",
    "Globex",
    "Initech",
    "Umbrella",
    "Rosa",
    "Meadow",
  ]);
  for (const app of [a!, b!])
    ask(applications, app, {
      key: "portuguese",
      prompt: "Do you speak Portuguese at B2 level or above?",
      input: "boolean",
    });
  const office = [
    ask(applications, c!, {
      key: "office-c",
      prompt: "Can you work from our Lisbon office three days a week?",
      input: "boolean",
      factKey: "lisbon_office",
    }),
    ask(applications, d!, {
      key: "office-d",
      prompt: "Are you able to work on-site in Lisbon?",
      input: "boolean",
      factKey: "lisbon_office",
    }),
  ];
  const employers = [rosa!, meadow!].map((app, i) =>
    ask(applications, app, {
      key: `prior-${i}`,
      prompt: `Have you previously worked at ${i ? "Meadow" : "Rosa"}?`,
      input: "boolean",
      answerScope: "employer",
    }),
  );
  const memory = applications.needsYou;
  const home = () => createHomeStore(jobs).summary({ utcOffsetMinutes: 0 });
  const shown = () => {
    const triage = memory.triage();
    return {
      cards:
        triage.answerOnce.length +
        triage.onPage.reduce((sum, group) => sum + group.items.length, 0) +
        triage.writeUpload.length,
      blocked: new Set(
        [
          ...triage.answerOnce,
          ...triage.onPage.flatMap((group) => group.items),
          ...triage.writeUpload,
        ].flatMap((unit) => unit.applications.map((role) => role.id)),
      ).size,
    };
  };

  // Every raw item stays; the person sees four cards holding up six jobs.
  expect(memory.counts()).toMatchObject({ question: 5, cards: 4, blocked: 6 });
  expect(shown()).toEqual({ cards: 4, blocked: 6 });
  expect(home().needsYou.questions).toBe(4);
  expect(memory.triage().writeUpload.map((item) => item.task.input)).toEqual([
    "boolean",
    "boolean",
  ]);

  // Two drafts on the linked office questions are two editors, two cards.
  for (const task of office)
    memory.saveDraft({
      id: task.id,
      answer: "Yes",
      revision: 0,
      remember: false,
    });
  expect(memory.counts()).toMatchObject({ cards: 5, blocked: 6 });
  expect(shown()).toEqual({ cards: 5, blocked: 6 });
  for (const task of office)
    memory.saveDraft({ id: task.id, answer: "", revision: 1, remember: false });
  expect(memory.counts().cards).toBe(4);

  // A parked card holds nothing up and is not counted.
  const parked = memory.park({ taskIds: [employers[1]!.id], parked: true });
  expect(memory.counts()).toMatchObject({
    question: 5,
    parked: 1,
    cards: 3,
    blocked: 5,
  });
  expect(shown()).toEqual({ cards: 3, blocked: 5 });
  expect(home().needsYou.questions).toBe(3);
  memory.undoBulk({ undoId: parked.undoId! });

  // Answering Rosa's question takes its card and its job off both counts.
  memory.answerGroup({
    taskIds: [employers[0]!.id],
    answer: "Yes",
    answerScope: "employer",
    applicationIds: [rosa!.id],
  });
  expect(memory.counts()).toMatchObject({ question: 4, cards: 3, blocked: 5 });
  expect(shown()).toEqual({ cards: 3, blocked: 5 });

  // The same numbers come back after a restart.
  jobs.close();
  const reopened = open(file).applications.needsYou;
  expect(reopened.counts()).toMatchObject({
    question: 4,
    cards: 3,
    blocked: 5,
  });
});

it("keeps the history of answers with the same key separate by site", () => {
  const store = open();
  const { applications, jobs } = store;
  const roles = running(store, ["Acme", "Globex"]);
  const tasks = roles.map((app, i) =>
    ask(applications, app, {
      key: "referred",
      scope: { siteOrigin: i ? "https://globex.example.test" : "https://acme.example.test" },
      prompt: "Has an employee here referred you?",
      input: "boolean",
      options: ["Yes", "No"],
    }),
  );
  tasks.forEach((task, i) =>
    applications.needsYou.answer({
      id: task.id,
      answer: i ? "No" : "Yes",
      remember: true,
    }),
  );
  const memory = readSavedApplicationAnswers(jobs);
  expect(memory.map((answer) => answer.context?.askedBy?.map((item) => item.company)))
    .toEqual([["Acme"], ["Globex"]]);
});

it("preserves the full question history when six employers share one fact", () => {
  const store = open();
  const roles = running(store, ["Oak", "Ash", "Elm", "Pine", "Birch", "Beech"]);
  const questions = roles.map((app) => ask(store.applications, app));
  store.applications.needsYou.answerGroup({
    taskIds: [questions[0]!.id], answer: "Two weeks",
    answerScope: "global", profileTarget: null,
  });
  expect(readSavedApplicationAnswers(store.jobs)[0]?.context?.askedBy).toHaveLength(6);
});

it("keeps employer-named open questions isolated from unrelated employers and generalizes shared cards without employer-name bleed", () => {
  const store = open();
  const { applications, jobs } = store;
  const [beApp1, beApp2, intuitionApp] = running(store, [
    "BE Associates",
    "BE Associates",
    "Intuition Machines",
  ]);

  // 1. Separate tasks sharing factKey / sameAsTaskId where one prompt explicitly
  // names "BE Associates" must NOT merge onto unrelated "Intuition Machines",
  // while two roles at "BE Associates" still group cleanly together.
  const beTask1 = ask(applications, beApp1!, {
    key: "python_years_be_1",
    prompt:
      "How many years of Python experience should BE Associates see? Your record lists Python only as a skill, with no role or project giving dates.",
    factKey: "python_years",
  });
  const beTask2 = ask(applications, beApp2!, {
    key: "python_years_be_2",
    prompt: "How many years of Python experience should BE Associates see?",
    factKey: "python_years",
  });
  const intuitionTask = ask(applications, intuitionApp!, {
    key: "python_years_im",
    prompt: "How many years of Python experience do you have?",
    factKey: "python_years",
    sameAsTaskId: beTask1.id,
  });

  const triagedSeparate = applications.needsYou.triage();
  const allSeparatePrompts = [
    ...triagedSeparate.answerOnce.map((g) => ({
      taskIds: g.taskIds,
      companies: g.companies,
      prompt: g.lead.prompt,
      suggestedScope: g.suggestedScope,
    })),
    ...triagedSeparate.writeUpload.map((item) => ({
      taskIds: [item.task.id],
      companies: item.companies,
      prompt: item.task.prompt,
      suggestedScope: "employer" as const,
    })),
  ];
  const beCard = allSeparatePrompts.find((c) => c.taskIds.includes(beTask1.id));
  const imCard = allSeparatePrompts.find((c) =>
    c.taskIds.includes(intuitionTask.id),
  );
  expect(beCard).toBeDefined();
  expect(imCard).toBeDefined();
  expect(beCard?.taskIds).toEqual([beTask1.id, beTask2.id]);
  expect(beCard?.companies).toEqual(["BE Associates"]);
  expect(beCard?.suggestedScope).toBe("employer");
  expect(imCard?.taskIds).toEqual([intuitionTask.id]);
  expect(imCard?.companies).toEqual(["Intuition Machines"]);
  expect(imCard?.prompt).not.toContain("BE Associates");
  expect(applications.needsYou.counts()).toMatchObject({ cards: 2 });

  // Globally answering Intuition Machines' Python card must NOT resolve BE Associates' employer-named card.
  applications.needsYou.answerGroup({
    taskIds: [intuitionTask.id],
    answer: "4",
    answerScope: "global",
  });
  const afterImAnswer = applications.needsYou.triage();
  expect(
    afterImAnswer.answerOnce.some((g) => g.taskIds.includes(beTask1.id)),
  ).toBe(true);

  // 2. If an unrelated employer IS directly linked to an existing employer-named
  // task (e.g. via existingQuestionId), triage/waitingQuestions/Profile facts
  // must NEVER leak "BE Associates" onto "Intuition Machines".
  const [imSharedApp, imNoFallbackApp] = running(store, [
    "Intuition Machines",
    "Intuition Machines",
  ]);
  ask(applications, imSharedApp!, {
    key: "python_years_im_shared",
    prompt: "How many years of solid Python experience do you have?",
    existingQuestionId: beTask1.id,
  });
  const triagedShared = applications.needsYou.triage();
  const sharedCard = triagedShared.answerOnce.find((g) =>
    g.taskIds.includes(beTask1.id),
  );
  expect(sharedCard).toBeDefined();
  expect(sharedCard?.companies).toEqual(["BE Associates", "Intuition Machines"]);
  expect(sharedCard?.lead.prompt).not.toContain("BE Associates");
  expect(sharedCard?.lead.prompt).toBe(
    "How many years of solid Python experience do you have?",
  );

  // Even without a clean field_prompt fallback (when another company was linked
  // directly onto a task whose prompt names "BE Associates"), waitingQuestions
  // and global Profile saving generalize "BE Associates" cleanly.
  jobs
    .sql(
      `INSERT INTO application_needs_you (application_id, attempt, field_key, task_id, question_context_json)
       VALUES (?, ?, 'python_direct', ?, NULL)`,
    )
    .run(imNoFallbackApp!.id, imNoFallbackApp!.attempt, beTask2.id);
  jobs
    .sql("UPDATE applications SET state = 'needs_you' WHERE id = ?")
    .run(imNoFallbackApp!.id);
  const waitingForIm = applications.needsYou
    .waitingQuestions([beTask2.id])
    .filter((q) => q.company === "Intuition Machines");
  expect(waitingForIm).toHaveLength(1);
  expect(waitingForIm[0]!.prompt).not.toContain("BE Associates");
  expect(waitingForIm[0]!.prompt).toContain("this employer");

  applications.needsYou.answerGroup({
    taskIds: [beTask2.id],
    answer: "4",
    answerScope: "global",
  });
  const standingFacts =
    createProfileStore(jobs).read().applicationFacts?.standingFacts ?? [];
  expect(standingFacts.some((line) => line.includes("BE Associates"))).toBe(
    false,
  );
  const savedAnswers = applications.needsYou.listAnswers().rows;
  expect(
    savedAnswers.some(
      (a) =>
        a.prompt.includes("BE Associates") || a.label.includes("BE Associates"),
    ),
  ).toBe(false);
});

it("shows currency-mixed same_as_task_id links on one card while keeping each currency's answer and provenance separate across preview, bulk, single save, recheck, and undo", () => {
  const store = open();
  const { jobs, applications } = store;
  const memory = applications.needsYou;
  const [eurApp, eurBandApp, inrApp, directInrApp] = running(store, [
    "EuroCo",
    "BandCo",
    "RupeeCo",
    "DirectRupeeCo",
  ]);

  const eurPrompt = "What is your expected annual gross salary (EUR)?";
  const inrPrompt = "What is your Expected CTC (in INR lacs per annum)?";
  const eurText = ask(applications, eurApp!, {
    key: "salary_eur",
    prompt: eurPrompt,
    input: "text",
    answerScope: "global",
    factKey: "salary_expectation_eur_annual_gross",
    scope: { siteOrigin: "https://euroco.example.test" },
  });
  const eurChoice = ask(applications, eurBandApp!, {
    key: "salary_eur_band",
    prompt: "Expected annual gross salary (EUR)",
    input: "choice",
    options: ["€60k-€80k", "€80k-€100k"],
    answerScope: "global",
    factKey: "salary_expectation_eur_annual_gross",
    sameAsTaskId: eurText.id,
    scope: { siteOrigin: "https://bandco.example.test" },
  });
  // Transitive 2-hop chain: EUR text <- EUR choice <- INR text.
  const inrChained = ask(applications, inrApp!, {
    key: "expected_ctc_inr",
    prompt: inrPrompt,
    input: "text",
    answerScope: "global",
    factKey: "expected_ctc_inr_lacs_per_annum",
    sameAsTaskId: eurChoice.id,
    scope: { siteOrigin: "https://rupeeco.example.test" },
  });
  // Direct 1-hop same_as_task_id across different currency/fact_key.
  const inrDirect = ask(applications, directInrApp!, {
    key: "expected_ctc_inr_direct",
    prompt: "Expected CTC in INR lakhs per year?",
    input: "text",
    answerScope: "global",
    factKey: "expected_ctc_inr_lacs_per_annum",
    sameAsTaskId: eurText.id,
    scope: { siteOrigin: "https://directrupeeco.example.test" },
  });

  // The asking models linked every question here to the EUR one, so the
  // person sees one card. Fact keys are written separately and never undo
  // an explicit link. Only the EUR text form takes the answer directly; the
  // band and both INR forms read it on recheck and fit it to their own terms.
  const triageBefore = memory.triage();
  expect(triageBefore.answerOnce).toMatchObject([
    {
      taskIds: [eurText.id, eurChoice.id, inrChained.id, inrDirect.id],
      unlocks: 1,
      linkedRechecks: 3,
    },
  ]);
  expect(memory.counts()).toMatchObject({ question: 4, cards: 1, blocked: 4 });

  // Preview agrees with grouping: answering EUR text will NOT auto-answer EUR choice or INR text.
  expect(
    memory.previewAnswerReuse({
      taskIds: [eurText.id],
      answer: "90000",
      answerScope: "global",
    }),
  ).toEqual([]);
  expect(
    memory.previewAnswerReuse({
      taskIds: [eurChoice.id],
      answer: "€80k-€100k",
      answerScope: "global",
    }),
  ).toEqual([]);

  // Bulk global answer on EUR text resolves ONLY EUR text, saves ONE truthful
  // EUR row, wakes direct 1-hop links (EUR choice + direct INR) for recheck,
  // and leaves 2-hop chained INR open for factsRecheck without fabricating an INR answer.
  const saved = memory.answerGroup({
    taskIds: [eurText.id],
    answer: "90000",
    answerScope: "global",
  });
  expect(saved).toMatchObject({
    resolved: 1,
    queued: 1,
    leftOpen: [],
    rechecking: 2,
    savedToProfile: true,
    recipients: [{ id: eurApp!.id }],
  });
  expect(state(jobs, eurApp!.id).state).toBe("queued");
  expect(state(jobs, eurBandApp!.id).state).toBe("needs_you");
  expect(state(jobs, inrApp!.id).state).toBe("needs_you");
  expect(state(jobs, directInrApp!.id).state).toBe("needs_you");

  // Provenance: only EUR question is in form_answers and standingFacts.
  expect(
    jobs
      .sql("SELECT answer_key, site_origin, prompt, input, answer FROM form_answers")
      .all(),
  ).toEqual([
    {
      answer_key: "salary_eur",
      site_origin: "",
      prompt: eurPrompt,
      input: "text",
      answer: "90000",
    },
  ]);
  expect(createProfileStore(jobs).read().applicationFacts?.standingFacts).toEqual([
    `${eurPrompt}: 90000`,
  ]);
  // Neither INR app has a fabricated answeredField; both still have open INR questions.
  expect(memory.answeredFields(inrApp!.id)).toEqual([]);
  expect(memory.answeredFields(directInrApp!.id)).toEqual([]);
  expect(memory.openFactQuestions(inrApp!.id)[0]?.task.id).toBe(inrChained.id);
  expect(memory.openFactQuestions(directInrApp!.id)[0]?.task.id).toBe(inrDirect.id);

  // Direct 1-hop links (EUR choice and direct INR) are marked for immediate recheck,
  // while 2-hop chained INR is reviewed through factsRecheck with the EUR answer as supplied.
  expect(
    (
      jobs
        .sql("SELECT answer_recheck_at FROM applications WHERE id = ?")
        .get(eurBandApp!.id) as { answer_recheck_at: number | null }
    ).answer_recheck_at,
  ).toBeTypeOf("number");
  expect(
    (
      jobs
        .sql("SELECT answer_recheck_at FROM applications WHERE id = ?")
        .get(directInrApp!.id) as { answer_recheck_at: number | null }
    ).answer_recheck_at,
  ).toBeTypeOf("number");
  expect(
    jobs
      .sql("SELECT answer_recheck_at FROM applications WHERE id = ?")
      .get(inrApp!.id),
  ).toEqual({ answer_recheck_at: null });
  const review = applications.factsRecheck.review(Date.now() + 60_000)!;
  expect(review.applications.map((form) => form.applicationId)).toEqual([
    inrApp!.id,
  ]);
  expect(review.changes[review.applications[0]!.changesSince]).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        fact: "savedAnswers",
        added: [
          expect.objectContaining({
            question: eurPrompt,
            answer: "90000",
            usedOn: "every site",
          }),
        ],
      }),
    ]),
  );

  // Undo restores the EUR question, clears rechecks, and removes the saved answer & standing fact.
  expect(memory.undoBulk({ undoId: saved.undoId! }).skipped).toBe(0);
  expect(state(jobs, eurApp!.id).state).toBe("needs_you");
  expect(
    jobs
      .sql("SELECT answer_recheck_at FROM applications WHERE id IN (?, ?, ?)")
      .all(eurBandApp!.id, inrApp!.id, directInrApp!.id),
  ).toEqual([
    { answer_recheck_at: null },
    { answer_recheck_at: null },
    { answer_recheck_at: null },
  ]);
  expect(jobs.sql("SELECT * FROM form_answers").all()).toEqual([]);
  expect(createProfileStore(jobs).read().applicationFacts?.standingFacts).toEqual([]);
  expect(memory.counts()).toMatchObject({ question: 4, cards: 1, blocked: 4 });

  // Answering the EUR choice card globally never jams a choice band into text cards either.
  const choiceSaved = memory.answerGroup({
    taskIds: [eurChoice.id],
    answer: "€80k-€100k",
    answerScope: "global",
    profileTarget: null,
  });
  expect(choiceSaved).toMatchObject({
    resolved: 1,
    queued: 1,
    leftOpen: [],
    rechecking: 2,
  });
  expect(memory.details(eurText.id)).not.toBeNull();
  expect(memory.details(inrChained.id)).not.toBeNull();
  expect(memory.undoBulk({ undoId: choiceSaved.undoId! }).skipped).toBe(0);

  // Single save / assistant answer_need with global scope agrees identically.
  expect(
    memory.answer({
      id: eurText.id,
      answer: "90000",
      remember: true,
      answerScope: "global",
    }),
  ).toEqual({ resolved: true, queued: 1 });
  expect(memory.details(eurChoice.id)).not.toBeNull();
  expect(memory.details(inrChained.id)).not.toBeNull();
  expect(memory.details(inrDirect.id)).not.toBeNull();
  expect(jobs.sql("SELECT answer_key, prompt, answer FROM form_answers").all()).toEqual([
    { answer_key: "salary_eur", prompt: eurPrompt, answer: "90000" },
  ]);
});

it("uses a scoped answer for recheck even when the linked control accepts the same digits", () => {
  const store = open();
  const [first, second] = running(store, ["Acme", "Globex"]);
  const { applications } = store;
  const years = ask(applications, first!, {
    key: "python-years",
    prompt: "Years using Python?",
    factKey: "python_experience",
    answerScope: "global",
  });
  const rating = ask(applications, second!, {
    key: "python-level",
    prompt: "Rate your proficiency from 1 to 5",
    input: "choice",
    options: ["1", "2", "3", "4", "5"],
    sameAsTaskId: years.id,
    answerScope: "global",
  });
  const memory = applications.needsYou;
  const saved = memory.answerGroup({
    taskIds: [years.id, rating.id],
    applicationIds: [second!.id],
    answerScope: "employer",
    answer: "4",
  });
  expect(saved).toMatchObject({
    resolved: 0,
    rechecking: 1,
    leftOpen: [rating.id],
    recipients: [],
  });
  expect(memory.openFactQuestions(second!.id)[0]?.task.id).toBe(rating.id);
  expect(memory.answeredFields(first!.id)).toEqual([]);
  expect(memory.answeredFields(second!.id)).toMatchObject([{ answer: "4", scoped: true }]);
});

it("keeps different formats and same-key different-scope questions separate without cross-format or key-only auto-resolution", () => {
  const store = open();
  const { jobs, applications } = store;
  const memory = applications.needsYou;
  const [sixPartApp, numberApp, choiceApp, eurKeyApp, inrKeyApp] = running(
    store,
    ["SixPartCo", "NumCo", "ChoiceCo", "SameKeyEurCo", "SameKeyInrCo"],
  );

  // Rails 6-part text vs 1-field number vs 1-field choice sharing the same factKey/sameAsTaskId.
  const railsSixPart = ask(applications, sixPartApp!, {
    key: "rails_6part",
    prompt:
      "Years of experience with Ruby, Rails, PostgreSQL, Redis, Sidekiq, and RSpec?",
    input: "text",
    answerScope: "global",
    factKey: "rails_experience_years",
    scope: { siteOrigin: "https://sixpart.example.test" },
  });
  const railsNumber = ask(applications, numberApp!, {
    key: "rails_years_num",
    prompt: "How many years of Ruby on Rails experience do you have?",
    input: "number",
    answerScope: "global",
    factKey: "rails_experience_years",
    sameAsTaskId: railsSixPart.id,
    scope: { siteOrigin: "https://numco.example.test" },
  });
  const railsChoice = ask(applications, choiceApp!, {
    key: "rails_years_choice",
    prompt: "Ruby on Rails experience",
    input: "choice",
    options: ["1-2 years", "3-5 years", "5+ years"],
    answerScope: "global",
    factKey: "rails_experience_years",
    sameAsTaskId: railsSixPart.id,
    scope: { siteOrigin: "https://choiceco.example.test" },
  });

  // Same answer_key ("salary") on two sites with different fact_keys and askReason.
  const sameKeyEur = ask(applications, eurKeyApp!, {
    key: "salary",
    prompt: "Expected annual gross salary (EUR)",
    input: "text",
    answerScope: "global",
    factKey: "salary_expectation_eur_annual_gross",
    scope: { siteOrigin: "https://samekey-eur.example.test" },
    askReason: { kind: "no_source", detail: "Missing EUR salary expectation." },
  });
  const sameKeyInr = ask(applications, inrKeyApp!, {
    key: "salary",
    prompt: "Expected CTC (INR lacs per annum)",
    input: "text",
    answerScope: "global",
    factKey: "expected_ctc_inr_lacs_per_annum",
    scope: { siteOrigin: "https://samekey-inr.example.test" },
    askReason: { kind: "no_source", detail: "Missing INR CTC expectation." },
  });

  // The three Rails questions share the model's fact key and links: one card,
  // answered once. Same answer_key with different fact keys stays apart.
  const triage = memory.triage();
  expect(triage.answerOnce).toHaveLength(3);
  expect(
    triage.answerOnce.find((g) => g.taskIds.includes(railsSixPart.id))?.taskIds,
  ).toEqual([railsSixPart.id, railsNumber.id, railsChoice.id]);
  expect(memory.counts()).toMatchObject({ question: 5, cards: 3, blocked: 5 });

  // Preview and bulk answer on the 1-field number never resolves the 6-part text or choice card.
  expect(
    memory.previewAnswerReuse({
      taskIds: [railsNumber.id],
      answer: "5",
      answerScope: "global",
    }),
  ).toEqual([]);
  const numSaved = memory.answerGroup({
    taskIds: [railsNumber.id],
    answer: "5",
    answerScope: "global",
    profileTarget: null,
  });
  expect(numSaved).toMatchObject({
    resolved: 1,
    queued: 1,
    leftOpen: [],
    rechecking: 2,
  });
  expect(memory.details(railsSixPart.id)).not.toBeNull();
  expect(memory.details(railsChoice.id)).not.toBeNull();
  expect(memory.answeredFields(sixPartApp!.id)).toEqual([]);
  expect(
    jobs
      .sql("SELECT answer_key, prompt, input, answer FROM form_answers")
      .all(),
  ).toEqual([
    {
      answer_key: "rails_years_num",
      prompt: "How many years of Ruby on Rails experience do you have?",
      input: "number",
      answer: "5",
    },
  ]);
  expect(memory.undoBulk({ undoId: numSaved.undoId! }).skipped).toBe(0);
  expect(memory.details(railsNumber.id)).not.toBeNull();

  // Answering same-key EUR globally writes ONE EUR row; recheckItems on same-key INR
  // wakes INR for model recheck rather than auto-resolving it by key alone.
  memory.answerGroup({
    taskIds: [sameKeyEur.id],
    answer: "90000",
    answerScope: "global",
    profileTarget: null,
  });
  expect(memory.details(sameKeyInr.id)).not.toBeNull();
  expect(memory.answeredFields(inrKeyApp!.id)).toEqual([]);
  // Clear pending recheck to test explicit recheckItems on the Apply-model INR task.
  jobs
    .sql("UPDATE applications SET answer_recheck_at = NULL WHERE id = ?")
    .run(inrKeyApp!.id);
  const rechecked = memory.recheckItems({ taskIds: [sameKeyInr.id] });
  expect(rechecked).toMatchObject({ resolved: 0, queued: 0, rechecking: 1 });
  expect(memory.details(sameKeyInr.id)).not.toBeNull();
  expect(memory.answeredFields(inrKeyApp!.id)).toEqual([]);
});

it("preserves one answer for actual shared facts and explicit user-selected recipients with full agreement across preview, grouping, single save, bulk, assistant, and undo", () => {
  const store = open();
  const { jobs, applications } = store;
  const memory = applications.needsYou;
  const [eurAApp, eurBApp, explicitOtherApp] = running(store, [
    "EuroAlpha",
    "EuroBeta",
    "CustomCo",
  ]);

  const eurA = ask(applications, eurAApp!, {
    key: "eur_a",
    prompt: "Expected annual gross salary in EUR",
    input: "text",
    answerScope: "global",
    factKey: "salary_expectation_eur_annual_gross",
    scope: { siteOrigin: "https://euroalpha.example.test" },
  });
  const eurB = ask(applications, eurBApp!, {
    key: "eur_b",
    prompt: "Desired gross yearly compensation (EUR)",
    input: "text",
    answerScope: "global",
    factKey: "salary_expectation_eur_annual_gross",
    sameAsTaskId: eurA.id,
    scope: { siteOrigin: "https://eurobeta.example.test" },
  });
  const explicitOther = ask(applications, explicitOtherApp!, {
    key: "custom_pay",
    prompt: "Compensation notes",
    input: "text",
    answerScope: "global",
    factKey: "compensation_notes",
    scope: { siteOrigin: "https://customco.example.test" },
  });

  // Actual shared fact (same factKey + same input) groups into ONE card; distinct fact stays separate.
  const triage = memory.triage();
  const sharedCard = triage.answerOnce.find((g) => g.taskIds.includes(eurA.id))!;
  expect(sharedCard.taskIds).toEqual([eurA.id, eurB.id]);
  expect(sharedCard).toMatchObject({ unlocks: 2, waiting: 2 });
  expect(
    triage.answerOnce.find((g) => g.taskIds.includes(explicitOther.id))?.taskIds,
  ).toEqual([explicitOther.id]);

  // Preview matches for both single taskId and full card taskIds.
  expect(
    memory
      .previewAnswerReuse({
        taskIds: [eurA.id],
        answer: "90000",
        answerScope: "global",
      })
      .map((app) => app.id),
  ).toEqual([eurBApp!.id]);
  expect(
    memory
      .previewAnswerReuse({
        taskIds: sharedCard.taskIds,
        answer: "90000",
        answerScope: "global",
      })
      .map((app) => app.id),
  ).toEqual([eurBApp!.id]);

  // Bulk save from single ID resolves both shared-fact tasks, keeps ONE truthful
  // form_answers row under lead (eurA), leaves explicitOther untouched, and undoes cleanly.
  const bulkSaved = memory.answerGroup({
    taskIds: [eurA.id],
    answer: "90000",
    answerScope: "global",
    profileTarget: null,
  });
  expect(bulkSaved).toMatchObject({
    resolved: 2,
    queued: 2,
    leftOpen: [],
    recipients: [{ id: eurAApp!.id }, { id: eurBApp!.id }],
  });
  expect(memory.details(explicitOther.id)).not.toBeNull();
  expect(
    jobs.sql("SELECT answer_key, prompt, answer FROM form_answers").all(),
  ).toEqual([
    {
      answer_key: "eur_a",
      prompt: "Expected annual gross salary in EUR",
      answer: "90000",
    },
  ]);
  expect(memory.undoBulk({ undoId: bulkSaved.undoId! }).skipped).toBe(0);
  expect(memory.details(eurA.id)).not.toBeNull();
  expect(memory.details(eurB.id)).not.toBeNull();
  expect(jobs.sql("SELECT * FROM form_answers").all()).toEqual([]);

  // Explicit user-selected recipients (taskIds including a separate card) are honored
  // in both preview and save, while form_answers still records only the lead question.
  expect(
    memory
      .previewAnswerReuse({
        taskIds: [eurA.id, explicitOther.id],
        answer: "90000 EUR",
        answerScope: "global",
      })
      .map((app) => app.id)
      .sort((a, b) => a - b),
  ).toEqual([eurBApp!.id, explicitOtherApp!.id].sort((a, b) => a - b));
  const explicitSaved = memory.answerGroup({
    taskIds: [eurA.id, explicitOther.id],
    answer: "90000 EUR",
    answerScope: "global",
    profileTarget: null,
  });
  expect(explicitSaved).toMatchObject({
    resolved: 3,
    queued: 3,
    leftOpen: [],
  });
  expect(
    jobs.sql("SELECT answer_key, prompt, answer FROM form_answers").all(),
  ).toEqual([
    {
      answer_key: "eur_a",
      prompt: "Expected annual gross salary in EUR",
      answer: "90000 EUR",
    },
  ]);
  expect(memory.undoBulk({ undoId: explicitSaved.undoId! }).skipped).toBe(0);

  // Single save / assistant answer_need with global scope agrees on actual shared facts.
  expect(
    memory.answer({
      id: eurA.id,
      answer: "90000",
      remember: true,
      answerScope: "global",
    }),
  ).toEqual({ resolved: true, queued: 2 });
  expect(memory.details(eurA.id)).toBeNull();
  expect(memory.details(eurB.id)).toBeNull();
  expect(memory.details(explicitOther.id)).not.toBeNull();
  expect(
    jobs.sql("SELECT answer_key, prompt, answer FROM form_answers").all(),
  ).toEqual([
    {
      answer_key: "eur_a",
      prompt: "Expected annual gross salary in EUR",
      answer: "90000",
    },
  ]);
});

it.each([false, true])(
  "a reviewed answer changes shared facts only when saved for future forms (remember=%s)",
  (remember) => {
    const store = open();
    const { jobs, applications } = store;
    const [role, other] = running(store, ["Alpha", "Beta"]);
    const memory = applications.needsYou;
    const task = ask(applications, role!, {
      key: "expected-pay",
      prompt: "Gross monthly salary expectation in PLN?",
      input: "number",
      answerScope: "global",
      factKey: "expected_monthly_gross_pln",
    });
    ask(applications, other!, { key: "notice" });
    const question = memory.waitingQuestions().find(q => q.taskId === task.id)!;
    const answer = "15000";
    const draft = memory.saveDraft({
      id: task.id, answer, revision: 0, remember: false,
      workbench: { taskIds: [task.id], applicationIds: [role!.id], profileTarget: null },
    });
    const revision = () => (jobs.sql(
      "SELECT revision FROM application_facts_revision WHERE id=1",
    ).get() as { revision: number }).revision;
    const before = revision();
    const result = memory.answerReviewedQuestions({ answers: [{
      question, answer, draftRevision: draft.revision,
      ...(remember ? { saveForFuture: true as const } : {}),
    }] });
    expect(result).toMatchObject({ queued: 1, changed: [] });
    expect(memory.fieldAnswer(role!.id, "expected-pay")?.answer).toBe(answer);
    expect(revision()).toBe(before + Number(remember));
    expect(memory.counts().saved).toBe(Number(remember));
    expect(applications.getApplication(other!.id)?.state).toBe("needs_you");
    expect(memory.undoBulk({ undoId: result.undoId! }).skipped).toBe(0);
    expect(revision()).toBe(before + 2 * Number(remember));
    expect(memory.counts().saved).toBe(0);
  },
);

// Live audit 2026-12-16: the apply model set same_as_task_id on 12 questions
// (e.g. a Python level picker linked to an open Python years question) and
// each still became a separate card, so the person was asked the fact again.
it("shows a question the model linked in another format on the named card, answers the fact once and leaves that form's control to its own model", () => {
  const store = open();
  const { jobs, applications } = store;
  const memory = applications.needsYou;
  const [acme, globex, initech] = running(store, ["Acme", "Globex", "Initech"]);
  const years = ask(applications, acme!, {
    key: "python-years",
    prompt: "How many years have you used Python professionally?",
    answerScope: "global",
    factKey: "python_experience",
    scope: { siteOrigin: "https://acme.example.test" },
  });
  const level = ask(applications, globex!, {
    key: "python-level",
    prompt: "What is your Python expertise level?",
    input: "choice",
    options: ["Basic", "Intermediate", "Advanced", "Expert"],
    answerScope: "global",
    sameAsTaskId: years.id,
    scope: { siteOrigin: "https://globex.example.test" },
  });
  // Another asking model linked the same fact under its own spelling of the
  // fact key. The explicit link still puts it on the named card.
  const elsewhere = ask(applications, initech!, {
    key: "python-tenure",
    prompt: "How long have you worked with Python?",
    answerScope: "global",
    factKey: "years_python_professional",
    sameAsTaskId: years.id,
    scope: { siteOrigin: "https://initech.example.test" },
  });

  const { answerOnce } = memory.triage();
  const card = answerOnce.find((g) => g.taskIds.includes(years.id))!;
  expect(card.taskIds).toEqual([years.id, level.id, elsewhere.id]);
  expect(card).toMatchObject({ waiting: 3, unlocks: 1, linkedRechecks: 2 });
  expect(card.applications.map((role) => role.id).sort()).toEqual(
    [acme!.id, globex!.id, initech!.id].sort(),
  );
  expect(memory.counts()).toMatchObject({ question: 3, cards: 1 });

  const answer = {
    taskIds: card.taskIds,
    answer: "Six years, daily",
    answerScope: "global" as const,
  };
  // Saving never promises the linked forms will continue with this text.
  expect(memory.previewAnswerReuse(answer)).toEqual([]);
  const saved = memory.answerGroup(answer);
  expect(saved).toMatchObject({
    resolved: 1,
    queued: 1,
    leftOpen: [level.id, elsewhere.id],
    recipients: [{ id: acme!.id }],
  });
  expect(saved.rechecking).toBeGreaterThanOrEqual(2);
  expect(state(jobs, acme!.id).state).toBe("queued");
  // The linked forms reread the person's answer; nothing is copied in.
  for (const linked of [globex!, initech!]) {
    expect(state(jobs, linked.id).state).toBe("needs_you");
    expect(
      (
        jobs
          .sql("SELECT answer_recheck_at FROM applications WHERE id = ?")
          .get(linked.id) as { answer_recheck_at: number | null }
      ).answer_recheck_at,
    ).toBeTypeOf("number");
    expect(memory.answeredFields(linked.id)).toEqual([]);
  }
  expect(memory.details(level.id)).not.toBeNull();
  expect(memory.details(elsewhere.id)).not.toBeNull();
  expect(
    jobs.sql("SELECT answer_key, prompt, answer FROM form_answers").all(),
  ).toEqual([
    {
      answer_key: "python-years",
      prompt: "How many years have you used Python professionally?",
      answer: "Six years, daily",
    },
  ]);
  expect(
    readSavedApplicationAnswers(jobs).map((entry) => entry.question),
  ).toEqual(["How many years have you used Python professionally?"]);

  // Undo restores all three questions on one card.
  expect(memory.undoBulk({ undoId: saved.undoId! }).skipped).toBe(0);
  expect(
    memory.triage().answerOnce.find((g) => g.taskIds.includes(years.id))
      ?.taskIds,
  ).toEqual([years.id, level.id, elsewhere.id]);
  for (const linked of [globex!, initech!])
    expect(
      (
        jobs
          .sql("SELECT answer_recheck_at FROM applications WHERE id = ?")
          .get(linked.id) as { answer_recheck_at: number | null }
      ).answer_recheck_at,
    ).toBeNull();
});

it("updates an existing #fact: saved answer in place after the plain-key row is forgotten instead of creating a duplicate", () => {
  const store = open();
  const { jobs, applications } = store;
  const memory = applications.needsYou;
  const [eurApp, usdApp, usdApp2] = running(store, [
    "EuroPay",
    "DollarPay",
    "SecondDollarPay",
  ]);
  const prompt = "What is your expected annual salary?";
  const eurTask = ask(applications, eurApp!, {
    key: "salary",
    prompt,
    answerScope: "global",
    factKey: "salary_eur_gross",
    scope: { siteOrigin: "https://europay.example.test" },
  });
  const usdTask = ask(applications, usdApp!, {
    key: "salary",
    prompt,
    answerScope: "global",
    factKey: "salary_usd_gross",
    scope: { siteOrigin: "https://dollarpay.example.test" },
  });

  // Save EUR at bare "salary", then USD alongside it at "salary#fact:salary_usd_gross".
  memory.answerGroup({
    taskIds: [eurTask.id],
    answer: "90000 EUR",
    answerScope: "global",
    profileTarget: null,
  });
  memory.answerGroup({
    taskIds: [usdTask.id],
    answer: "110000 USD",
    answerScope: "global",
    profileTarget: null,
  });
  const bothRows = jobs
    .sql(
      "SELECT id, answer_key, fact_key, answer FROM form_answers ORDER BY id",
    )
    .all() as Array<{
    id: number;
    answer_key: string;
    fact_key: string | null;
    answer: string;
  }>;
  expect(bothRows).toEqual([
    {
      id: expect.any(Number) as number,
      answer_key: "salary",
      fact_key: "salary_eur_gross",
      answer: "90000 EUR",
    },
    {
      id: expect.any(Number) as number,
      answer_key: "salary#fact:salary_usd_gross",
      fact_key: "salary_usd_gross",
      answer: "110000 USD",
    },
  ]);

  // Provenance stays isolated by fact_key across bare and #fact:-keyed rows.
  const beforeForget = readSavedApplicationAnswers(jobs);
  expect(
    beforeForget
      .find((entry) => entry.context?.factKey === "salary_eur_gross")
      ?.context?.askedBy?.map((item) => item.company),
  ).toEqual(["EuroPay"]);
  expect(
    beforeForget
      .find((entry) => entry.context?.factKey === "salary_usd_gross")
      ?.context?.askedBy?.map((item) => item.company),
  ).toEqual(["DollarPay"]);

  // Forget the bare EUR row, then answer another USD task with the same bare key.
  memory.forgetAnswers({ ids: [bothRows[0]!.id] });
  expect(
    jobs.sql("SELECT answer_key, fact_key, answer FROM form_answers").all(),
  ).toEqual([
    {
      answer_key: "salary#fact:salary_usd_gross",
      fact_key: "salary_usd_gross",
      answer: "110000 USD",
    },
  ]);

  const usdReq2 = applications.needsYou.request(
    {
      applicationId: usdApp2!.id,
      attempt: usdApp2!.attempt,
      fieldKey: "salary",
      kind: "question",
      key: "salary",
      scope: { siteOrigin: "https://seconddollarpay.example.test" },
      prompt,
      input: "text",
      options: [],
      answerScope: "global",
      factKey: "salary_usd_gross",
    },
    { reuseAnswers: false },
  );
  if (usdReq2.status !== "needs_you") throw new Error(usdReq2.status);

  memory.answerGroup({
    taskIds: [usdReq2.task.id],
    answer: "125000 USD",
    answerScope: "global",
    profileTarget: null,
  });

  // Must update "salary#fact:salary_usd_gross" in place — no duplicate bare "salary" row.
  expect(
    jobs.sql("SELECT answer_key, fact_key, answer FROM form_answers").all(),
  ).toEqual([
    {
      answer_key: "salary#fact:salary_usd_gross",
      fact_key: "salary_usd_gross",
      answer: "125000 USD",
    },
  ]);
  const afterUpdate = readSavedApplicationAnswers(jobs);
  expect(afterUpdate).toHaveLength(1);
  expect(afterUpdate[0]?.answer).toBe("125000 USD");
  expect(afterUpdate[0]?.context?.factKey).toBe("salary_usd_gross");
  expect(
    afterUpdate[0]?.context?.askedBy?.map((item) => item.company).sort(),
  ).toEqual(["DollarPay", "SecondDollarPay"]);
});

it("accepts non-titlecase option labels like YES/NO on boolean Needs you questions and profile targets", () => {
  const store = open();
  const { jobs, applications } = store;
  const memory = applications.needsYou;
  const [frenchApp, sponsorApp] = running(store, ["Lemlist", "SponsorCo"]);

  const french = ask(applications, frenchApp!, {
    key: "french_fluency",
    prompt: "Are you fluent in French? Choose YES or NO for your actual French fluency.",
    input: "boolean",
    options: ["YES", "NO"],
    answerScope: "global",
  });
  const savedFrench = memory.answerGroup({
    taskIds: [french.id],
    answer: "NO",
    answerScope: "global",
    profileTarget: null,
  });
  expect(savedFrench).toMatchObject({
    resolved: 1,
    queued: 1,
    leftOpen: [],
  });

  const sponsor = ask(applications, sponsorApp!, {
    key: "visa_sponsorship",
    prompt: "Will you require visa sponsorship? Choose YES or NO.",
    input: "boolean",
    options: ["YES", "NO"],
    answerScope: "global",
    profileTarget: "workEligibility.requiresVisaSponsorship",
  });
  const savedSponsor = memory.answerGroup({
    taskIds: [sponsor.id],
    answer: "YES",
    answerScope: "global",
    profileTarget: "workEligibility.requiresVisaSponsorship",
  });
  expect(savedSponsor).toMatchObject({
    resolved: 1,
    queued: 1,
    savedToProfile: true,
    leftOpen: [],
  });
  expect(createProfileStore(jobs).read().workEligibility?.requiresVisaSponsorship).toBe(true);
});

it("keeps a browser step that is currently checking in the background (running) untouched when skipped while skipping idle waiting applications", () => {
  const store = open();
  const { jobs, applications } = store;
  const memory = applications.needsYou;
  const [checkingApp, idleApp] = running(store, ["CheckingCo", "IdleCo"]);

  const checkingStep = ask(applications, checkingApp!, {
    kind: "sign_in",
    key: "sign-in-checking",
    prompt: "Sign in to CheckingCo.",
    scope: { siteOrigin: "https://checkingco.example.test" },
  });
  const idleStep = ask(applications, idleApp!, {
    kind: "sign_in",
    key: "sign-in-idle",
    prompt: "Sign in to IdleCo.",
    scope: { siteOrigin: "https://idleco.example.test" },
  });
  // Simulate the user clicking "Done, check now" so the background runner is Checking…
  jobs
    .sql("UPDATE applications SET state = 'running' WHERE id = ?")
    .run(checkingApp!.id);

  const result = memory.skip({ taskIds: [checkingStep.id, idleStep.id] });
  expect(result).toMatchObject({ skipped: 1, kept: 1 });
  expect(state(jobs, checkingApp!.id).state).toBe("running");
  expect(state(jobs, idleApp!.id).state).toBe("stopped");
});
