import type { FoundJob, RequestNeedsYouInput } from "@nestor/contracts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";

import { createApplicationStore } from "./applications";
import { readOpenEmployerNeedsYouRows } from "./employer-needs-you";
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
    leftOpen: [],
    savedToProfile: true,
  });
  expect(result.undoId).toEqual(expect.any(Number));
  expect(state(jobs, acme!.id).state).toBe("queued");
  expect(state(jobs, globex!.id).state).toBe("queued");
  expect(state(jobs, initech!.id).state).toBe("needs_you");
  const saved = jobs
    .sql(
      "SELECT answer_key, site_origin, answer FROM form_answers ORDER BY answer_key",
    )
    .all();
  expect(saved).toEqual([
    {
      answer_key: "github",
      site_origin: "",
      answer: "https://github.com/someone",
    },
    {
      answer_key: "github-url",
      site_origin: "",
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

it("keeps an employer-only answer to the applications waiting on it and leaves an answer that does not fit another form open", () => {
  const store = open();
  const { jobs, applications } = store;
  const [acme, globex] = running(store, ["Acme", "Globex"]);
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
    answer: "Berlin",
    answerScope: "employer",
  });
  expect(result).toMatchObject({
    resolved: 1,
    leftOpen: [other.id],
    savedToProfile: false,
  });
  // "This company only" is never saved for other forms to read, not even on
  // its own site (a shared job board's host serves every employer).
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
  expect(readOpenEmployerNeedsYouRows(jobs)).toEqual([]);
  const triage = applications.needsYou.triage();
  expect(triage.onPage).toEqual([]);
  expect(triage.parked.map((item) => item.task.id)).toEqual([captcha.id]);
  expect(triage.parked[0]!.task.parkedAt).toEqual(expect.any(String));
  // Still waiting on the person: the application stays paused.
  expect(state(jobs, acme!.id).state).toBe("needs_you");
  applications.needsYou.undoBulk({ undoId: parked.undoId! });
  expect(readOpenEmployerNeedsYouRows(jobs)).toHaveLength(1);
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

it("answers a work permit only for its own hiring country and keeps it to that form's site", () => {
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
  expect(jobs.sql("SELECT site_origin FROM form_answers").all()).toEqual([
    { site_origin: "https://acme.example.test" },
  ]);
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
