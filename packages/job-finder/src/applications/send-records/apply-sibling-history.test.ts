import { StatementSync } from "node:sqlite";
import {
  buildApplyFormObservation,
  runApplyAgent,
  type ApplyPageHands,
} from "@nestor/browser-agent";
import {
  CandidateProfileSchema,
  SubmissionOutcomeRecordSchema,
  type ReceiptCheck,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import {
  createApplicationStore,
  readSavedApplicationAnswers,
} from "@nestor/db/applications";
import {
  approveOriginalResumesForTests,
  openJobStore,
} from "@nestor/db/job-store";
import { expect, onTestFinished, test, vi } from "vitest";
import { createApplyHistoryReader } from "../application-service";

const origin = "https://intake.example.test";
const target = origin + "/northwind/jobs/76234";
const company = "Northwind Tools";
const at = "2026-10-26T09:00:00.000Z";
const profile = CandidateProfileSchema.parse({
  yearsExperience: 8,
  id: "candidate_test",
  firstName: "Robin",
  lastName: "Test",
  fullName: "Robin Test",
  baseResume: { id: "resume_test", fileName: "resume.txt", uploadedAt: at },
});
const choice = {
  question: "Which opening?",
  answer: "ORCHARD-4409",
  source: "chosen",
  written: true,
};
const review = {
  siteLabel: company,
  preparedAt: at,
  pageUrl: origin + "/forms/87453",
  answers: [
    choice,
    {
      ...choice,
      control: "text",
      question: "Contact",
      answer: "PRIVATE_CONTACT",
    },
    {
      ...choice,
      control: "select",
      question: "Verification code",
      answer: "PRIVATE_CODE",
    },
    {
      ...choice,
      control: "radio",
      written: false,
      question: "Applicant",
      answer: "Robin Test",
    },
    {
      ...choice,
      control: "long_text",
      question: "Letter",
      answer: "PRIVATE_LETTER",
    },
  ],
};

function setup() {
  const jobs = openJobStore(":memory:");
  onTestFinished(() => jobs.close());
  const apps = createApplicationStore(jobs);

  const { added } = jobs.saveFoundJobs({
    searchId: "test",
    jobs: ["Accountant", "Engineer"].map((title, i) => ({
      title,
      company,
      location: "Remote",
      workModes: ["remote"],
      url: "https://board.example.test/jobs/" + (71001 + i),
      applyUrl: null,
      sourceId: "synthetic",
      sourceLabel: "Test",
      sourceJobId: "external-" + i,
      postedAt: null,
      salaryText: null,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      seniority: null,
      employmentType: null,
      summary: null,
      description: "Synthetic listing " + i,
    })),
  });
  approveOriginalResumesForTests(jobs, added);
  apps.applyJobs({ selection: { ids: added } });
  const a = apps.claimNext()!,
    b = apps.claimNext()!;
  jobs
    .sql("UPDATE jobs SET apply_url=? WHERE id=?")
    .run(origin + "/regional/jobs/76234", a.jobId);
  jobs.sql("UPDATE jobs SET apply_url=? WHERE id=?").run(target, b.jobId);
  jobs
    .sql(
      `INSERT INTO application_details(application_id,attempt,resume_artifact_json,profile_digest,review_json)
    VALUES(?, ?, '{}', 'synthetic', ?)`,
    )
    .run(a.id, a.attempt, JSON.stringify(review));

  function recordLedger(
    outcome: SubmissionOutcomeRecord["outcome"],
    summary: string,
    receiptCheck?: ReceiptCheck,
    key = "A",
  ) {
    const identity = {
      preflightId: "pre_" + key,
      idempotencyKey: "press_" + key,
      authorityEnvelopeId: "auth",
      authorityRevision: 1,
      jobId: String(a.jobId),
      applicationRecordId: "application_" + a.id,
      runId: "application_run_" + a.id,
      resultId: "application_" + a.id + "_attempt_" + a.attempt,
    };
    const receipt = SubmissionOutcomeRecordSchema.parse({
      ...identity,
      id: identity.idempotencyKey + "_" + summary,
      outcome,
      attemptedAt: at,
      verifiedAt: outcome === "outcome_uncertain" ? null : at,
      evidence: [
        {
          id: "ev",
          kind: "operator_confirmation",
          observedAt: at,
          destination: { origin, safePath: "/response/receipt" },
          artifactRefId: null,
          summary,
          receiptCheck,
        },
      ],
      retry: {
        eligible: false,
        blockReason:
          outcome === "submitted"
            ? "submission_confirmed"
            : outcome === "not_submitted"
              ? "policy_decision"
              : "outcome_uncertain",
      },
    });
    jobs
      .sql("INSERT INTO send_outcomes(id,job_id,value) VALUES(?,?,?)")
      .run(receipt.id, receipt.jobId, JSON.stringify(receipt));
    const pointer = {
      ...identity,
      status: outcome === "outcome_uncertain" ? outcome : "resolved",
      id: "key_" + key,
      outcomeId: receipt.id,
      outcome,
      revision: 1,
      createdAt: at,
      updatedAt: at,
      armedAt: at,
      revokedAt: null,
    };
    jobs
      .sql(
        "INSERT INTO send_keys VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
      )
      .run(
        pointer.id,
        identity.idempotencyKey,
        identity.preflightId,
        JSON.stringify(pointer),
      );
    return receipt;
  }

  function record(...args: Parameters<typeof recordLedger>) {
    const receipt = recordLedger(...args);
    const { outcome } = receipt;
    jobs
      .sql(
        "UPDATE applications SET state=?, submitted_at=?,submission_outcome_json=? WHERE id=?",
      )
      .run(
        outcome === "submitted"
          ? "submitted"
          : outcome === "not_submitted"
            ? "stopped"
            : "uncertain",
        outcome === "submitted" ? Date.parse(at) : null,
        JSON.stringify(receipt),
        a.id,
      );
  }

  async function inspect(
    changes: ((page: { url: string }) => void)[] = [],
    beforeOpen?: () => void,
  ) {
    const history = apps.history();
    const turns: string[] = [];
    beforeOpen?.();
    const page = {
      url: target,
      title: "Application",
      bodyText: "Apply for the role",
      controls: [],
      links: [],
      headings: [],
      clickables: [],
      openedTabs: [],
      loading: false,
      validationErrors: [],
      stepLabel: null,
      actions: [
        {
          index: 0,
          label: "Submit application",
          visible: true,
          disabled: false,
        },
      ],
    };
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
          salaryDisclosure: "pause_for_user",
          allowedOrigins: [origin],
        },
        sources: {
          history,
          profile,
          resumeText: null,
          posting: {
            company,
            title: b.title,
            location: b.location,
            description: "Listing",
          },
          documents: [],
          reusableAnswers: [],
        },
        application: {
          jobId: String(b.jobId),
          applicationId: "test",
          applicationRecordId: "application_" + b.id,
          startingUrl: target,
        },
        intermediateWritesAuthorized: true,
        readReusableAnswers: () =>
          Promise.resolve(readSavedApplicationAnswers(jobs)),
        readApplicationHistory: createApplyHistoryReader(apps, company),
      },
      {
        chatWithTools: (messages, tools) => {
          expect(tools.map((t) => t.function.name)).toContain(
            "submit_application",
          );
          const change = changes[turns.length];
          turns.push(messages.map((m) => m.content).join("\n"));
          change?.(page);
          return Promise.resolve({
            content: "",
            appendOnlyHistory: true,
            toolCalls: [
              {
                id: "call_" + turns.length,
                type: "function",
                function: {
                  name: change ? "observe" : "finish",
                  arguments: change ? "{}" : '{"reason":"Done","forPerson":[]}',
                },
              },
            ],
          });
        },
      },
    );
    expect(turns).toHaveLength(changes.length + 1);
    return turns.map((text) => {
      const line = text
        .split("Facts for this application.")
        .at(-1)!
        .split("\n")[1]!;
      const facts = JSON.parse(line) as {
        currentApplication: { url: string };
        sameEmployerHistory: {
          state: string;
          url: string;
          matchingUrls: unknown[];
          reviewChoices?: {
            question: string;
            answer: string;
            roleLocation: string;
          }[];
          submissionOutcome: { outcome: string };
        }[];
        alreadySentToEmployer?: { samePostingUrl?: boolean }[];
        unresolvedPriorSends?: unknown[];
      };
      return { text, facts };
    });
  }
  return { jobs, apps, a, b, inspect, record, recordLedger };
}

test("a concurrent form sees a newly opened question and stops seeing it after the answer", async () => {
  const { apps, a, inspect } = setup();
  const turns = await inspect([
    () => {
      apps.needsYou.request({
        applicationId: a.id,
        attempt: a.attempt,
        fieldKey: "events",
        kind: "question",
        key: "events",
        scope: {},
        prompt: "Can you travel for two company meetings each year?",
        input: "boolean",
        options: ["Yes", "No"],
        answerScope: "employer",
      });
    },
    () => {
      const task = apps.needsYou.list().rows[0]!;
      apps.needsYou.answer({ id: task.id, answer: "Yes", remember: false });
    },
  ]);
  const open = turns.map(({ text }) => {
    const line = text.split(
      "Open Needs you questions (openNeedsYouQuestions,",
    )[1];
    return line ? (JSON.parse(line.split("\n")[1]!) as unknown[]) : [];
  });
  expect(open[0]).toEqual([]);
  expect(open[1]).toMatchObject([
    {
      prompt: "Can you travel for two company meetings each year?",
      answerScope: "employer",
      applications: [{ id: a.id }],
    },
  ]);
  expect(open[2]).toEqual([]);
});

test("two forms resumed from one question retain their own listing and selection", async () => {
  const { apps, a, b, inspect } = setup();
  for (const row of [a, b])
    apps.needsYou.request({
      applicationId: row.id,
      attempt: row.attempt,
      fieldKey: "sponsorship",
      kind: "question",
      key: "sponsorship",
      scope: { country: "US" },
      prompt: "Will you need visa sponsorship?",
      input: "boolean",
      options: [],
    });
  const task = apps.needsYou.list().rows[0]!;
  const [waiting, resumed] = await inspect([
    () => {
      expect(
        apps.needsYou.answer({ id: task.id, answer: "No", remember: true }),
      ).toEqual({
        resolved: true,
        queued: 2,
      });
      expect(apps.claimNext()?.id).toBe(a.id);
      expect(apps.claimNext()?.id).toBe(b.id);
    },
  ]);
  expect(waiting!.facts.sameEmployerHistory[0]).toMatchObject({
    id: a.id,
    state: "needs_you",
    openSteps: [{ taskId: task.id }],
  });
  expect(resumed!.facts.sameEmployerHistory[0]).toMatchObject({
    id: a.id,
    state: "running",
  });
  expect(resumed!.facts.sameEmployerHistory[0]!.reviewChoices).toContainEqual({
    roleLocation: "Remote",
    question: choice.question,
    answer: choice.answer,
  });
  expect(resumed!.facts.sameEmployerHistory[0]).not.toHaveProperty("openSteps");
  expect(resumed!.facts.currentApplication).toMatchObject({
    id: b.id,
    applyUrl: target,
  });
});

test("a new receipt does not displace an earlier saved-answer update", async () => {
  const { jobs, record, inspect } = setup();
  const [, second, third] = await inspect([
    () =>
      jobs
        .sql(
          "INSERT INTO form_answers(answer_key,country,site_origin,prompt,answer,input,options_json,updated_at) VALUES('skill','','','Primary skill','NEW_FACT','text','[]',?)",
        )
        .run(Date.parse(at)),
    () => record("submitted", "NEW_SIBLING_RECEIPT"),
  ]);
  expect(second!.text).toContain("NEW_FACT");
  expect(third!.text).toContain("NEW_FACT");
  expect(third!.text).toContain("NEW_SIBLING_RECEIPT");
});

test("a sibling sees the intended form, then the ledger receipt before the running row settles", async () => {
  const { a, apps, inspect, recordLedger } = setup();
  const step = { label: null, index: null, total: null };
  const [, pending, confirmed] = await inspect([
    () => {
      apps.saveAttemptProgress(a.id, a.attempt, {
        pageUrl: target,
        step,
        filledFields: [],
        uploadedFiles: [],
        sends: [
          {
            sendCallId: "press_A",
            review: {
              ...review,
              pageUrl: target,
              answers: [],
              attachments: [],
              letter: null,
              waitingOnYou: [],
            },
            observation: {
              pageUrl: target,
              step,
              headings: [],
              answeredFields: [],
              missingRequiredFields: [],
              invalidFields: [],
            },
          },
        ],
      });
    },
    () => recordLedger("submitted", "JUST_COMMITTED"),
  ]);
  expect(pending!.facts.sameEmployerHistory[0]).toMatchObject({
    state: "running",
    sendForms: [{ sendCallId: "press_A", pageUrl: target }],
  });
  expect(pending!.facts.alreadySentToEmployer ?? []).toEqual([]);
  expect(confirmed!.facts.sameEmployerHistory[0]).toMatchObject({
    state: "running",
    submissionOutcome: { outcome: "submitted" },
  });
  expect(confirmed!.facts.alreadySentToEmployer).toMatchObject([
    { applicationId: a.id },
  ]);
  expect(confirmed!.text).toContain("JUST_COMMITTED");
});

test("the next decision sees a sibling send and its correction without replaying obsolete evidence", async () => {
  const { a, record, inspect } = setup();
  const [opening, sent, corrected] = await inspect([
    () => record("submitted", "SIBLING_CONFIRMED"),
    () => record("not_submitted", "PERSON_CORRECTION"),
  ]);
  expect(opening!.facts.sameEmployerHistory[0]!.state).toBe("running");
  expect(sent!.facts.alreadySentToEmployer).toMatchObject([
    { applicationId: a.id },
  ]);
  expect(sent!.text).toContain("SIBLING_CONFIRMED");
  expect(corrected!.facts.alreadySentToEmployer ?? []).toEqual([]);
  expect(
    corrected!.facts.sameEmployerHistory[0]!.submissionOutcome.outcome,
  ).toBe("not_submitted");
  expect(corrected!.text).toContain("PERSON_CORRECTION");
  expect(corrected!.text).not.toContain("SIBLING_CONFIRMED");
});

test("a correction while the form opens replaces the entire opening snapshot", async () => {
  const { record, inspect } = setup();
  record("submitted", "EARLY_CONFIRMATION");
  const [first] = await inspect([], () =>
    record("not_submitted", "LATE_CORRECTION"),
  );
  expect(first!.text).toContain("LATE_CORRECTION");
  expect(first!.text).not.toContain("EARLY_CONFIRMATION");
  expect(first!.facts.alreadySentToEmployer ?? []).toEqual([]);
});

test("an older shared form under a different employer label retains both board IDs and the selected role", async () => {
  const { jobs, a, record, inspect } = setup();
  jobs
    .sql("UPDATE jobs SET company='Orchard Staffing', apply_url=? WHERE id=?")
    .run(target, a.jobId);
  record("submitted", "AGENCY_RECEIPT");
  jobs
    .sql(
      `INSERT INTO jobs(title, company, location, url, found_at, seen_at, stage, stage_at, source_label)
    SELECT 'Editor', 'Publisher', 'Remote', 'https://other.test/jobs/'||value, 1, 1, 'found', 1, 'test' FROM json_each(?)`,
    )
    .run(JSON.stringify(Array.from({ length: 24 }, (_, i) => i)));
  jobs
    .sql(
      `INSERT INTO applications(job_id,mode,state,attempt,queued_at,updated_at)
    SELECT id,'autonomous_submit','stopped',1,1,1 FROM jobs WHERE title='Editor'`,
    )
    .run();
  const [first] = await inspect();
  expect(first!.facts.alreadySentToEmployer).toMatchObject([
    { applicationId: a.id, samePostingUrl: true, sameTitle: false },
  ]);
  expect(first!.facts.sameEmployerHistory[0]).toMatchObject({
    company: "Orchard Staffing",
    applyUrl: target,
  });
  expect(first!.facts.sameEmployerHistory[0]!.url).not.toBe(
    first!.facts.currentApplication.url,
  );
  for (const data of [
    "AGENCY_RECEIPT",
    "external-0",
    "external-1",
    "ORCHARD-4409",
  ])
    expect(first!.text).toContain(data);
  expect(first!.text).not.toMatch(
    /PRIVATE_CONTACT|PRIVATE_LETTER|PRIVATE_CODE/,
  );
  expect(JSON.stringify(first!.facts.sameEmployerHistory)).not.toContain(
    "Robin Test",
  );
  expect(first!.facts.sameEmployerHistory[0]!.matchingUrls).toContainEqual({
    url: target,
    current: ["form"],
    previous: ["form"],
  });
});

test("a shared alternate form sighting is visible without its credentials", async () => {
  const { jobs, a, b, inspect, record } = setup();
  for (const id of [a.jobId, b.jobId])
    jobs
      .sql(
        "INSERT INTO job_sightings VALUES(?,?,'alias.example.test','alternate','Alternate',?,?)",
      )
      .run(
        id,
        "https://alias.example.test/jobs/" + id,
        "https://jobs.example.test/careers/92836?token=SECRET_URL",
        Date.parse(at),
      );
  record("submitted", "UNIQUE_RECEIPT");
  const [first] = await inspect();
  expect(first!.facts.alreadySentToEmployer?.[0]?.samePostingUrl).toBe(true);
  expect(first!.facts.sameEmployerHistory[0]!.matchingUrls).toContainEqual({
    url: "https://jobs.example.test/careers/92836",
    current: ["form"],
    previous: ["form"],
  });
  expect(first!.text).not.toContain("SECRET_URL");
});

test("a pre-press selection and later investigation stay with the uncertain call", async () => {
  const { a, apps, record, inspect } = setup();
  const step = { label: null, index: null, total: null };
  const pageUrl = origin + "/intake/86454";
  apps.saveAttemptProgress(a.id, a.attempt, {
    pageUrl,
    step,
    filledFields: [],
    uploadedFiles: [],
    filledValues: [{ field: "Contact", value: "PRIVATE_PROGRESS" }],
    sends: [
      {
        sendCallId: "press_A",
        review: {
          ...review,
          pageUrl,
          answers: [
            {
              ...choice,
              control: "select",
              answer: "SENT_SELECTION_5113",
              groundedIn: [],
            },
          ],
          attachments: [],
          letter: null,
          waitingOnYou: [],
        },
        press: {
          issued: true,
          outcome: "outcome_uncertain",
          reason: "ISSUED_NO_ACK",
        },
        observation: {
          pageUrl,
          step,
          headings: ["Application"],
          answeredFields: ["Position"],
          missingRequiredFields: [],
          invalidFields: [],
        },
      },
    ],
  });
  record("outcome_uncertain", "PENDING_RECEIPT");
  const [, second] = await inspect([
    () =>
      record("outcome_uncertain", "CHECKED_RECEIPT", {
        automatic: true,
        investigations: [
          {
            channel: "employer_site",
            result: "inconclusive",
            observedPage: { origin, safePath: "/history/13245" },
          },
        ],
      }),
  ]);
  expect(second!.facts.unresolvedPriorSends?.[0]).toMatchObject({
    applicationId: a.id,
  });
  for (const fact of [
    pageUrl,
    "SENT_SELECTION_5113",
    "ISSUED_NO_ACK",
    "/history/13245",
    "press_A",
    "CHECKED_RECEIPT",
  ])
    expect(second!.text).toContain(fact);
  expect(second!.text).not.toMatch(/PRIVATE_PROGRESS|PENDING_RECEIPT/);
});

test("a correction supersedes only its own press on a shared form", async () => {
  const { jobs, a, record, inspect } = setup();
  jobs
    .sql("UPDATE jobs SET company='Agency', apply_url=? WHERE id=?")
    .run(target, a.jobId);
  record("submitted", "FIRST_PRESS");
  record("outcome_uncertain", "PENDING_SECOND", undefined, "B");
  const [before, after] = await inspect([
    () => record("not_submitted", "SECOND_CORRECTION", undefined, "B"),
  ]);
  expect(before!.facts.unresolvedPriorSends).toMatchObject([
    { applicationId: a.id },
  ]);
  expect(after!.facts.unresolvedPriorSends ?? []).toEqual([]);
  expect(after!.facts.alreadySentToEmployer).toMatchObject([
    { applicationId: a.id },
  ]);
  expect(after!.text).toContain("FIRST_PRESS");
  expect(after!.text).toContain("SECOND_CORRECTION");
  expect(after!.text).not.toContain("PENDING_SECOND");
});

test("a redirect during Apply brings a different board's exact form and receipt into view", async () => {
  const { jobs, a, record, inspect } = setup();
  jobs.sql("UPDATE jobs SET company='Agency' WHERE id=?").run(a.jobId);
  record("submitted", "REDIRECT_RECEIPT");
  const [first, next] = await inspect([
    (page) => {
      page.url = review.pageUrl + "?token=SECRET_REDIRECT";
    },
  ]);
  expect(first!.text).not.toContain("REDIRECT_RECEIPT");
  expect(next!.facts.alreadySentToEmployer).toMatchObject([
    { applicationId: a.id, samePostingUrl: true },
  ]);
  expect(next!.text).toContain("REDIRECT_RECEIPT");
  expect(JSON.stringify(next!.facts)).not.toContain("SECRET_REDIRECT");
});

test("the effective pointer replaces a stale submitted projection and rolls back with the ledger", () => {
  const { jobs, a, apps, record } = setup();
  record("not_submitted", "CORRECTION");
  record("submitted", "OLD");
  const snapshot = () =>
    apps.applyHistory().history.applications.find((row) => row.id === a.id)!;
  const original = snapshot();
  expect(() =>
    jobs.transaction(() => {
      jobs
        .sql(
          "UPDATE send_keys SET value=json_set(value,'$.outcomeId','press_A_CORRECTION','$.outcome','not_submitted')",
        )
        .run();
      expect(snapshot().submissionOutcome).toMatchObject({
        outcome: "not_submitted",
        evidence: [{ summary: "CORRECTION" }],
      });
      throw new Error("rollback");
    }),
  ).toThrow("rollback");
  expect(snapshot()).toEqual(original);
});

test("at 670 applications and 10k jobs unchanged decisions and unrelated typing read only revision stamps", async () => {
  const { jobs, apps, b, record } = setup();
  jobs
    .sql(
      `INSERT INTO jobs(title, company, location, url, found_at, seen_at, stage, stage_at, source_label)
    SELECT 'Editor', 'Publisher', 'Remote', 'https://other.test/jobs/'||value, 1, 1, 'found', 1, 'test'
    FROM json_each(?)`,
    )
    .run(JSON.stringify(Array.from({ length: 9998 }, (_, i) => i)));
  jobs
    .sql(
      `INSERT INTO applications(job_id,mode,state,attempt,queued_at,updated_at)
    SELECT id,'autonomous_submit','stopped',1,1,1 FROM jobs WHERE title='Editor' LIMIT 668`,
    )
    .run();
  jobs
    .sql(
      `INSERT INTO job_keys SELECT 'id:other:'||id, id FROM jobs WHERE title='Editor'`,
    )
    .run();
  jobs
    .sql(
      `INSERT INTO job_sightings SELECT id,url,'other.test','other','Other',NULL,1 FROM jobs WHERE title='Editor'`,
    )
    .run();
  const read = createApplyHistoryReader(apps, company);
  const first = await read(origin);
  expect(first.history.applications).toHaveLength(670);
  apps.saveAttemptProgress(b.id, b.attempt, {
    pageUrl: target,
    step: { label: null, index: null, total: null },
    filledFields: ["Name"],
    uploadedFiles: [],
  });
  const gets = vi.spyOn(StatementSync.prototype, "get");
  const reads = vi.spyOn(StatementSync.prototype, "all");
  try {
    expect(await read(origin)).toBe(first);
    expect(gets.mock.calls.length).toBeLessThanOrEqual(2);
    expect(reads).not.toHaveBeenCalled();
  } finally {
    gets.mockRestore();
    reads.mockRestore();
  }
  record("submitted", "SIBLING");
  const next = await read(origin);
  expect(next.priorSiteSendOutcomes).toMatchObject([
    { outcome: "submitted", evidence: ["SIBLING"] },
  ]);
});
