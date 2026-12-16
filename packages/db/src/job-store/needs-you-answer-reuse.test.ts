/**
 * A fact the person gives once reaches the waiting forms it helps: identical
 * wording with different choice lists shares one card; an answer no model
 * labeled starts on its own employer and is kept with where it was given; after
 * any change of facts the in-app model reviews every waiting form and names
 * the ones to reopen (scripted here). Synthetic applicants only.
 */
import type { FoundJob, RequestNeedsYouInput } from "@nestor/contracts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

import { createApplicationStore } from "./applications";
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

function request(
  applications: ReturnType<typeof open>["applications"],
  app: { id: number; attempt: number },
  overrides: Partial<RequestNeedsYouInput>,
) {
  return applications.needsYou.request({
    applicationId: app.id,
    attempt: app.attempt,
    fieldKey: overrides.key ?? "field",
    kind: "question",
    key: "field",
    scope: {},
    prompt: "Question?",
    input: "text",
    options: [],
    ...overrides,
  });
}

function ask(
  applications: ReturnType<typeof open>["applications"],
  app: { id: number; attempt: number },
  overrides: Partial<RequestNeedsYouInput>,
) {
  const result = request(applications, app, overrides);
  if (result.status !== "needs_you") throw new Error(result.status);
  return result.task;
}

const state = (jobs: JobStore, id: number) =>
  jobs
    .sql(
      "SELECT state, attempt, job_id, answer_recheck_at FROM applications WHERE id=?",
    )
    .get(id) as {
    state: string;
    attempt: number;
    job_id: number;
    answer_recheck_at: number | null;
  };

/** The model's review of waiting forms, scripted: it names `reopen`. */
function review(
  applications: ReturnType<typeof open>["applications"],
  decide: (
    review: NonNullable<
      ReturnType<
        ReturnType<typeof open>["applications"]["factsRecheck"]["review"]
      >
    >,
  ) => number[],
) {
  const pending = applications.factsRecheck.review(Date.now() + 60_000);
  if (!pending) return null;
  const reopened = applications.factsRecheck.record(
    pending.revision,
    pending.considered,
    decide(pending),
  );
  return { ...pending, reopened };
}

const claimAll = (applications: ReturnType<typeof open>["applications"]) => {
  const ids: number[] = [];
  for (;;) {
    const row = applications.claimNext(new Set(), {
      settledBy: Date.now() + 60_000,
      activeIds: [],
    });
    if (!row) return ids.sort((a, b) => a - b);
    ids.push(row.id);
  }
};

const standingFacts = (jobs: JobStore) =>
  createProfileStore(jobs).read().applicationFacts?.standingFacts ?? [];

const COMPANIES =
  "Since graduating, how many companies have you worked for in the past ten years?";
const SITE = "https://boards.example.test";

it("asks identical wording with different choice lists once, fills each list it fits, and keeps the rest for its form", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme, globex, initech] = running(store, ["Acme", "Globex", "Initech"]);
  const withZero = ask(applications, acme!, {
    key: "companies-a",
    prompt: COMPANIES,
    reusePrompt: true,
    scope: { siteOrigin: SITE },
    input: "choice",
    options: ["0", "1", "2", "3", "10+"],
  });
  const withoutZero = ask(applications, globex!, {
    key: "companies-b",
    prompt: COMPANIES,
    reusePrompt: true,
    scope: { siteOrigin: SITE },
    input: "choice",
    options: ["1", "2", "3", "10+"],
  });
  // Same words but a different kind of control is a separate question.
  const typed = ask(applications, initech!, {
    key: "companies-c",
    prompt: COMPANIES,
    reusePrompt: true,
    scope: { siteOrigin: SITE },
    input: "number",
  });
  const memory = applications.needsYou;
  const cards = memory.triage().answerOnce;
  const card = cards.find((group) => group.taskIds.includes(withZero.id))!;
  expect(card.taskIds.sort()).toEqual([withZero.id, withoutZero.id].sort());
  expect(
    cards.find((group) => group.taskIds.includes(typed.id))?.taskIds,
  ).toEqual([typed.id]);

  // An answer both lists offer settles both, while saving ONE truthful row
  // under the lead question rather than fabricating a copy under the sibling key.
  const both = memory.answerGroup({
    taskIds: card.taskIds,
    answer: "3",
    answerScope: "global",
    profileTarget: null,
  });
  expect(both).toMatchObject({ resolved: 2, queued: 2, leftOpen: [] });
  expect(state(jobs, acme!.id).state).toBe("queued");
  expect(state(jobs, globex!.id).state).toBe("queued");
  expect(
    jobs
      .sql(
        "SELECT answer_key, site_origin, prompt, answer FROM form_answers ORDER BY answer_key",
      )
      .all(),
  ).toEqual([
    {
      answer_key: "companies-a",
      site_origin: "",
      prompt: COMPANIES,
      answer: "3",
    },
  ]);
  expect(memory.undoBulk({ undoId: both.undoId! }).skipped).toBe(0);

  // One only the first list offers: the second stays open for the person,
  // and the model's review decides whether its form reads the answer again.
  const one = memory.answerGroup({
    taskIds: card.taskIds,
    answer: "0",
    answerScope: "global",
    profileTarget: null,
  });
  // The member whose list lacks it stays open for the person; the model's
  // review sees its own list and decides whether its form reads the answer.
  expect(one).toMatchObject({ resolved: 1, queued: 1, rechecking: 0 });
  expect(one.leftOpen).toEqual([withoutZero.id]);
  expect(state(jobs, globex!.id).state).toBe("needs_you");
  const left = () =>
    memory
      .triage()
      .answerOnce.find((group) => group.taskIds.includes(withoutZero.id))!;
  expect(left()).toMatchObject({ taskIds: [withoutZero.id] });
  expect(left().rechecking).toBeUndefined();
  expect(left().lead.options).toEqual(["1", "2", "3", "10+"]);
  review(applications, (pending) => {
    expect(
      pending.applications.map((form) => [
        form.employer,
        form.openQuestions.map((q) => q.choices),
      ]),
    ).toEqual([
      ["Globex", [["1", "2", "3", "10+"]]],
      ["Initech", [[]]],
    ]);
    return [];
  });
  expect(state(jobs, globex!.id).answer_recheck_at).toBeNull();
  expect(state(jobs, initech!.id).answer_recheck_at).toBeNull();
});

it("fills a new ask from an answer kept for every site only when its own choices include it", () => {
  const store = open();
  const { applications } = store;
  const [acme, globex, initech, umbrella] = running(store, [
    "Acme",
    "Globex",
    "Initech",
    "Umbrella",
  ]);
  const memory = applications.needsYou;
  const first = ask(applications, acme!, {
    key: "companies-a",
    prompt: COMPANIES,
    reusePrompt: true,
    scope: { siteOrigin: "https://a.example.test" },
    input: "choice",
    options: ["0", "1", "2", "3"],
  });
  memory.answerGroup({
    taskIds: [first.id],
    answer: "2",
    answerScope: "global",
    profileTarget: null,
  });
  // Another site, the same words, a list that includes the answer.
  expect(
    request(applications, globex!, {
      key: "companies-b",
      prompt: COMPANIES,
      reusePrompt: true,
      scope: { siteOrigin: "https://b.example.test" },
      input: "choice",
      options: ["1", "2", "3+"],
    }),
  ).toEqual({ status: "answered", answer: "2" });
  // A list without it is the person's question: never forced into it.
  expect(
    request(applications, initech!, {
      key: "companies-c",
      prompt: COMPANIES,
      reusePrompt: true,
      scope: { siteOrigin: "https://c.example.test" },
      input: "choice",
      options: ["None", "One to three", "Four or more"],
    }).status,
  ).toBe("needs_you");
  // A question the model kept to one employer is not filled from it.
  expect(
    request(applications, umbrella!, {
      key: "companies-d",
      prompt: COMPANIES,
      reusePrompt: true,
      scope: { siteOrigin: "https://d.example.test" },
      input: "choice",
      options: ["1", "2", "3"],
      answerScope: "employer",
    }).status,
  ).toBe("needs_you");
});

it("keeps a site's own conflicting answer ahead of the every-site answer", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme] = running(store, ["Acme"]);
  jobs
    .sql(
      `INSERT INTO form_answers(answer_key,country,site_origin,prompt,prompt_key,answer,input,options_json,updated_at)
       VALUES ('every','','',?, '', '2','choice','["1","2","3"]',1),
              ('here','','https://a.example.test',?, '', '3','choice','["1","2","3"]',2)`,
    )
    .run(COMPANIES, COMPANIES);
  expect(
    request(applications, acme!, {
      key: "companies-a",
      prompt: COMPANIES,
      reusePrompt: true,
      scope: { siteOrigin: "https://a.example.test" },
      input: "choice",
      options: ["1", "2", "3"],
    }),
  ).toEqual({ status: "answered", answer: "3" });
});

it("starts a question no model labeled on its own employer, though other employers ask in the same words", () => {
  const store = open();
  const { jobs, applications } = store;
  const [a, b, c] = running(store, ["River A", "River B", "River C"]);
  const asked = (
    app: { id: number; attempt: number },
    key: string,
    options: string[],
  ) =>
    ask(applications, app, {
      key,
      prompt: "Have you previously worked at this company?",
      reusePrompt: true,
      input: "choice",
      options,
    });
  const ra = asked(a!, "history-a", [
    "Yes",
    "No",
    "I am currently employed here",
  ]);
  const rb = asked(b!, "history-b", ["Yes", "No"]);
  const rc = asked(c!, "history-c", ["Previously", "Never"]);
  const memory = applications.needsYou;
  const card = memory
    .triage()
    .answerOnce.find((group) => group.taskIds.includes(ra.id))!;
  // Batched as one card, but the pill starts on the asking employer.
  expect(card.taskIds).toEqual([ra.id, rb.id, rc.id]);
  expect(card.suggestedScope).toBe("employer");
  expect(card.companies).toEqual(["River A", "River B", "River C"]);

  const result = memory.answerGroup({
    taskIds: card.taskIds,
    answer: "Yes",
    answerScope: "employer",
    applicationIds: [a!.id],
  });
  expect(result).toMatchObject({ resolved: 1, queued: 1, rechecking: 0 });
  expect(state(jobs, a!.id).state).toBe("queued");
  for (const [app, task] of [
    [b!, rb],
    [c!, rc],
  ] as const) {
    expect(state(jobs, app.id).state).toBe("needs_you");
    expect(
      jobs
        .sql("SELECT answer, resolved_at FROM needs_you WHERE id=?")
        .get(task.id),
    ).toEqual({ answer: null, resolved_at: null });
  }
  // Kept as the person's fact with where it was given; never a saved answer
  // that code could reuse for another employer.
  expect(jobs.sql("SELECT count(*) AS n FROM form_answers").get()).toEqual({
    n: 0,
  });
  expect(standingFacts(jobs)).toEqual([
    'Asked by River A for Engineer 0: "Have you previously worked at this company?" (choices: Yes | No | I am currently employed here) — answered: Yes',
  ]);

  // The model reviews the other waiting forms with the exact change, their
  // employer, role, wording and choices; it reopens neither here.
  const reviewed = review(applications, (pending) => {
    expect(pending.applications).toEqual([
      expect.objectContaining({
        applicationId: b!.id,
        employer: "River B",
        role: "Engineer 1",
        openQuestions: [
          expect.objectContaining({
            questionId: rb.id,
            question: "Have you previously worked at this company?",
            choices: ["Yes", "No"],
          }),
        ],
      }),
      expect.objectContaining({ applicationId: c!.id, employer: "River C" }),
    ]);
    expect(pending.changes[pending.applications[0]!.changesSince]).toEqual([
      {
        fact: "profile.applicationFacts.standingFacts",
        added: [standingFacts(jobs)[0]],
      },
    ]);
    return [];
  })!;
  expect(reviewed.reopened).toEqual([]);
  expect(claimAll(applications)).toEqual([a!.id]);
  expect(
    memory.triage().answerOnce.find((group) => group.taskIds.includes(rb.id)),
  ).toMatchObject({ taskIds: [rb.id, rc.id], suggestedScope: "employer" });
  expect(memory.triage().answerOnce.some((group) => group.rechecking)).toBe(
    false,
  );
});

it("suggests every site only when the asking model labeled the fact", () => {
  const store = open();
  const { applications } = store;
  const [a, b] = running(store, ["Acme", "Globex"]);
  const labeled = ask(applications, a!, {
    key: "notice",
    prompt: "What is your notice period?",
    answerScope: "global",
  });
  const keyed = ask(applications, b!, {
    key: "relocation",
    prompt: "Are you open to relocating?",
    input: "boolean",
    options: ["Yes", "No"],
    factKey: "willing_to_relocate",
  });
  const cards = applications.needsYou.triage().answerOnce;
  expect(
    cards.find((group) => group.taskIds.includes(labeled.id))?.suggestedScope,
  ).toBe("global");
  expect(
    cards.find((group) => group.taskIds.includes(keyed.id))?.suggestedScope,
  ).toBe("global");
});

it("reopens only the forms the model names after a change, and the person still sees the rest", () => {
  const store = open();
  const { jobs, applications } = store;
  const [a, b, c] = running(store, ["Spruce A", "Spruce B", "Spruce C"]);
  const office = ask(applications, a!, {
    key: "office-a",
    prompt: "Can you work at the Lisbon office three days each week?",
    input: "boolean",
    options: ["Yes", "No"],
  });
  const paraphrase = ask(applications, b!, {
    key: "office-b",
    prompt: "Are you able to come to the Lisbon office 3 days a week?",
    input: "boolean",
    options: ["Yes", "No"],
  });
  const unrelated = ask(applications, c!, {
    key: "office-c",
    prompt: "Are you willing to relocate to Chicago?",
    input: "boolean",
    options: ["Yes", "No"],
  });
  const memory = applications.needsYou;
  memory.answerGroup({
    taskIds: [office.id],
    answer: "Yes",
    answerScope: "employer",
    applicationIds: [a!.id],
  });
  const reviewed = review(applications, (pending) => {
    expect(pending.applications.map((form) => form.applicationId)).toEqual([
      b!.id,
      c!.id,
    ]);
    return [b!.id];
  })!;
  expect(reviewed.reopened).toEqual([b!.id]);
  const marked = memory
    .triage()
    .answerOnce.filter((group) => group.rechecking)
    .flatMap((group) => group.taskIds);
  expect(marked).toEqual([paraphrase.id]);
  // The rechecking card stays visible, after the ones only the person can settle.
  expect(memory.triage().answerOnce.map((group) => group.taskIds[0])).toEqual([
    unrelated.id,
    paraphrase.id,
  ]);
  // Nothing new since: no second review, no second reopening.
  expect(review(applications, () => [c!.id])).toBeNull();
  expect(claimAll(applications)).toEqual([a!.id, b!.id]);
  expect(state(jobs, c!.id)).toMatchObject({
    state: "needs_you",
    attempt: c!.attempt,
    answer_recheck_at: null,
  });
  // The reopened form resumes the same application with its question attached.
  expect(
    jobs
      .sql(
        "SELECT task_id FROM application_needs_you WHERE application_id=? AND field_key='office-b'",
      )
      .get(b!.id),
  ).toEqual({ task_id: paraphrase.id });
});

it("leaves a form the person is drafting alone until they release it", () => {
  const store = open();
  const { applications } = store;
  const [first, second] = running(store, ["Acme", "Globex"]);
  const asked = ask(applications, first!, {
    key: "relocate",
    prompt: "Are you willing to relocate?",
    input: "boolean",
    options: ["Yes", "No"],
    answerScope: "global",
  });
  const drafting = ask(applications, second!, {
    key: "move",
    prompt: "Would you move for this job?",
    input: "boolean",
    options: ["Yes", "No"],
  });
  const memory = applications.needsYou;
  memory.saveDraft({
    id: drafting.id,
    answer: "No",
    revision: 0,
    remember: true,
  });
  memory.answerGroup({
    taskIds: [asked.id],
    answer: "Yes",
    answerScope: "global",
    profileTarget: null,
  });
  // The draft is the person's partial work: no review, no re-read replaces it.
  expect(review(applications, () => [second!.id])).toBeNull();
  expect(claimAll(applications)).toEqual([first!.id]);
  memory.saveDraft({
    id: drafting.id,
    answer: "",
    revision: 1,
    remember: true,
  });
  expect(review(applications, () => [second!.id])?.reopened).toEqual([
    second!.id,
  ]);
});

it("withdraws reopenings on Undo, and a form that had not read the answer needs no second review", () => {
  const store = open();
  const { jobs, applications } = store;
  const [first, second, third] = running(store, ["Acme", "Globex", "Initech"]);
  const asked = ask(applications, first!, {
    key: "relocate",
    prompt: "Are you willing to relocate?",
    input: "boolean",
    options: ["Yes", "No"],
    answerScope: "global",
  });
  for (const [app, key] of [
    [second!, "move"],
    [third!, "travel"],
  ] as const)
    ask(applications, app, {
      key,
      prompt: `Question ${key}?`,
      input: "boolean",
      options: ["Yes", "No"],
    });
  const memory = applications.needsYou;
  const result = memory.answerGroup({
    taskIds: [asked.id],
    answer: "Yes",
    answerScope: "global",
  });
  expect(result).toMatchObject({ savedToProfile: true, rechecking: 0 });
  expect(review(applications, () => [second!.id, third!.id])?.reopened).toEqual(
    [second!.id, third!.id],
  );
  // Initech's form wakes and re-reads with the answer; its model asks again.
  const reread = applications.claimNext(
    new Set(),
    { settledBy: Date.now() + 60_000, activeIds: [] },
    new Set([first!.id, second!.id]),
  )!;
  expect(reread.id).toBe(third!.id);
  ask(applications, reread, {
    key: "travel",
    prompt: "Question travel?",
    input: "boolean",
    options: ["Yes", "No"],
  });
  expect(memory.undoBulk({ undoId: result.undoId! }).skipped).toBe(0);
  expect(standingFacts(jobs)).toEqual([]);
  // Globex never read the answer: its reopening is withdrawn, and with the
  // facts it read restored there is nothing for a model to judge.
  expect(state(jobs, second!.id).answer_recheck_at).toBeNull();
  const after = review(applications, (pending) => {
    expect(pending.applications.map((form) => form.applicationId)).toEqual([
      third!.id,
    ]);
    // What Initech read is gone: the model sees the withdrawal.
    expect(pending.changes[pending.applications[0]!.changesSince]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          fact: "profile.applicationFacts.standingFacts",
          removed: ["Are you willing to relocate?: Yes"],
        }),
      ]),
    );
    return [];
  })!;
  // Acme's question is open again too; it read nothing new either.
  expect(after.considered.sort()).toEqual(
    [first!.id, second!.id, third!.id].sort(),
  );
  expect(claimAll(applications)).toEqual([]);
  // A later edit still reaches every waiting form's review.
  createProfileStore(jobs).patch({ fields: { postalCode: "12345" } });
  expect(
    review(applications, (pending) =>
      pending.applications.map((form) => form.applicationId),
    )?.reopened.sort(),
  ).toEqual([first!.id, second!.id, third!.id].sort());
});

it("keeps the rechecking mark and continuation across a restart", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-answer-reuse-"));
  folders.push(folder);
  const file = path.join(folder, "jobs.sqlite");
  const store = open(file);
  const [first, second] = running(store, ["Acme", "Globex"]);
  const asked = ask(store.applications, first!, {
    key: "visa",
    prompt: "Do you hold a valid passport?",
    input: "boolean",
    options: ["Yes", "No"],
    answerScope: "global",
  });
  const sibling = ask(store.applications, second!, {
    key: "passport",
    prompt: "Is your passport valid for travel?",
    input: "boolean",
    options: ["Yes", "No"],
  });
  store.applications.needsYou.answerGroup({
    taskIds: [asked.id],
    answer: "Yes",
    answerScope: "global",
  });
  review(store.applications, () => [second!.id]);
  store.jobs.close();
  const reopened = open(file);
  expect(
    reopened.applications.needsYou
      .triage()
      .answerOnce.find((group) => group.taskIds.includes(sibling.id)),
  ).toMatchObject({ rechecking: true });
  expect(review(reopened.applications, () => [second!.id])).toBeNull();
  expect(claimAll(reopened.applications)).toEqual(
    [first!.id, second!.id].sort((a, b) => a - b),
  );
});

it("treats a Saved answers edit as a change of facts for the model's review, with Undo", () => {
  const store = open();
  const { applications } = store;
  const [first, second] = running(store, ["Acme", "Globex"]);
  ask(applications, first!, {
    key: "contact",
    prompt: "When can we call?",
  });
  ask(applications, second!, {
    key: "pronouns",
    prompt: "Which pronouns should we use?",
  });
  const memory = applications.needsYou;
  const saved = memory.remember({
    key: "contact_hours",
    scope: {},
    prompt: "Good contact hours",
    input: "text",
    options: [],
    answer: "Weekdays after 2 PM",
  });
  expect(
    review(applications, (pending) => {
      expect(pending.changes[pending.applications[0]!.changesSince]).toEqual([
        {
          fact: "savedAnswers",
          added: [
            {
              question: "Good contact hours",
              answer: "Weekdays after 2 PM",
              usedOn: "every site",
            },
          ],
        },
      ]);
      return [first!.id];
    })?.reopened,
  ).toEqual([first!.id]);
  expect(claimAll(applications)).toEqual([first!.id]);
  // Editing it in Saved answers is a change too; forgetting it as well.
  expect(
    memory.saveAnswer({ id: saved.id, answer: "Weekdays after 3 PM" }),
  ).toBe(true);
  expect(
    review(applications, (pending) => {
      expect(pending.applications.map((form) => form.applicationId)).toEqual([
        second!.id,
      ]);
      return [];
    })?.reopened,
  ).toEqual([]);
});

it("keeps a question on its own when the model names duplicates to merge without an open survivor", () => {
  const store = open();
  const { applications } = store;
  const [first, second] = running(store, ["Acme", "Globex"]);
  const open1 = ask(applications, first!, {
    key: "start",
    prompt: "When can you start?",
  });
  const result = applications.needsYou.request(
    {
      applicationId: second!.id,
      attempt: second!.attempt,
      fieldKey: "math",
      kind: "question",
      key: "math",
      scope: {},
      prompt: "What was your mathematics grade?",
      input: "text",
      options: [],
      consolidateQuestionIds: [open1.id],
    },
    { degradeOnConflict: true },
  );
  expect(result.status).toBe("needs_you");
  // Both questions stay, each on its own application.
  expect(applications.needsYou.details(open1.id)?.applications).toHaveLength(1);
  expect(applications.needsYou.openFactQuestions(second!.id)).toHaveLength(1);
  // During the run the same mistake is the model's to fix.
  expect(() =>
    applications.needsYou.request({
      applicationId: second!.id,
      attempt: second!.attempt,
      fieldKey: "math2",
      kind: "question",
      key: "math2",
      scope: {},
      prompt: "What was your physics grade?",
      input: "text",
      options: [],
      consolidateQuestionIds: [open1.id],
    }),
  ).toThrow("Name the surviving existingQuestionId");
});

it("undoes a role's answer after the model's review reopened that role for its other question", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme, globex] = running(store, ["Acme", "Globex"]);
  const asked = ask(applications, acme!, {
    key: "office",
    prompt: "Can you be in the Lisbon office three days a week?",
    input: "boolean",
    options: ["Yes", "No"],
  });
  // Acme's form also waits on a second question, so it stays waiting.
  ask(applications, acme!, { key: "salary", prompt: "Expected salary?" });
  ask(applications, globex!, { key: "city", prompt: "Current city?" });
  const memory = applications.needsYou;
  const result = memory.answerGroup({
    taskIds: [asked.id],
    answer: "Yes",
    answerScope: "employer",
    applicationIds: [acme!.id],
  });
  expect(state(jobs, acme!.id).state).toBe("needs_you");
  expect(review(applications, () => [acme!.id, globex!.id])?.reopened).toEqual([
    acme!.id,
    globex!.id,
  ]);
  const undo = memory.undoBulk({ undoId: result.undoId! });
  expect(undo.skipped).toBe(0);
  expect(undo.changed).toBeGreaterThan(0);
  expect(standingFacts(jobs)).toEqual([]);
  expect(memory.details(asked.id)?.task.id).toBe(asked.id);
  // Neither reopening stands, and with the facts restored nothing is new.
  expect(state(jobs, acme!.id).answer_recheck_at).toBeNull();
  expect(state(jobs, globex!.id).answer_recheck_at).toBeNull();
  expect(
    review(applications, (pending) =>
      pending.applications.map((form) => form.applicationId),
    )?.applications,
  ).toEqual([]);
  expect(claimAll(applications)).toEqual([]);
});

it("keeps a forgotten copy as withdrawn history on the waiting form, including after restart and Undo", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nestor-forget-linked-"));
  folders.push(dir);
  const db = path.join(dir, "jobs.sqlite");
  const store = open(db);
  const [first, second] = running(store, ["Original", "Copied"]);
  const memory = store.applications.needsYou;
  const prior = "EUR 45,000 gross per year";
  const original = {
    key: "expected-eur", prompt: "Expected annual salary (EUR)?",
    scope: { siteOrigin: SITE }, answerScope: "global", factKey: "eur_gross",
  } as const;
  const copied = {
    ...original, key: "expected-inr", prompt: "Expected CTC (INR lakhs)?",
    factKey: "ctc_inr", scope: { siteOrigin: "https://second.example.test" },
  };
  const q = ask(store.applications, first!, original);
  ask(store.applications, second!, { key: "current", prompt: "Current CTC?" });
  const old = ask(store.applications, second!, { ...copied, sameAsTaskId: q.id });
  // Recreate two rows from the pre-upgrade bulk save. Only the first was
  // supplied by the person. The second was copied under a different key.
  for (const [task, source] of [[q, original], [old, copied]] as const) {
    store.jobs.sql("UPDATE needs_you SET answer=?, resolved_at=10 WHERE id=?")
      .run(prior, task.id);
    store.jobs.sql(`INSERT INTO form_answers
      (answer_key,country,site_origin,prompt,answer,input,options_json,updated_at)
      VALUES (?, '', '', ?, ?, 'text','[]',10)`).run(source.key, source.prompt, prior);
  }
  const exact = () => store.jobs.sql("SELECT * FROM needs_you WHERE id=?").get(old.id);
  const before = exact();
  const id = memory.listAnswers({}).rows.find((r) => r.prompt === copied.prompt)!.id;
  const change = memory.changeAnswers(() => memory.forgetAnswers({ ids: [id] }));
  expect(change.value).toBe(1);
  expect(change.undoCount).toBe(1);
  expect(exact()).toEqual(before);
  expect(memory.answeredFields(first!.id)[0]).not.toHaveProperty("withdrawnAt");
  expect(memory.findAnswer(original.key)).toBe(prior);
  expect(state(store.jobs, second!.id)?.state).toBe("needs_you");
  store.jobs.close();

  const reopened = open(db);
  const after = reopened.applications.needsYou;
  const lookup = () => after.answersForQuestions(second!.id,
    [{ key: copied.key, prompt: copied.prompt, reusePrompt: true }], copied.scope.siteOrigin);
  const [history] = after.answeredFields(second!.id);
  expect(history?.answer).toBe(prior);
  expect(history?.withdrawnAt).toBeGreaterThan(10);
  expect(lookup()).toEqual([]);
  expect(after.undoAnswerChange(change.undoId!)).toEqual({changed: 1, skipped: 0});
  expect(after.answeredFields(second!.id)[0]).not.toHaveProperty("withdrawnAt");
  expect(lookup()).toMatchObject([{answer: prior}]);
  expect(after.forgetAnswers({filter: {text: "lakhs"}, except: []})).toBe(1);
  expect(request(reopened.applications, second!, copied).status).toBe("needs_you");
  expect(after.answeredFields(second!.id)[0]).toHaveProperty("withdrawnAt");
});
