/**
 * A fact the person gives once in Needs you reaches later applications:
 * saved, read back after a restart, kept apart from a different fact asked
 * in the same words, and offered to forms that were already running or
 * waiting when it changed. Which field it answers stays the Apply model's
 * decision; these tests check what that model and its review are given.
 * Synthetic employers and applicants only.
 */
import type { FoundJob, RequestNeedsYouInput } from "@nestor/contracts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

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

function file() {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-saved-facts-"));
  folders.push(folder);
  return path.join(folder, "job-finder.sqlite");
}

function open(at: string) {
  const jobs = openJobStore(at);
  stores.push(jobs);
  return { jobs, applications: createApplicationStore(jobs) };
}

/** Reopens the same file, as after quitting and starting the app. */
function restart(store: ReturnType<typeof open>, at: string) {
  store.jobs.close();
  return open(at);
}

function save(
  { jobs }: ReturnType<typeof open>,
  companies: readonly string[],
): number[] {
  const { added } = jobs.saveFoundJobs({
    searchId: "search",
    jobs: companies.map(
      (company, i): FoundJob => ({
        title: `Backend Engineer ${i}`,
        company,
        location: "Remote",
        workModes: ["remote"],
        url: `https://${company.toLowerCase().replace(/\W+/gu, "")}.example.test/jobs/${i}`,
        applyUrl: null,
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: `${company}-${i}`,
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
  return added;
}

/** Starts Apply on these jobs; every row is running at once. */
function start(store: ReturnType<typeof open>, ids: readonly number[]) {
  store.applications.applyJobs({ selection: { ids: [...ids] } });
  return ids.map(() => store.applications.claimNext()!);
}

/** A question as Apply files it after its model asks (application-service). */
function ask(
  { applications }: ReturnType<typeof open>,
  app: { id: number; attempt: number },
  question: Partial<RequestNeedsYouInput> & { prompt: string },
) {
  const result = applications.needsYou.request(
    {
      applicationId: app.id,
      attempt: app.attempt,
      fieldKey: question.key ?? "field",
      kind: "question",
      key: "field",
      scope: { siteOrigin: "https://job-boards.example.test" },
      input: "text",
      options: [],
      reusePrompt: true,
      askReason: { kind: "no_source", detail: "Not in the person's facts." },
      ...question,
    },
    { reuseAnswers: false, degradeOnConflict: true },
  );
  if (result.status !== "needs_you") throw new Error(result.status);
  return result.task;
}

function cardFor(store: ReturnType<typeof open>, taskId: number) {
  const card = store.applications.needsYou
    .triage()
    .answerOnce.find((entry) => entry.taskIds.includes(taskId));
  if (!card) throw new Error(`No card for ${taskId}`);
  return card;
}

/** Save on a card's suggested scope, as the Workbench does by default. */
function answerCard(
  store: ReturnType<typeof open>,
  taskId: number,
  answer: string,
) {
  const card = cardFor(store, taskId);
  return store.applications.needsYou.answerGroup({
    taskIds: card.taskIds,
    answer,
    answerScope: card.suggestedScope,
    ...(card.suggestedScope === "global"
      ? { profileTarget: card.profileTarget ?? null }
      : { applicationIds: card.applications.map((role) => role.id) }),
  });
}

const savedFor = (jobs: JobStore, question: string) =>
  readSavedApplicationAnswers(jobs).filter((row) => row.question === question);

const reviewNow = (store: ReturnType<typeof open>) =>
  store.applications.factsRecheck.review(Date.now() + 60_000);

const PY_LEVEL = "What is your Python expertise level?";
const PY_LEVELS = ["Basic", "Intermediate", "Advanced", "Expert (use it daily)"];
const PY_YEARS = "How many years of professional Python experience do you have?";

it("a Python level given once on one card reaches a later employer after a restart, and never answers years", () => {
  const at = file();
  let store = open(at);
  const [greenhouse, lever, years, running] = save(store, [
    "Acme Robotics",
    "Globex",
    "Initech",
    "Umbrella Health",
  ]);
  const [a, b, c, d] = start(store, [greenhouse!, lever!, years!, running!]);
  // Two forms ask at the same time on different sites; the asking models
  // name the same fact. A third asks the years, a different fact.
  const level = ask(store, a!, {
    key: "py-level-gh",
    prompt: PY_LEVEL,
    input: "choice",
    options: PY_LEVELS,
    answerScope: "global",
    factKey: "python_proficiency_level",
  });
  ask(store, b!, {
    key: "py-level-lever",
    prompt: "Python proficiency",
    input: "choice",
    options: ["Beginner", "Intermediate", "Advanced", "Expert"],
    scope: { siteOrigin: "https://jobs.lever.example.test" },
    answerScope: "global",
    factKey: "python_proficiency_level",
  });
  const yearsTask = ask(store, c!, {
    key: "py-years",
    prompt: PY_YEARS,
    input: "number",
    answerScope: "global",
    factKey: "python_years_professional",
  });
  const card = cardFor(store, level.id);
  expect(card.taskIds).toHaveLength(2);
  expect(card.suggestedScope).toBe("global");
  expect(cardFor(store, yearsTask.id).taskIds).toEqual([yearsTask.id]);

  expect(answerCard(store, level.id, "Advanced")).toMatchObject({
    resolved: 2,
    queued: 2,
    leftOpen: [],
  });
  // The running form's model read its facts before the save and asks too.
  ask(store, d!, {
    key: "py-level-late",
    prompt: PY_LEVEL,
    input: "choice",
    options: PY_LEVELS,
    answerScope: "global",
    factKey: "python_proficiency_level",
  });

  store = restart(store, at);
  // Years is still the person's question: a level is not a number of years.
  expect(
    store.applications.needsYou.list().rows.map((row) => row.prompt),
  ).toContain(PY_YEARS);
  const [saved] = savedFor(store.jobs, PY_LEVEL);
  expect(saved).toMatchObject({
    answer: "Advanced",
    needsConfirmation: false,
    context: {
      scope: "global",
      givenBy: "person",
      factKey: "python_proficiency_level",
      options: PY_LEVELS,
    },
  });
  expect(saved!.context?.askedBy?.map((form) => form.company).sort()).toEqual([
    "Acme Robotics",
    "Globex",
  ]);
  expect(savedFor(store.jobs, PY_YEARS)).toEqual([]);

  // The form that asked after the save is offered the new fact for review.
  const review = reviewNow(store)!;
  const late = review.applications.find((form) => form.applicationId === d!.id);
  expect(late?.openQuestions).toEqual([
    expect.objectContaining({
      question: PY_LEVEL,
      factKey: "python_proficiency_level",
    }),
  ]);
  expect(review.changes[late!.changesSince]).toEqual([
    {
      fact: "savedAnswers",
      added: [
        {
          question: PY_LEVEL,
          answer: "Advanced",
          usedOn: "every site",
          factKey: "python_proficiency_level",
        },
      ],
    },
  ]);
});

it("pay in another currency asked in the same words is kept beside the EUR answer, through Undo and a restart", () => {
  const at = file();
  let store = open(at);
  const [eur, eur2, usd, inr] = save(store, [
    "Acme Robotics",
    "Globex",
    "Initech",
    "Umbrella Health",
  ]);
  const [a, b, c, d] = start(store, [eur!, eur2!, usd!, inr!]);
  const PAY = "What are your salary expectations?";
  const first = ask(store, a!, {
    key: "pay",
    prompt: PAY,
    answerScope: "global",
    factKey: "salary_expectation_eur_gross_year",
  });
  expect(answerCard(store, first.id, "45000")).toMatchObject({ resolved: 1 });
  // Same words, another currency: the asking model names another fact.
  const dollars = ask(store, c!, {
    key: "pay",
    prompt: PAY,
    answerScope: "global",
    factKey: "salary_expectation_usd_gross_year",
  });
  const dollarsSave = answerCard(store, dollars.id, "52000");
  expect(dollarsSave).toMatchObject({ resolved: 1 });
  const rows = () =>
    savedFor(store.jobs, PAY)
      .map((row) => [row.context?.factKey, row.answer])
      .sort();
  expect(rows()).toEqual([
    ["salary_expectation_eur_gross_year", "45000"],
    ["salary_expectation_usd_gross_year", "52000"],
  ]);
  // Undo of the USD save leaves the EUR answer as it was.
  expect(
    store.applications.needsYou.undoBulk({ undoId: dollarsSave.undoId! })
      .skipped,
  ).toBe(0);
  expect(rows()).toEqual([["salary_expectation_eur_gross_year", "45000"]]);
  expect(answerCard(store, dollars.id, "52000")).toMatchObject({
    resolved: 1,
  });

  store = restart(store, at);
  expect(rows()).toEqual([
    ["salary_expectation_eur_gross_year", "45000"],
    ["salary_expectation_usd_gross_year", "52000"],
  ]);
  // A later EUR form and an INR form both read both records; which one, if
  // either, fits a field is their model's decision.
  ask(store, b!, {
    key: "pay-monthly",
    prompt: "Expected monthly gross salary (EUR)",
    answerScope: "global",
    factKey: "salary_expectation_eur_gross_month",
  });
  ask(store, d!, {
    key: "pay-inr",
    prompt: "Expected CTC (INR, Lacs per annum)",
    answerScope: "global",
    factKey: "salary_expectation_inr_lacs_year",
  });
  expect(
    readSavedApplicationAnswers(store.jobs).filter((row) =>
      row.context?.factKey?.startsWith("salary_expectation_"),
    ),
  ).toHaveLength(2);
});

it("an Albania rule for lists without Kosovo reaches the form waiting on such a list, and Apply after a restart", () => {
  const at = file();
  let store = open(at);
  const [cloudbeds] = save(store, ["Cloudbeds"]);
  const [waiting] = start(store, [cloudbeds!]);
  const COUNTRY = "Country of residence";
  const saved = store.applications.needsYou.remember({
    key: "country_of_residence",
    scope: {},
    prompt: COUNTRY,
    input: "text",
    options: [],
    answer: "Kosovo",
  });
  ask(store, waiting!, {
    key: "address-country",
    prompt: "Country (Kosovo is not in this list)",
    input: "choice",
    options: ["Albania", "Germany", "North Macedonia", "Serbia"],
  });
  // The form already read "Kosovo"; nothing new for it yet.
  const settled = reviewNow(store);
  if (settled)
    store.applications.factsRecheck.record(
      settled.revision,
      settled.considered,
      [],
    );
  expect(reviewNow(store)).toBeNull();

  // The person adds only the rule; the answer itself is unchanged.
  store.applications.needsYou.saveAnswer({
    id: saved.id,
    answer: "Kosovo",
    optionFallback: {
      primary: "Kosovo",
      fallback: "Albania",
      whenNeitherOffered: "skip_application",
    },
  });
  const review = reviewNow(store)!;
  expect(review.applications.map((form) => form.applicationId)).toEqual([
    waiting!.id,
  ]);
  expect(review.changes[review.applications[0]!.changesSince]).toEqual([
    {
      fact: "savedAnswers",
      added: [
        expect.objectContaining({
          question: COUNTRY,
          answer: "Kosovo",
          optionFallback: {
            primary: "Kosovo",
            fallback: "Albania",
            whenNeitherOffered: "skip_application",
          },
        }),
      ],
    },
  ]);
  expect(
    store.applications.factsRecheck.record(
      review.revision,
      review.considered,
      [waiting!.id],
    ),
  ).toEqual([waiting!.id]);

  store = restart(store, at);
  expect(savedFor(store.jobs, COUNTRY)[0]?.optionFallback).toEqual({
    primary: "Kosovo",
    fallback: "Albania",
    whenNeitherOffered: "skip_application",
  });
});

it("a contractor answer stays where the person put it: every employer through Profile, or one employer's roles", () => {
  const at = file();
  let store = open(at);
  const [namecheap, other] = save(store, ["Namecheap", "Deel"]);
  const [a, c] = start(store, [namecheap!, other!]);
  // An employer's own terms, which no model said is the person's everywhere.
  const terms = ask(store, a!, {
    key: "namecheap-terms",
    prompt:
      "This role is hired as an independent contractor: you invoice Namecheap monthly and cover your own taxes and benefits. Which option matches how you want to proceed?",
    input: "choice",
    options: [
      "Accept contractor terms",
      "Only as an employee",
      "Discuss first",
    ],
  });
  expect(cardFor(store, terms.id).suggestedScope).toBe("employer");
  expect(answerCard(store, terms.id, "Accept contractor terms")).toMatchObject(
    { resolved: 1, savedToProfile: true },
  );
  // A portable preference the model labeled for the Profile field.
  const general = ask(store, c!, {
    key: "b2b",
    prompt: "Are you open to working as an independent contractor (B2B)?",
    answerScope: "global",
    factKey: "contract_b2b_preference",
    profileTarget: "applicationFacts.contractB2bPreference",
  });
  expect(cardFor(store, general.id).suggestedScope).toBe("global");
  answerCard(
    store,
    general.id,
    "Yes. Open to B2B or independent contractor work.",
  );

  store = restart(store, at);
  const facts = createProfileStore(store.jobs).read().applicationFacts;
  expect(facts?.contractB2bPreference).toBe(
    "Yes. Open to B2B or independent contractor work.",
  );
  // The employer's terms are a dated fact naming where they were given,
  // for each later form's model to judge (ADR 0079), never a global answer.
  expect(facts?.standingFacts).toEqual([
    expect.stringMatching(
      /^Asked by Namecheap for Backend Engineer 0: ".*invoice Namecheap monthly.*" \(choices: .*\) — answered: Accept contractor terms$/u,
    ),
  ]);
  expect(
    savedFor(
      store.jobs,
      "This role is hired as an independent contractor: you invoice Namecheap monthly and cover your own taxes and benefits. Which option matches how you want to proceed?",
    ),
  ).toEqual([]);
});
