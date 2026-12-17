/**
 * Which waiting forms read the person's facts again, and what the model is
 * shown when it decides. Synthetic employers only.
 */
import {
  eligibilityConflictConfirmKey,
  type FoundJob,
  type RequestNeedsYouInput,
} from "@nestor/contracts";
import { afterEach, expect, it } from "vitest";

import { applicationsDueForRecheck } from "./answer-recheck";
import { createApplicationStore } from "./applications";
import {
  approveOriginalResumesForTests,
  openJobStore,
  type JobStore,
} from "./job-store";
import { createPreferencesStore } from "./preferences-store";

const stores: JobStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.db.isOpen) store.close();
});

const ORIGIN = "https://forms.example.test";
const RESUME =
  "Avery Example. Software Engineer at Northwind Traders (2019-2024). Data Analyst at Contoso Retail (2016-2019).";

function setup(
  companies: readonly string[],
  /** Settings in place before every form reads its facts. */
  before?: (preferences: ReturnType<typeof createPreferencesStore>) => void,
) {
  const jobs = openJobStore(":memory:");
  stores.push(jobs);
  const preferences = createPreferencesStore(jobs);
  before?.(preferences);
  const applications = createApplicationStore(jobs);
  // The original resume the person imported; part of the Profile facts.
  jobs
    .sql("INSERT INTO profile_resume_text(id, body) VALUES (1, ?)")
    .run(RESUME);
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
  const apps = added.map(() => applications.claimNext()!);
  applications.factsRecheck.ensureSnapshot();
  const ask = (
    app: { id: number; attempt: number },
    input: Partial<RequestNeedsYouInput> &
      Pick<RequestNeedsYouInput, "key" | "prompt">,
  ) => {
    const result = applications.needsYou.request({
      applicationId: app.id,
      attempt: app.attempt,
      fieldKey: input.key,
      kind: "question",
      scope: { siteOrigin: ORIGIN },
      input: "text",
      options: [],
      ...input,
    });
    if (result.status !== "needs_you") throw new Error(result.status);
    return result.task;
  };
  return { jobs, applications, preferences, apps, ask };
}

const settled = () => Date.now() + 60_000;

/** Moves a form to its next attempt, keeping `carried` links on it. Links
 * not carried stay on the earlier attempt, as after a real rerun. */
function nextAttempt(
  jobs: JobStore,
  app: { id: number; attempt: number },
  carried: readonly number[],
) {
  jobs
    .sql("UPDATE applications SET attempt = attempt + 1 WHERE id = ?")
    .run(app.id);
  jobs
    .sql(
      `UPDATE application_needs_you SET attempt = attempt + 1
       WHERE application_id = ? AND task_id IN (SELECT value FROM json_each(?))`,
    )
    .run(app.id, JSON.stringify(carried));
  return { id: app.id, attempt: app.attempt + 1 };
}

it("reads only the current attempt's links: an earlier attempt's parked question, draft, conflict confirmation, sign-in or text question never poisons the current form", () => {
  const { jobs, applications, preferences, apps, ask } = setup([
    "Parked Co",
    "Drafted Co",
    "Confirm Co",
    "Access Co",
    "Old Text Co",
    "Current Co",
  ]);
  const [parked, drafted, confirm, access, oldText, current] = apps as [
    (typeof apps)[number],
    (typeof apps)[number],
    (typeof apps)[number],
    (typeof apps)[number],
    (typeof apps)[number],
    (typeof apps)[number],
  ];

  // Each form waits on a text question now; an earlier attempt left one
  // more open link behind.
  const oldParked = ask(parked, { key: "old-start", prompt: "Start date?" });
  applications.needsYou.park({ taskIds: [oldParked.id], parked: true });
  const parkedText = ask(parked, { key: "notice", prompt: "Notice period?" });
  const oldDraft = ask(drafted, { key: "old-salary", prompt: "Salary?" });
  applications.needsYou.saveDraft({
    id: oldDraft.id,
    answer: "Partial draft from attempt 1",
    remember: false,
    revision: 0,
  });
  const draftedText = ask(drafted, { key: "notice", prompt: "Notice period?" });
  const confirmKey = eligibilityConflictConfirmKey(confirm.id);
  const oldConfirm = applications.needsYou.request(
    {
      applicationId: confirm.id,
      attempt: confirm.attempt,
      fieldKey: confirmKey,
      kind: "question",
      key: confirmKey,
      scope: { siteOrigin: ORIGIN },
      prompt: "Apply despite the location conflict?",
      input: "choice",
      options: ["Apply anyway", "Skip this job"],
      reusePrompt: false,
      answerScope: "employer",
    },
    { reuseAnswers: false, degradeOnConflict: true },
  );
  expect(oldConfirm.status).toBe("needs_you");
  const confirmText = ask(confirm, { key: "notice", prompt: "Notice period?" });
  const oldAccess = applications.needsYou.request({
    applicationId: access.id,
    attempt: access.attempt,
    fieldKey: "sign-in",
    kind: "sign_in",
    key: "sign-in",
    scope: { siteOrigin: ORIGIN },
    prompt: "Sign in to the form",
    input: "text",
    options: [],
  });
  expect(oldAccess.status).toBe("needs_you");
  const accessText = ask(access, { key: "notice", prompt: "Notice period?" });
  // Earlier attempt had a text question, while the current attempt waits only
  // on a file upload: WAITING_ON_A_FACT must not match attempt 1's text link.
  ask(oldText, { key: "old-notice", prompt: "Notice period?" });
  const oldTextFile = ask(oldText, {
    key: "portfolio",
    prompt: "Upload your portfolio PDF",
    input: "file",
  });
  // Control: a question parked on the current attempt still holds its form.
  const currentParked = ask(current, { key: "start", prompt: "Start date?" });
  applications.needsYou.park({ taskIds: [currentParked.id], parked: true });
  ask(current, { key: "notice", prompt: "Notice period?" });

  nextAttempt(jobs, parked, [parkedText.id]);
  nextAttempt(jobs, drafted, [draftedText.id]);
  nextAttempt(jobs, confirm, [confirmText.id]);
  nextAttempt(jobs, access, [accessText.id]);
  nextAttempt(jobs, oldText, [oldTextFile.id]);

  preferences.settings.patch({
    fields: { "aiBehavior.applying.representMe": true },
  });
  const review = applications.factsRecheck.review(settled())!;
  expect(review.considered).toEqual([
    parked.id,
    drafted.id,
    confirm.id,
    access.id,
  ]);
  expect(
    review.applications.map((form) => [
      form.applicationId,
      form.openQuestions.map((question) => question.questionId),
    ]),
  ).toEqual([
    [parked.id, [parkedText.id]],
    [drafted.id, [draftedText.id]],
    [confirm.id, [confirmText.id]],
    [access.id, [accessText.id]],
  ]);

  // The model reopens one; the queue claims it despite its old parked link.
  expect(
    applications.factsRecheck.record(review.revision, review.considered, [
      parked.id,
    ]),
  ).toEqual([parked.id]);
  expect(applicationsDueForRecheck(jobs)).toEqual(new Set([parked.id]));
  const claimed = applications.claimNext(new Set(), {
    settledBy: settled(),
    activeIds: [],
  });
  expect(claimed?.id).toBe(parked.id);
});

it("reviews a form that also waits on a file upload, and shows the model that upload beside the question a change can answer", () => {
  const { applications, preferences, apps, ask } = setup([
    "Portfolio Co",
    "Upload Only Co",
  ]);
  const [both, uploadOnly] = apps as [
    (typeof apps)[number],
    (typeof apps)[number],
  ];
  const motivation = ask(both, {
    key: "motivation",
    prompt: "In your own words, why Portfolio Co?",
  });
  const portfolio = ask(both, {
    key: "portfolio",
    prompt: "Upload your portfolio PDF",
    input: "file",
  });
  ask(uploadOnly, {
    key: "portfolio",
    prompt: "Upload your portfolio PDF",
    input: "file",
  });

  preferences.settings.patch({
    fields: { "aiBehavior.applying.representMe": true },
  });
  const review = applications.factsRecheck.review(settled())!;
  // A form waiting only on a file has nothing a fact can answer.
  expect(review.considered).toEqual([both.id]);
  expect(review.applications).toHaveLength(1);
  expect(review.applications[0]!.openQuestions).toEqual([
    expect.objectContaining({ questionId: motivation.id, input: "text" }),
    expect.objectContaining({ questionId: portfolio.id, input: "file" }),
  ]);
  expect(
    applications.factsRecheck.record(review.revision, review.considered, [
      both.id,
    ]),
  ).toEqual([both.id]);
});

it("gives the model every current fact, including the resume, with what changed", () => {
  const { applications, preferences, apps, ask } = setup(["River Analytics"]);
  ask(apps[0]!, {
    key: "worked-here",
    prompt: "Have you previously worked at River Analytics?",
    input: "boolean",
    options: ["Yes", "No"],
  });

  preferences.settings.patch({
    fields: { "aiBehavior.applying.workHistoryComplete": true },
  });
  const review = applications.factsRecheck.review(settled())!;
  const form = review.applications[0]!;
  // The change is only the permission. Deciding it needs the resume, which
  // did not change: "My CV history is complete" answers No only for an
  // employer the resume does not list.
  expect(review.changes[form.changesSince]).toEqual([
    { fact: "permissions.workHistoryComplete", after: true },
  ]);
  expect(review.currentFacts.permissions).toMatchObject({
    workHistoryComplete: true,
  });
  const profile = review.currentFacts.profile as {
    baseResume: { textContent: string | null };
  };
  expect(profile.baseResume.textContent).toBe(RESUME);
  expect(Array.isArray(review.currentFacts.savedAnswers)).toBe(true);
});

it("sends turning a permission off to the model instead of settling the form in code", () => {
  // The form reads its facts with Represent me on, then parks.
  const { applications, preferences, apps, ask } = setup(
    ["Orbit Systems"],
    (prefs) =>
      prefs.settings.patch({
        fields: { "aiBehavior.applying.representMe": true },
      }),
  );
  ask(apps[0]!, { key: "motivation", prompt: "Why Orbit?" });
  expect(applications.factsRecheck.review(settled())).toBeNull();

  preferences.settings.patch({
    fields: { "aiBehavior.applying.representMe": false },
  });
  const off = applications.factsRecheck.review(settled())!;
  expect(off.applications.map((form) => form.applicationId)).toEqual([
    apps[0]!.id,
  ]);
  expect(off.changes[off.applications[0]!.changesSince]).toEqual([
    { fact: "permissions.representMe", before: true, after: false },
  ]);
});
