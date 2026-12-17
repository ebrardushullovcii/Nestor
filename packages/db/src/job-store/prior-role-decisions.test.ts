/**
 * Answers the person gave for one role only, shown again with that original
 * scope when a later form asks the same thing. Nothing here answers the new
 * question or widens the earlier answer. Synthetic employers only.
 */
import path from "node:path";
import {
  ApplyExecutionResultSchema,
  type FoundJob,
  type RequestNeedsYouInput,
} from "@nestor/contracts";
import { afterEach, expect, it } from "vitest";

import { createApplicationStore } from "./applications";
import {
  approveOriginalResumesForTests,
  openJobStore,
  type JobStore,
} from "./job-store";

const anyNumber: unknown = expect.any(Number);
const anyString: unknown = expect.any(String);

const stores: JobStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.db.isOpen) store.close();
});

const ORIGIN = "https://larkspur.ats.example.test";
// The employer's own three choices, offered on both forms with new wording.
const CONTRACT_CHOICES = [
  "I'd like to work as an independent contractor. That's what I'm looking for!",
  "I'd like to learn more about the contractor conditions, I might consider it.",
  "I'd only proceed for roles under an employment contract.",
];

function open() {
  const jobs = openJobStore(":memory:");
  stores.push(jobs);
  return { jobs, applications: createApplicationStore(jobs) };
}

/** Running applications for synthetic roles, each on its own posting. */
function running(
  { jobs, applications }: ReturnType<typeof open>,
  roles: readonly (readonly [company: string, title: string, url: string])[],
) {
  const { added } = jobs.saveFoundJobs({
    searchId: "search",
    jobs: roles.map(
      ([company, title, url], i): FoundJob => ({
        title,
        company,
        location: "Remote",
        workModes: ["remote"],
        url,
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
  input: Partial<RequestNeedsYouInput> &
    Pick<RequestNeedsYouInput, "key" | "prompt">,
) {
  const result = applications.needsYou.request({
    applicationId: app.id,
    attempt: app.attempt,
    fieldKey: input.key,
    kind: "question",
    scope: { siteOrigin: ORIGIN },
    input: "choice",
    options: CONTRACT_CHOICES,
    ...input,
  });
  if (result.status !== "needs_you") throw new Error(result.status);
  return result.task;
}

/** The employer asked once, the person answered for that role alone, and
 * a later Larkspur form asks again in new words (the Namecheap #54 -> #241
 * shape, with the company written two ways). */
function contractorAskedAgain() {
  const store = open();
  const [first, again, other] = running(store, [
    ["Larkspur, Inc.", "Full Stack Engineer", `${ORIGIN}/o/full-stack-engineer-1`],
    ["Larkspur Inc", "Full Stack Engineer", `${ORIGIN}/o/full-stack-engineer-2`],
    ["Meadow Labs", "Backend Engineer", "https://meadow.ats.example.test/o/backend"],
  ]);
  const memory = store.applications.needsYou;
  const earlier = ask(store.applications, first!, {
    key: "contractor-first",
    prompt:
      "How do you feel about joining Larkspur as a remote independent contractor (you invoice monthly and cover your own taxes)?",
  });
  memory.answer({ id: earlier.id, answer: CONTRACT_CHOICES[1]!, remember: false });
  const later = ask(store.applications, again!, {
    key: "contractor-again",
    prompt:
      "This job is remote but hired as an independent contractor: you invoice Larkspur monthly. Which of the three options matches how you want to proceed?",
  });
  const elsewhere = ask(store.applications, other!, {
    key: "contractor-meadow",
    prompt: "Meadow hires contractors. Which option fits you?",
  });
  return { store, memory, earlier, later, elsewhere, first: first!, again: again!, other: other! };
}

it("shows the earlier one-role contractor decision when the same employer asks again", () => {
  const { store, memory, earlier, later, elsewhere, first, again, other } =
    contractorAskedAgain();
  // It was kept to its role: nothing saved for reuse, no employer answer.
  expect(memory.listAnswers({}).total).toBe(0);
  expect(memory.earlierEmployerAnswers(again.id, ORIGIN)).toEqual([]);

  const decision = {
    taskId: earlier.id,
    scope: "one_role_only",
    match: "same_employer_choices",
    roles: [
      { applicationId: first.id, company: "Larkspur, Inc.", title: "Full Stack Engineer" },
    ],
    prompt: earlier.prompt,
    answer: CONTRACT_CHOICES[1],
    options: CONTRACT_CHOICES,
    resolvedAt: anyString,
  };
  const cards = memory.triage();
  const card = [...cards.answerOnce.map((g) => ({ ids: g.taskIds, prior: g.priorDecisions })),
    ...cards.writeUpload.map((i) => ({ ids: [i.task.id], prior: i.priorDecisions }))];
  expect(card.find((c) => c.ids.includes(later.id))?.prior).toEqual([decision]);
  // Another employer offering the same words is not this employer's history.
  expect(card.find((c) => c.ids.includes(elsewhere.id))?.prior).toBeUndefined();
  expect(memory.details(later.id)?.priorDecisions).toEqual([decision]);
  expect(memory.details(elsewhere.id)).not.toHaveProperty("priorDecisions");

  // Apply sees it as dated one-role context, with no source to cite as reuse.
  const forApply = memory.priorOneRoleAnswers(again.id, ORIGIN);
  expect(forApply).toEqual([
    {
      scope: "one_role_only",
      priorRole: { company: "Larkspur, Inc.", title: "Full Stack Engineer" },
      prompt: earlier.prompt,
      answer: CONTRACT_CHOICES[1],
      options: CONTRACT_CHOICES,
      country: "",
      siteOrigin: ORIGIN,
      savedAt: anyNumber,
    },
  ]);
  expect(forApply[0]).not.toHaveProperty("storedFactId");
  expect(memory.priorOneRoleAnswers(other.id, ORIGIN)).toEqual([]);
  // The role that answered is not told its own answer as another role's.
  expect(memory.priorOneRoleAnswers(first.id, ORIGIN)).toEqual([]);

  // Showing it answers nothing: the new question stays open for the person.
  expect(
    store.jobs.sql("SELECT resolved_at FROM needs_you WHERE id=?").get(later.id),
  ).toEqual({ resolved_at: null });
});

it("keeps a narrowed employer answer as one-role history and drops a withdrawn one", () => {
  const store = open();
  const [rosaA, rosaB] = running(store, [
    ["Rosa Software", "Backend Engineer", "https://board.example.test/rosa/jobs/0"],
    ["Rosa Software", "Platform Engineer", "https://board.example.test/rosa/jobs/1"],
  ]);
  const memory = store.applications.needsYou;
  const origin = "https://board.example.test";
  const asked = {
    key: "prior",
    prompt: "Have you previously worked at this company?",
    input: "boolean" as const,
    options: ["Yes", "No"],
    scope: { siteOrigin: origin },
    answerScope: "employer" as const,
  };
  const task = ask(store.applications, rosaA!, asked);
  memory.answerGroup({
    taskIds: [task.id],
    applicationIds: [rosaA!.id],
    answerScope: "employer",
    answer: "Yes",
  });
  memory.changeEmployerAnswer({ taskId: task.id, use: "role" });
  expect(memory.earlierEmployerAnswers(rosaB!.id, origin)).toEqual([]);
  expect(memory.priorOneRoleAnswers(rosaB!.id, origin)).toMatchObject([
    {
      scope: "one_role_only",
      priorRole: { company: "Rosa Software", title: "Backend Engineer" },
      answer: "Yes",
    },
  ]);
  const again = ask(store.applications, rosaB!, asked);
  expect(memory.details(again.id)?.priorDecisions).toMatchObject([
    {
      taskId: task.id,
      scope: "one_role_only",
      match: "same_question",
      roles: [{ applicationId: rosaA!.id, title: "Backend Engineer" }],
      answer: "Yes",
    },
  ]);

  memory.changeEmployerAnswer({ taskId: task.id, use: "withdrawn" });
  expect(memory.priorOneRoleAnswers(rosaB!.id, origin)).toEqual([]);
  expect(memory.details(again.id)).not.toHaveProperty("priorDecisions");
});

it("never lists an answer the person saved for reuse as a one-role decision", () => {
  const store = open();
  const [first, again] = running(store, [
    ["Larkspur, Inc.", "Full Stack Engineer", `${ORIGIN}/o/one`],
    ["Larkspur Inc", "Data Engineer", `${ORIGIN}/o/two`],
  ]);
  const memory = store.applications.needsYou;
  const earlier = ask(store.applications, first!, {
    key: "contractor",
    prompt: "Which contract option fits you?",
  });
  memory.answer({ id: earlier.id, answer: CONTRACT_CHOICES[0]!, remember: true });
  expect(memory.listAnswers({}).total).toBe(1);
  expect(memory.priorOneRoleAnswers(again!.id, ORIGIN)).toEqual([]);
});

// A form service's own UUID names the form, not an employer's opening: an
// agency can send every client's candidates through one `/forms/<UUID>`.
const FORM_UUID = "5f0c2d1e-8a7b-4c3d-9e2f-1a2b3c4d5e6f";
const POSTING_UUID = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

it.each([
  ["/intake/shared-42", "/jobs/7776635"],
  [`/forms/${FORM_UUID}`, `/jobs/${POSTING_UUID}`],
  [`/intake/${FORM_UUID}`, `/postings/${POSTING_UUID}`],
  [`/form/${FORM_UUID}`, `/positions/${POSTING_UUID}`],
])("isolates employer-scoped answers, tasks, and prior role decisions across different employers sharing an ambiguous intake URL (%s) while keeping observed URL evidence, compatible-employer sharing and the unique posting %s", (sharedPath, uniquePath) => {
  const store = open();
  const { jobs, applications } = store;
  const memory = applications.needsYou;
  const agencyOrigin = "https://agency.example.test";
  const sharedIntake = `${agencyOrigin}${sharedPath}`;
  const uniquePosting = `https://boards.ats.example.test${uniquePath}`;

  const [acme, globex, heliosShort, heliosLegal, agencyCopy, directCopy] =
    running(store, [
      ["Acme Robotics", "Backend Engineer", "https://board-a.example.test/jobs/1"],
      ["Globex Analytics", "Data Engineer", "https://board-b.example.test/jobs/2"],
      ["Helios", "Platform Engineer", "https://board-a.example.test/jobs/3"],
      [
        "Helios Operations Limited",
        "Staff Platform Engineer",
        "https://board-b.example.test/jobs/4",
      ],
      ["RecruitCo Agency", "Systems Engineer", "https://board-a.example.test/jobs/5"],
      ["Northwind Cloud", "Systems Engineer", "https://board-b.example.test/jobs/6"],
    ]);

  const observeForm = (
    app: { id: number; jobId: number; attempt: number },
    formUrl: string,
  ) => {
    applications.saveWork(app.id, {
      attempt: app.attempt,
      resumeArtifact: {
        id: `resume_${app.jobId}`,
        jobId: String(app.jobId),
        source: "original_upload",
        fileName: "resume.pdf",
        sourceDocumentId: null,
        exportArtifactId: null,
        filePath: path.resolve(`resume-${app.jobId}.pdf`),
        approvedAt: new Date(0).toISOString(),
      },
      execution: ApplyExecutionResultSchema.parse({
        state: "paused",
        summary: "Waiting on required questions.",
        detail: "Form paused.",
        submittedAt: null,
        outcome: null,
        nextActionLabel: "Answer questions",
        replay: { lastUrl: formUrl },
      }),
      reviewCard: null,
      authorityEnvelopeId: null,
      profileDigest: "digest",
    });
  };

  for (const app of [acme!, globex!, heliosShort!, heliosLegal!]) {
    observeForm(app, sharedIntake);
  }
  for (const app of [agencyCopy!, directCopy!]) {
    observeForm(app, uniquePosting);
  }

  // Observed shared intake URL remains recorded as evidence on both applications.
  const history = applications.history();
  expect(
    history.applications.find((entry) => entry.id === acme!.id)?.recordedUrls,
  ).toContain(sharedIntake);
  expect(
    history.applications.find((entry) => entry.id === globex!.id)?.recordedUrls,
  ).toContain(sharedIntake);

  // Distinct employers on a shared intake URL never share an employer-scoped
  // question card, even when listing URLs are on generic boards.
  const acmeWhy = ask(applications, acme!, {
    key: "why_company",
    prompt: "Why do you want to join this company?",
    input: "text",
    options: [],
    scope: { siteOrigin: agencyOrigin },
    answerScope: "employer",
    pageUrl: sharedIntake,
    reusePrompt: true,
  });
  const acmeOneRole = ask(applications, acme!, {
    key: "contractor-choice",
    prompt: "How do you feel about contracting?",
    scope: { siteOrigin: agencyOrigin },
    pageUrl: sharedIntake,
  });
  const globexWhy = ask(applications, globex!, {
    key: "why_company",
    prompt: "Why do you want to join this company?",
    input: "text",
    options: [],
    scope: { siteOrigin: agencyOrigin },
    answerScope: "employer",
    pageUrl: sharedIntake,
    reusePrompt: true,
  });
  expect(globexWhy.id).not.toBe(acmeWhy.id);

  // Answering Acme's employer-scoped and one-role questions never leaks to Globex.
  memory.answer({
    id: acmeWhy.id,
    answer: "Acme builds autonomous warehouse fleets.",
    remember: false,
    answerScope: "employer",
  });
  memory.answer({
    id: acmeOneRole.id,
    answer: CONTRACT_CHOICES[0]!,
    remember: false,
  });
  expect(memory.earlierEmployerAnswers(globex!.id, agencyOrigin)).toEqual([]);
  expect(memory.priorOneRoleAnswers(globex!.id, agencyOrigin)).toEqual([]);
  expect(
    jobs.sql("SELECT resolved_at FROM needs_you WHERE id=?").get(globexWhy.id),
  ).toEqual({ resolved_at: null });

  // Compatible employer spellings on the same shared intake URL stay matched.
  const heliosWhy = ask(applications, heliosShort!, {
    key: "why_helios",
    prompt: "Why Helios?",
    input: "text",
    options: [],
    scope: { siteOrigin: agencyOrigin },
    answerScope: "employer",
    pageUrl: sharedIntake,
    reusePrompt: true,
  });
  const heliosOneRole = ask(applications, heliosShort!, {
    key: "helios-contract",
    prompt: "Contract terms preference?",
    scope: { siteOrigin: agencyOrigin },
    pageUrl: sharedIntake,
  });
  memory.answer({
    id: heliosWhy.id,
    answer: "Distributed energy platforms.",
    remember: false,
    answerScope: "employer",
  });
  memory.answer({
    id: heliosOneRole.id,
    answer: CONTRACT_CHOICES[1]!,
    remember: false,
  });
  expect(memory.earlierEmployerAnswers(heliosLegal!.id, agencyOrigin)).toEqual([
    expect.objectContaining({
      prompt: "Why Helios?",
      answer: "Distributed energy platforms.",
    }),
  ]);
  expect(memory.priorOneRoleAnswers(heliosLegal!.id, agencyOrigin)).toEqual([
    expect.objectContaining({
      prompt: "Contract terms preference?",
      answer: CONTRACT_CHOICES[1],
    }),
  ]);

  // A unique posting target still links an agency listing and the employer's
  // direct listing for that exact opening.
  const uniqueOrigin = "https://boards.ats.example.test";
  const agencyWhy = ask(applications, agencyCopy!, {
    key: "unique_why",
    prompt: "Why this systems role?",
    input: "text",
    options: [],
    scope: { siteOrigin: uniqueOrigin },
    answerScope: "employer",
    pageUrl: uniquePosting,
  });
  memory.answer({
    id: agencyWhy.id,
    answer: "Low-latency storage work.",
    remember: false,
    answerScope: "employer",
  });
  expect(memory.earlierEmployerAnswers(directCopy!.id, uniqueOrigin)).toEqual([
    expect.objectContaining({
      prompt: "Why this systems role?",
      answer: "Low-latency storage work.",
    }),
  ]);
});
