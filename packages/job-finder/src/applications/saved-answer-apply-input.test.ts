/**
 * What a later application's Apply model is given after the person answered
 * in Needs you and the app restarted: the saved record with the fact it
 * answers, the person's Albania rule, an employer's own answer marked with
 * where it was given, and the CV-complete setting. The scripted model only
 * reads; every decision on the page stays the model's (ADR 0079). Synthetic
 * employers and applicant only.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  buildApplyFormObservation,
  runApplyAgent,
  type ApplyPageHands,
} from "@nestor/browser-agent";
import { CandidateProfileSchema, type FoundJob } from "@nestor/contracts";
import {
  createApplicationStore,
  readSavedApplicationAnswers,
} from "@nestor/db/applications";
import {
  approveOriginalResumesForTests,
  createProfileStore,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { afterEach, expect, test } from "vitest";
import { describeFormQuestion } from "./questions";

const at = "2026-12-16T09:00:00.000Z";
const stores: JobStore[] = [];
const folders: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.db.isOpen) store.close();
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});

function open(file: string) {
  const jobs = openJobStore(file);
  stores.push(jobs);
  return { jobs, apps: createApplicationStore(jobs) };
}

const listing = (company: string, i: number): FoundJob => ({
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
});

/** One Apply turn on an empty form; returns what the model was sent. */
async function modelInput(
  jobs: JobStore,
  company: string,
  options: { workHistoryComplete?: boolean } = {},
) {
  const apps = createApplicationStore(jobs);
  const profile = CandidateProfileSchema.parse({
    id: "candidate_test",
    yearsExperience: 7,
    firstName: "Robin",
    lastName: "Test",
    fullName: "Robin Test",
    baseResume: { id: "resume_test", fileName: "resume.txt", uploadedAt: at },
    applicationFacts: createProfileStore(jobs).read().applicationFacts,
  });
  const url = `https://${company.toLowerCase()}.example.test/apply`;
  const page = {
    url,
    title: "Apply",
    bodyText: "Apply for the role",
    controls: [],
    links: [],
    headings: [],
    clickables: [],
    openedTabs: [],
    loading: false,
    validationErrors: [],
    stepLabel: null,
    actions: [],
  };
  let sent = "";
  await runApplyAgent(
    {
      hands: {
        observe: () => Promise.resolve(buildApplyFormObservation(page, at)),
      } as ApplyPageHands,
      now: () => new Date(at),
      siteLabel: company,
      authority: {
        mode: "autonomous_submit",
        submitAuthorized: true,
        preApprovedAttestationKinds: [],
        salaryDisclosure: "answer_from_profile",
        allowedOrigins: [new URL(url).origin],
        ...(options.workHistoryComplete ? { workHistoryComplete: true } : {}),
      },
      sources: {
        history: apps.history(),
        profile,
        resumeText: null,
        posting: {
          company,
          title: "Backend Engineer",
          location: "Remote",
          description: "Listing",
        },
        documents: [],
        reusableAnswers: [],
      },
      application: {
        jobId: "1",
        applicationId: "later",
        applicationRecordId: "application_later",
        startingUrl: url,
      },
      intermediateWritesAuthorized: true,
      // As application-service does: the complete library, read each turn.
      readReusableAnswers: () =>
        Promise.resolve(readSavedApplicationAnswers(jobs)),
    },
    {
      chatWithTools: (messages) => {
        sent = messages.map((message) => message.content).join("\n");
        return Promise.resolve({
          content: "",
          appendOnlyHistory: true,
          toolCalls: [
            {
              id: "call_1",
              type: "function",
              function: {
                name: "finish",
                arguments: '{"reason":"Read only","forPerson":[]}',
              },
            },
          ],
        });
      },
    },
  );
  return sent;
}

/** The JSON records in the saved-answers block the model reads. */
function savedRecords(sent: string) {
  const line = sent
    .split("\n")
    .find((text) => text.startsWith('[{"context"'));
  return line
    ? (JSON.parse(line) as Array<{
        question: string;
        answer: string;
        storedFactId: string;
        optionFallback?: unknown;
        context?: { factKey?: string; scope?: string };
      }>)
    : [];
}

test("answers given once in Needs you reach a later application's Apply model after a restart", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "nestor-apply-input-"));
  folders.push(folder);
  const file = path.join(folder, "job-finder.sqlite");
  let { jobs, apps } = open(file);
  const { added } = jobs.saveFoundJobs({
    searchId: "search",
    jobs: ["Acme Robotics", "Globex", "Deel"].map(listing),
  });
  approveOriginalResumesForTests(jobs, added);
  apps.applyJobs({ selection: { ids: added } });
  const [acme, globex, deel] = added.map(() => apps.claimNext()!);
  const ask = (
    row: { id: number; attempt: number; jobId: number },
    question: {
      prompt: string;
      options?: string[];
      factKey?: string;
      answerScope?: "global" | "employer";
    },
  ) => {
    // The key and input as application-service derives them.
    const known = describeFormQuestion(
      {
        id: "field",
        prompt: question.prompt,
        kind: "other",
        answerControlType: question.options ? "select" : "text",
        answerOptions: question.options ?? [],
        isRequired: true,
      } as never,
      { id: row.jobId, location: "Remote" },
    );
    const result = apps.needsYou.request(
      {
        applicationId: row.id,
        attempt: row.attempt,
        fieldKey: "field",
        kind: "question",
        key: known.key,
        scope: { siteOrigin: "https://job-boards.example.test" },
        prompt: question.prompt,
        input: known.input,
        options: known.options,
        reusePrompt: known.reusePrompt,
        askReason: { kind: "no_source", detail: "Not in the facts." },
        ...(question.factKey ? { factKey: question.factKey } : {}),
        ...(question.answerScope ? { answerScope: question.answerScope } : {}),
      },
      { reuseAnswers: false, degradeOnConflict: true },
    );
    if (result.status !== "needs_you") throw new Error(result.status);
    return result.task;
  };
  const pay = ask(acme!, {
    prompt: "What are your salary expectations?",
    factKey: "salary_expectation_eur_gross_year",
    answerScope: "global",
  });
  const python = ask(globex!, {
    prompt: "What is your Python expertise level?",
    options: ["Basic", "Intermediate", "Advanced", "Expert"],
    factKey: "python_proficiency_level",
    answerScope: "global",
  });
  const prior = ask(deel!, {
    prompt: "Have you previously worked for Deel?",
    options: ["Yes", "No"],
  });
  for (const [task, answer] of [
    [pay, "45000"],
    [python, "Advanced"],
  ] as const)
    apps.needsYou.answerGroup({
      taskIds: [task.id],
      answer,
      answerScope: "global",
      profileTarget: null,
    });
  apps.needsYou.answerGroup({
    taskIds: [prior.id],
    answer: "No",
    answerScope: "employer",
    applicationIds: [deel!.id],
  });
  const country = apps.needsYou.remember({
    key: "country_of_residence",
    scope: {},
    prompt: "Country of residence",
    input: "text",
    options: [],
    answer: "Kosovo",
  });
  apps.needsYou.saveAnswer({
    id: country.id,
    answer: "Kosovo",
    optionFallback: {
      primary: "Kosovo",
      fallback: "Albania",
      whenNeitherOffered: "skip_application",
    },
  });

  // Quit and start the app again; a new employer's form opens.
  jobs.close();
  ({ jobs, apps } = open(file));
  const sent = await modelInput(jobs, "Initech");
  const records = savedRecords(sent);
  expect(records).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        question: "What are your salary expectations?",
        answer: "45000",
        context: expect.objectContaining({
          scope: "global",
          factKey: "salary_expectation_eur_gross_year",
        }) as unknown,
        storedFactId: expect.stringMatching(/^answerLibrary\.form_answer_\d+$/u) as unknown,
      }),
      expect.objectContaining({
        question: "What is your Python expertise level?",
        answer: "Advanced",
        context: expect.objectContaining({
          factKey: "python_proficiency_level",
        }) as unknown,
      }),
      expect.objectContaining({
        question: "Country of residence",
        answer: "Kosovo",
        optionFallback: {
          primary: "Kosovo",
          fallback: "Albania",
          whenNeitherOffered: "skip_application",
        },
      }),
    ]),
  );
  // The fact names tell a later form which pay or skill each answer is.
  expect(sent).toContain(
    "context.factKey names the fact the question asked, with its conditions",
  );
  expect(sent).toContain(
    "The same currency and tax basis over another period is the same figure converted",
  );
  expect(sent).toMatch(
    /never paste a foreign-currency answer like EUR .*INR\/Lacs/u,
  );
  expect(sent).toContain(
    "optionFallback is the person's rule for a choice list asking that fact",
  );
  // Deel's own question stays a fact about Deel, read with where it was given.
  expect(sent).toContain(
    'Asked by Deel for Backend Engineer 2: \\"Have you previously worked for Deel?\\" (choices: Yes | No) — answered: No',
  );
  expect(sent).toContain(
    "At the same employer it answers the same question again unless this role's terms differ. At another employer use it only when it is equally true there",
  );
  expect(records.some((record) => record.question.includes("Deel"))).toBe(
    false,
  );

  // Under the opt-in CV-complete setting, an employer missing from the CV
  // is the setting's No; the model is told so alongside the same facts.
  const complete = await modelInput(jobs, "Initech", {
    workHistoryComplete: true,
  });
  expect(complete).toContain(
    "Work history COMPLETE (setting): answer No to having worked at an employer absent from it, without asking.",
  );
  expect(savedRecords(complete)).toHaveLength(records.length);
});
