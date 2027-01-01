import type { JobFinderAiClient } from "@nestor/ai-providers";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  ApplicationAuthorityEnvelopeSchema,
  SubmissionIdempotencyRecordSchema,
  SubmissionOutcomeRecordSchema,
  serializeApplicationAuthorityDecisionPolicyForDigest,
  type ApplyExecutionResult,
  type FoundJob,
  type RawApplyPage,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  createResumeStore,
  createSendGuards,
  openJobStore,
} from "@nestor/db/job-store";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import { currentSendOutcomes } from "../applying/sending/current-send-outcomes";
import { createSeed } from "../test-fixtures";
import {
  applicationIdentity,
  createApplicationService,
  createApplyHistoryReader,
} from "./application-service";
import { settleAllUnsettledApplicationSends } from "./receipts/uncertain-send-settlement";
import { reopenConfirmedSend } from "./page-handoffs/reopen-confirmed-send";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function scriptedAiClient(
  calls: ReadonlyArray<{
    name: string;
    args:
      | Record<string, unknown>
      | ((
          messages: ReadonlyArray<{ role: string; content?: unknown }>,
        ) => Record<string, unknown>);
    id?: string;
  }>,
): JobFinderAiClient {
  let index = 0;
  return {
    getStatus: () => ({
      provider: "openai",
      model: "gpt-test",
      ready: true,
      configured: true,
      modelContextWindowTokens: 64_000,
    }),
    chatWithTools: vi.fn(
      (messages: ReadonlyArray<{ role: string; content?: unknown }>) => {
        const next = calls[index++];
        if (!next) {
          const lastTool = messages.filter((m) => m.role === "tool").at(-1);
          return Promise.reject(
            new Error(
              `Unexpected model turn #${index}; last tool result: ${JSON.stringify(lastTool)}`,
            ),
          );
        }
        const resolvedArgs =
          typeof next.args === "function" ? next.args(messages) : next.args;
        return Promise.resolve({
          content: "",
          toolCalls: [
            {
              id: next.id ?? `tool_${index}`,
              type: "function" as const,
              function: {
                name: next.name,
                arguments: JSON.stringify(resolvedArgs),
              },
            },
          ],
        });
      },
    ),
  } as unknown as JobFinderAiClient;
}

function makeRawPage(overrides: Partial<RawApplyPage> = {}): RawApplyPage {
  return {
    url: "https://replica.test/jobs/0/apply",
    title: "Apply for Senior Engineer",
    bodyText: "Complete your application form below.",
    headings: [{ level: 1, text: "Apply" }],
    controls: [
      {
        index: 0,
        tagName: "input",
        inputType: "text",
        role: "",
        id: "location",
        name: "location",
        label: "Location",
        groupLabel: "",
        placeholder: "",
        autocomplete: "",
        required: true,
        invalid: false,
        validationMessage: "",
        disabled: false,
        readOnly: false,
        visible: true,
        value: "Berlin, Germany",
        checked: false,
        multiple: false,
        options: [],
        selectedOptionLabel: "",
        formIndex: 0,
      },
    ],
    actions: [
      {
        index: 0,
        label: "Submit application",
        submitsForm: true,
        formIndex: 0,
        disabled: false,
        visible: true,
      },
    ],
    clickables: [],
    links: [],
    openedTabs: [],
    validationErrors: [],
    stepLabel: null,
    loading: false,
    tabs: [
      {
        id: "primary",
        url: overrides.url ?? "https://replica.test/jobs/0/apply",
        title: "Apply",
        active: true,
        primary: true,
      },
    ],
    ...overrides,
  };
}

async function setupUnmockedEnv(options: {
  rawPage: RawApplyPage;
  aiClient: JobFinderAiClient;
  clickElementSpy?: ReturnType<typeof vi.fn>;
  jobCount?: number;
}) {
  const dir = await mkdtemp(path.join(tmpdir(), "nestor-uncertain-e2e-"));
  const jobs = openJobStore(path.join(dir, "jobs.sqlite"));
  const applications = createApplicationStore(jobs);
  const guards = createSendGuards(jobs);
  const resumes = createResumeStore(jobs);
  const seed = createSeed();
  const pdfPath = path.join(dir, "resume.pdf");
  const pdfBytes = Buffer.from("%PDF-1.4\n% synthetic test resume\n");
  await writeFile(pdfPath, pdfBytes);
  const pdfSha256 = createHash("sha256").update(pdfBytes).digest("hex");
  const profile = {
    ...seed.profile,
    fullName: "Alex Vanguard",
    firstName: "Alex",
    lastName: "Vanguard",
    email: "alex@example.com",
    baseResume: {
      ...seed.profile.baseResume,
      fileName: "resume.pdf",
      storagePath: pdfPath,
      sha256: pdfSha256,
    },
  };

  const count = options.jobCount ?? 1;
  const now = new Date().toISOString();
  const ids = jobs.saveFoundJobs({
    searchId: null,
    jobs: Array.from(
      { length: count },
      (_, i): FoundJob => ({
        title: `Role ${i}`,
        company: "Replica Co",
        location: "Berlin, Germany",
        workModes: ["remote"],
        url: `https://replica.test/jobs/${i}`,
        applyUrl: `https://replica.test/jobs/${i}/apply`,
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
        description: "Synthetic role for settlement regression test.",
      }),
    ),
  }).added;
  jobs.setStage(ids, "shortlisted");
  for (const id of ids) {
    resumes.startWriting(id, "original");
    resumes.finishWriting(id, null);
    resumes.approve(id, null);
  }

  const clickElement =
    options.clickElementSpy ??
    vi.fn(() =>
      Promise.resolve({ ok: true as const, observedValue: "clicked" }),
    );

  const fakeSession = {
    readPage: () => Promise.resolve(options.rawPage),
    navigate: (url: string) => Promise.resolve({ ok: true as const, url }),
    clickElement,
    pressKey: () =>
      Promise.resolve({ ok: true as const, observedValue: "pressed" }),
    scroll: () => Promise.resolve({ ok: true as const, observedValue: "ok" }),
    wait: () => Promise.resolve({ ok: true as const, observedValue: "ok" }),
    goBack: () =>
      Promise.resolve({ ok: true as const, url: options.rawPage.url }),
    readText: () => Promise.resolve({ ok: true as const, text: "" }),
    fillText: (_ref: string, value: string) =>
      Promise.resolve({ ok: true as const, observedValue: value }),
    chooseOption: (_ref: string, value: string) =>
      Promise.resolve({ ok: true as const, observedValue: value }),
    setToggle: (_ref: string, checked: boolean) =>
      Promise.resolve({ ok: true as const, observedValue: String(checked) }),
    uploadFile: () =>
      Promise.resolve({ ok: true as const, observedValue: "resume.pdf" }),
    clickAction: () =>
      Promise.resolve({ ok: true as const, observedValue: "clicked" }),
    followLink: () =>
      Promise.resolve({ ok: true as const, url: options.rawPage.url }),
    readIntermediateWriteCount: () => 0,
    assertUrlAllowed: () => {},
  };

  const control = {
    identity: { ref: "a0", signature: "a".repeat(64) },
    ordinal: 0,
    kind: "button" as const,
    label: "Submit application",
    formIndex: 0,
    action: { origin: "https://replica.test", safePath: "/jobs/0/apply" },
  };
  const observation = {
    identity: { id: "form", revision: 1, digest: "b".repeat(64) },
    page: control.action,
    complete: true,
    controls: [control],
  };

  const executeExactlyOneFinalAction = vi.fn(() =>
    Promise.resolve({
      outcome: "outcome_uncertain" as const,
      reason: "action_issued" as const,
      observation,
      control,
      facts: {
        actionAttempted: true,
        actionIssued: true,
        actionCompleted: true,
        pageBefore: observation.page,
        pageAfter: observation.page,
        urlChanged: false,
        requestsObservedDuringAction: 0,
        requestsAfterClick: [],
      },
    }),
  );
  const browser: BrowserSessionRuntime = {
    executeApplicationFlow: vi.fn<
      NonNullable<BrowserSessionRuntime["executeApplicationFlow"]>
    >(async (_source, flowInput): Promise<ApplyExecutionResult> => {
      return await flowInput.prepareApplicationForm({
        session: fakeSession as never,
        currentUrl: options.rawPage.url ?? "https://replica.test/jobs/0/apply",
        startedAt: new Date().toISOString(),
        signal: new AbortController().signal,
        onProgress: () => {},
      });
    }),
    observeApplicationForm: vi.fn(() => Promise.resolve(observation)),
    executeExactlyOneFinalAction,
    openSession: vi.fn(() => Promise.resolve({ opened: true })),
    hasApplicationPageBinding: vi.fn(() => Promise.resolve(false)),
    readApplicationPageBinding: vi.fn(() => Promise.resolve(null)),
    releaseApplicationPageBinding: vi.fn(() => Promise.resolve()),
    focusRetainedApplicationPage: vi.fn(() => Promise.resolve(false)),
    handApplicationPageToPerson: vi.fn(() => Promise.resolve()),
  } as unknown as BrowserSessionRuntime;

  let authorityCommitted = false;
  const authorizeSending = vi.fn(
    async ({
      artifact,
      application,
    }: {
      artifact: { sha256?: string | null };
      application: { jobId: number };
    }) => {
      const content = {
        version: 1 as const,
        answerPolicy: {
          approvedAnswerSnapshot: { revision: 1, digest: "b".repeat(64) },
          preApprovedAttestationKinds: [],
          salaryDisclosure: "pause_for_user" as const,
        },
      };
      const envelope = ApplicationAuthorityEnvelopeSchema.parse({
        id: `env_${application.jobId}`,
        mode: "autonomous_submit",
        status: "active",
        revision: 1,
        scope: { campaignId: null, jobIds: [String(application.jobId)] },
        maxApplicationsPerRun: 1,
        intermediateMutationsAuthorized: true,
        revokedAt: null,
        allowedResumeSha256: [artifact.sha256 ?? pdfSha256],
        allowedOrigins: ["https://replica.test"],
        createdAt: now,
        expiresAt: "2030-01-01T00:00:00.000Z",
        decisionPolicy: {
          ...content,
          revision: 1,
          digest: createHash("sha256")
            .update(
              serializeApplicationAuthorityDecisionPolicyForDigest(content),
            )
            .digest("hex"),
        },
      });
      if (!authorityCommitted) {
        authorityCommitted = true;
        await guards.commitApplicationAuthorityEnvelope({
          envelope,
          expectedRevision: null,
        });
      }
      return envelope;
    },
  );

  const deps: Parameters<typeof createApplicationService>[0] = {
    jobs,
    applications,
    browser,
    documentManager: {
      renderResumeArtifact: () =>
        Promise.resolve({
          fileName: "resume.pdf",
          storagePath: pdfPath,
          format: "pdf",
          sha256: pdfSha256,
        }),
    } as never,
    authorityRepository: guards,
    aiClient: options.aiClient,
    authorizeSending: authorizeSending as never,
    isPaused: () => Promise.resolve(false),
    isHoldingCurrent: () => Promise.resolve(false),
    readInputs: () =>
      Promise.resolve({
        profile,
        settings: seed.settings,
        searchPreferences: seed.searchPreferences,
      }),
  };
  const service = createApplicationService(deps);

  cleanups.push(async () => {
    service.stop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    jobs.close();
    await rm(dir, { recursive: true, force: true });
  });

  return {
    jobs,
    dbPath: path.join(dir, "jobs.sqlite"),
    deps,
    applications,
    guards,
    service,
    browser,
    ids,
    clickElement,
    executeExactlyOneFinalAction,
    authorizeSending,
  };
}

it.each(["uncertain", "stopped", "closed"] as const)(
  "P0 receipt-only check on %s through real createApplyFormPreparer + runApplyAgent blocks waiting arming, fresh submit, and continuation click",
  async (state) => {
    const verifyUrl = "https://replica.test/jobs/0/verify";
    const rawPage = makeRawPage({
      url: verifyUrl,
      bodyText: "Enter the emailed code and press Verify & Submit.",
      controls: [
        {
          index: 0,
          tagName: "input",
          inputType: "text",
          role: "",
          id: "otp",
          name: "otp",
          label: "Verification code",
          groupLabel: "",
          placeholder: "",
          autocomplete: "one-time-code",
          required: true,
          invalid: false,
          validationMessage: "",
          disabled: false,
          readOnly: false,
          visible: true,
          value: "123456",
          checked: false,
          multiple: false,
          options: [],
          selectedOptionLabel: "",
          formIndex: 0,
        },
      ],
      actions: [
        {
          index: 0,
          label: "Verify & Submit",
          submitsForm: true,
          formIndex: 0,
          disabled: false,
          visible: true,
        },
      ],
    });

    const aiClient = scriptedAiClient([
      // Try arming waiting continuation first.
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "real_check_key_1",
          outcome: "waiting",
          evidence: "Verification input visible.",
        },
      },
      // Try submit_application continuation press.
      { name: "submit_application", id: "repress-check", args: { ref: "a0" } },
      // Try raw click continuation press on verification submit button.
      { name: "click", id: "click-verify-check", args: { ref: "a0" } },
      // Now perform legitimate receipt-only check and settle to failed.
      {
        name: "record_send_investigation",
        args: { channel: "employer_site", result: "no_receipt_observed" },
      },
      {
        name: "record_send_outcome",
        args: {
          sendCallId: "real_check_key_1",
          outcome: "failed",
          evidence: "Employer applied list shows no submission.",
        },
      },
      {
        name: "finish",
        args: {
          reason: "Verified no submission on employer portal.",
        },
      },
    ]);

    const env = await setupUnmockedEnv({ rawPage, aiClient });
    env.applications.applyJobs({ selection: { ids: [env.ids[0]!] } });
    const row = env.applications.claimNext()!;
    const identity = applicationIdentity(row.id, row.attempt);
    const at = "2026-12-01T10:00:00.000Z";
    const uncertain = SubmissionOutcomeRecordSchema.parse({
      id: "out_real_check_1",
      preflightId: "pf_real_check_1",
      idempotencyKey: "real_check_key_1",
      authorityEnvelopeId: "env_real_check_1",
      authorityRevision: 1,
      ...identity,
      jobId: String(row.jobId),
      outcome: "outcome_uncertain",
      attemptedAt: at,
      verifiedAt: null,
      evidence: [
        {
          id: "ev_real_check_1",
          kind: "employer_site_state",
          observedAt: at,
          destination: {
            origin: "https://replica.test",
            safePath: "/jobs/0/apply",
          },
          artifactRefId: null,
          summary: "Uncertain initial send.",
        },
      ],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    // Seed real SQLite send_keys + send_outcomes via jobs.sql so guards resolves it.
    const keyRecord = SubmissionIdempotencyRecordSchema.parse({
      id: "sk_real_check_1",
      idempotencyKey: uncertain.idempotencyKey,
      preflightId: uncertain.preflightId,
      authorityEnvelopeId: uncertain.authorityEnvelopeId,
      authorityRevision: 1,
      ...identity,
      jobId: String(row.jobId),
      status: "outcome_uncertain",
      revision: 1,
      createdAt: at,
      updatedAt: at,
      armedAt: at,
      outcomeId: uncertain.id,
      outcome: "outcome_uncertain",
      revokedAt: null,
    });
    env.jobs
      .sql(
        `INSERT INTO send_keys (id, idempotency_key, preflight_id, value)
       VALUES (?, ?, ?, ?)`,
      )
      .run(
        keyRecord.id,
        keyRecord.idempotencyKey,
        keyRecord.preflightId,
        JSON.stringify(keyRecord),
      );
    env.jobs
      .sql(
        `INSERT INTO send_outcomes (id, job_id, value)
       VALUES (?, ?, ?)`,
      )
      .run(uncertain.id, String(row.jobId), JSON.stringify(uncertain));
    env.applications.beginSubmission(row.id, row.attempt);
    env.applications.recordSubmission(row.id, row.attempt, uncertain);

    if (state !== "uncertain") {
      env.jobs
        .sql(
          "UPDATE applications SET state='stopped', posting_closed=? WHERE id=?",
        )
        .run(Number(state === "closed"), row.id);
      env.jobs
        .sql("UPDATE tracker SET archived_at=123 WHERE job_id=?")
        .run(row.jobId);
    }
    const checkResult = await env.service.checkUncertainSend(row.id);
    if (state !== "uncertain") {
      expect(
        env.jobs
          .sql("SELECT archived_at FROM tracker WHERE job_id=?")
          .get(row.jobId),
      ).toEqual({ archived_at: 123 });
      expect(env.applications.getApplication(row.id)).toMatchObject({
        state,
        attempt: row.attempt,
      });
      expect((await env.service.checkUncertainSend(row.id)).checked).toBe(
        false,
      );
    }

    // Real browser session clickElement MUST NEVER have fired!
    expect(env.clickElement).not.toHaveBeenCalled();
    expect(env.authorizeSending).not.toHaveBeenCalled();
    expect(checkResult).toMatchObject({
      checked: true,
      state: state === "uncertain" ? "failed" : state,
      outcome: "not_submitted",
    });
    const effective = await currentSendOutcomes(
      env.guards,
      await env.guards.listSubmissionOutcomeRecords({
        jobId: String(row.jobId),
      }),
    );
    expect(effective.map((o) => o.outcome)).toEqual(["not_submitted"]);
  },
);

it("P1 end-to-end scripted flow: uncertain press -> record_send_investigation -> record_send_outcome(failed) -> finish(own_browser) leaves 0 uncertain keys, state=needs_you/blocked, and Profile Name+Email on reviewCard", async () => {
  // Form has ONLY Location input (no editable Full Name / Email inputs, simulating OAuth pre-fill).
  const rawPage = makeRawPage();
  let capturedSendCallId = "";
  const extractSendCallId = (
    messages: ReadonlyArray<{ role: string; content?: unknown }>,
  ): string => {
    if (capturedSendCallId) return capturedSendCallId;
    for (const message of [...messages].reverse()) {
      if (message.role !== "tool") continue;
      const content =
        typeof message.content === "string" ? message.content : "";
      const match = content.match(/sendCallId=([^\s,;]+)/u);
      if (match?.[1]) {
        capturedSendCallId = match[1];
        return capturedSendCallId;
      }
    }
    throw new Error(
      "Expected submit_application tool result to report sendCallId=",
    );
  };
  const aiClient = scriptedAiClient([
    { name: "submit_application", id: "e2e_press_1", args: { ref: "a0" } },
    {
      name: "record_send_outcome",
      args: (messages) => ({
        sendCallId: extractSendCallId(messages),
        outcome: "uncertain",
        evidence: "Form stayed open without clear receipt.",
      }),
    },
    {
      name: "record_send_investigation",
      args: { channel: "employer_site", result: "no_receipt_observed" },
    },
    {
      name: "record_send_outcome",
      args: (messages) => ({
        sendCallId: extractSendCallId(messages),
        outcome: "failed",
        evidence: "Employer applied list confirms no submission.",
      }),
    },
    {
      name: "finish",
      args: {
        reason: "Turnstile verification blocked Nestor's browser.",
        needsPerson: true,
        forPerson: [
          {
            onPage: "own_browser",
            instructions: "Finish this application in your own browser.",
          },
        ],
      },
    },
  ]);

  const env = await setupUnmockedEnv({ rawPage, aiClient });
  await env.service.start();
  env.applications.applyJobs(
    { selection: { ids: [env.ids[0]!] } },
    "autonomous_submit",
  );
  const row = env.applications.forJobs([env.ids[0]!])[0]!;

  await vi.waitFor(() =>
    expect(env.applications.getApplication(row.id)?.state).toBe("blocked"),
  );
  const work = env.applications.getWork(row.id);
  expect(work?.execution.state).toBe("paused");
  expect(work?.execution.blocker?.code).toBe("browser_blocked");

  // Zero effective outcome_uncertain keys in SQLite send ledger.
  const effective = await currentSendOutcomes(
    env.guards,
    await env.guards.listSubmissionOutcomeRecords({
      jobId: String(row.jobId),
    }),
  );
  expect(
    effective.filter((entry) => entry.outcome === "outcome_uncertain"),
  ).toHaveLength(0);
  expect(effective.map((entry) => entry.outcome)).toEqual(["not_submitted"]);

  // Full name + Email supplemented from Profile on own_browser reviewCard.
  const reviewAnswers =
    env.applications.getWork(row.id)?.reviewCard?.answers ?? [];
  expect(reviewAnswers).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        question: "Full name",
        answer: "Alex Vanguard",
        source: "your profile",
        groundedIn: ["Profile full name"],
      }),
      expect.objectContaining({
        question: "Email",
        answer: "alex@example.com",
        source: "your profile",
        groundedIn: ["Profile email"],
      }),
      expect.objectContaining({
        question: "Location",
        answer: "Berlin, Germany",
      }),
    ]),
  );
});

function ledgerFixture(env: Awaited<ReturnType<typeof setupUnmockedEnv>>) {
  const insertKeyAndOutcome = (
    rowId: number,
    jobId: number,
    attempt: number,
    opts: {
      key: string;
      outcome: "submitted" | "outcome_uncertain" | "not_submitted";
      at: string;
      origin: string;
      safePath: string;
      waiting?: boolean;
      skipSendKey?: boolean;
      danglingPointer?: boolean;
    },
  ) => {
    const identity = applicationIdentity(rowId, attempt);
    const rec = SubmissionOutcomeRecordSchema.parse({
      id: `out_${opts.key}`,
      preflightId: `pf_${opts.key}`,
      idempotencyKey: opts.key,
      authorityEnvelopeId: `env_${opts.key}`,
      authorityRevision: 1,
      ...identity,
      jobId: String(jobId),
      outcome: opts.outcome,
      attemptedAt: opts.at,
      verifiedAt: opts.outcome === "outcome_uncertain" ? null : opts.at,
      evidence: [
        {
          id: `ev_${opts.key}`,
          kind: "employer_site_state",
          observedAt: opts.at,
          destination: { origin: opts.origin, safePath: opts.safePath },
          artifactRefId: null,
          summary: `Recorded ${opts.key}`,
        },
      ],
      retry: {
        eligible: false,
        blockReason:
          opts.outcome === "submitted"
            ? "submission_confirmed"
            : opts.outcome === "not_submitted"
              ? "policy_decision"
              : "outcome_uncertain",
      },
      ...(opts.waiting
        ? { browserAction: { reason: "awaiting_email_verification" as const } }
        : {}),
    });
    if (!opts.skipSendKey) {
      const keyRec = SubmissionIdempotencyRecordSchema.parse({
        id: `sk_${opts.key}`,
        idempotencyKey: opts.key,
        preflightId: rec.preflightId,
        authorityEnvelopeId: rec.authorityEnvelopeId,
        authorityRevision: 1,
        ...identity,
        jobId: String(jobId),
        status:
          opts.outcome === "outcome_uncertain"
            ? "outcome_uncertain"
            : "resolved",
        revision: 1,
        createdAt: opts.at,
        updatedAt: opts.at,
        armedAt: opts.at,
        outcomeId: opts.danglingPointer ? "missing_outcome_id" : rec.id,
        outcome: opts.outcome,
        revokedAt: null,
      });
      env.jobs
        .sql(
          `INSERT INTO send_keys (id, idempotency_key, preflight_id, value)
           VALUES (?, ?, ?, ?)`,
        )
        .run(
          keyRec.id,
          keyRec.idempotencyKey,
          keyRec.preflightId,
          JSON.stringify(keyRec),
        );
    }
    env.jobs
      .sql(
        `INSERT INTO send_outcomes (id, job_id, value)
         VALUES (?, ?, ?)`,
      )
      .run(rec.id, String(jobId), JSON.stringify(rec));
    return rec;
  };

  return insertKeyAndOutcome;
}

it("the person's own send on a Blocked row, reported through the service, is taken back with the ledger untouched and nothing started", async () => {
  const env = await setupUnmockedEnv({
    rawPage: makeRawPage(),
    aiClient: scriptedAiClient([]),
  });
  env.applications.applyJobs({ selection: { ids: env.ids } });
  const row = env.applications.claimNext()!;
  // A send of ours the site refused, under a real, used key, then the
  // hand-off to the person's own browser.
  const refused = ledgerFixture(env)(row.id, row.jobId, row.attempt, {
    key: "refused_send",
    outcome: "not_submitted",
    at: "2026-12-01T10:00:00.000Z",
    origin: "https://replica.test",
    safePath: "/jobs/0/apply",
  });
  env.jobs
    .sql(
      "UPDATE applications SET submission_outcome_id = ?, submission_outcome_json = ? WHERE id = ?",
    )
    .run(refused.id, JSON.stringify(refused), row.id);
  const step = env.applications.needsYou.request({
    applicationId: row.id,
    attempt: row.attempt,
    fieldKey: "own_browser",
    key: "own_browser",
    kind: "other",
    scope: { siteOrigin: "https://replica.test" },
    prompt: "Finish this application in your own browser.",
    input: "text",
    options: [],
    blockedUrl: "https://replica.test/jobs/0/apply",
    pageUrl: "https://replica.test/jobs/0/apply",
  });
  expect(step.status).toBe("needs_you");
  env.applications.block(
    row.id,
    row.attempt,
    "Finish this application in your own browser.",
  );
  const picture = () => ({
    application: env.jobs
      .sql("SELECT * FROM applications WHERE id = ?")
      .get(row.id),
    job: env.jobs
      .sql("SELECT stage, stage_at, apply_url FROM jobs WHERE id = ?")
      .get(row.jobId),
    tracker: env.jobs
      .sql(
        "SELECT status, status_at, applied_at, archived_at FROM tracker WHERE job_id = ?",
      )
      .get(row.jobId),
    tasks: env.jobs
      .sql(
        `SELECT t.id, t.resolved_at FROM application_needs_you n
          JOIN needs_you t ON t.id = n.task_id WHERE n.application_id = ?`,
      )
      .all(row.id),
    keys: env.jobs.sql("SELECT * FROM send_keys ORDER BY id").all(),
    outcomes: env.jobs.sql("SELECT * FROM send_outcomes ORDER BY id").all(),
  });
  const before = picture();
  expect(env.applications.getApplication(row.id)?.state).toBe("blocked");
  expect(before.tasks).toMatchObject([{ resolved_at: null }]);

  expect(await env.service.reportSendByPerson(row.id, true)).toBe(true);

  const reported = picture();
  expect(env.applications.getApplication(row.id)?.state).toBe("submitted");
  expect(reported.job).toMatchObject({ stage: "applied" });
  // Their word on the row only: the refused send keeps its key and record.
  expect(reported.keys).toEqual(before.keys);
  expect(reported.outcomes).toEqual(before.outcomes);
  // And a send of its own: the details never show the refused press's form,
  // which is kept under that press's key, as what the person sent.
  const own = env.applications.getSubmissionReceipt(row.id)!;
  expect(own).toMatchObject({ outcome: "submitted" });
  expect(own.idempotencyKey).not.toBe(refused.idempotencyKey);
  expect(own.preflightId).not.toBe(refused.preflightId);
  expect(own.attemptedAt).not.toBe(refused.attemptedAt);
  // The employer's history tells the two apart: the refusal carries no time
  // of sending, and the person's send is there beside it.
  const { priorSiteSendOutcomes } = await createApplyHistoryReader(
    env.applications,
    env.jobs.getJob(row.jobId)!.company,
  )("https://replica.test");
  expect(
    priorSiteSendOutcomes.map(({ outcome, submittedAt }) => [
      outcome,
      submittedAt === null || submittedAt === undefined ? null : "sent",
    ]),
  ).toEqual([
    ["not_submitted", null],
    ["submitted", "sent"],
  ]);
  expect(env.applications.ownSendReport(row.id)).toEqual({ undoable: true });

  expect(env.applications.undoOwnSendReport(row.id)).toEqual({ undone: true });

  expect(picture()).toEqual(before);
  expect(env.applications.getApplication(row.id)).toMatchObject({
    state: "blocked",
    error: "Finish this application in your own browser.",
  });
  expect(env.applications.getSubmissionReceipt(row.id)?.id).toBe(refused.id);
  // Neither the report nor its Undo asked to send, pressed or clicked.
  expect(env.authorizeSending).not.toHaveBeenCalled();
  expect(env.executeExactlyOneFinalAction).not.toHaveBeenCalled();
  expect(env.clickElement).not.toHaveBeenCalled();
  expect(env.applications.claimNext()).toBeNull();

  // Reported again, it is another send, with an Undo of its own.
  expect(await env.service.reportSendByPerson(row.id, true)).toBe(true);
  expect(
    env.applications.getSubmissionReceipt(row.id)!.idempotencyKey,
  ).not.toBe(own.idempotencyKey);
  expect(env.applications.ownSendReport(row.id)).toEqual({ undoable: true });
});

it.each([true, false])(
  "settles siblings only after the selected confirmation is durable (dangling pointer %s)",
  async (danglingPointer) => {
    const env = await setupUnmockedEnv({
      rawPage: makeRawPage(),
      aiClient: scriptedAiClient([]),
    });
    env.applications.applyJobs({ selection: { ids: env.ids } });
    const row = env.applications.claimNext()!;
    const insert = ledgerFixture(env);
    const destination = {
      origin: "https://replica.test",
      safePath: "/jobs/0/apply",
    };
    const primary = insert(row.id, row.jobId, row.attempt, {
      key: "selected_send",
      outcome: "outcome_uncertain",
      at: "2026-12-01T10:00:00.000Z",
      ...destination,
      danglingPointer,
    });
    const sibling = insert(row.id, row.jobId, row.attempt, {
      key: "later_send",
      outcome: "outcome_uncertain",
      at: "2026-12-01T10:01:00.000Z",
      ...destination,
    });
    const result = await settleAllUnsettledApplicationSends({
      repository: env.guards,
      jobId: primary.jobId,
      applicationRecordId: primary.applicationRecordId,
      resolution: "submitted",
      primarySendCallId: primary.idempotencyKey,
      evidenceKind: "operator_confirmation",
      summary: "The employer confirmed the selected send.",
      destination,
    });
    if (!danglingPointer) {
      expect(result.allSettled).toBe(true);
      expect(
        result.outcomes.map((entry) => [entry.idempotencyKey, entry.outcome]),
      ).toEqual([
        [primary.idempotencyKey, "submitted"],
        [sibling.idempotencyKey, "not_submitted"],
      ]);
      expect(result.effectiveAfter.unsettled).toEqual([]);
      return;
    }
    expect(result.allSettled).toBe(false);
    expect(result.primaryOutcome).toBeNull();
    expect(result.effectiveAfter.unsettled.map((entry) => entry.id)).toEqual([
      sibling.id,
      primary.id,
    ]);
    expect(result.effectiveAfter.notSubmitted).toEqual([]);
  },
);

function seedUncertainSend(
  env: Awaited<ReturnType<typeof setupUnmockedEnv>>,
  sendCallId: string,
) {
  env.applications.applyJobs({ selection: { ids: env.ids } });
  const row = env.applications.claimNext()!;
  const send = ledgerFixture(env)(row.id, row.jobId, row.attempt, {
    key: sendCallId,
    outcome: "outcome_uncertain",
    at: new Date().toISOString(),
    origin: "https://replica.test",
    safePath: "/jobs/0/apply",
  });
  env.applications.beginSubmission(row.id, row.attempt);
  env.applications.recordSubmission(row.id, row.attempt, send);
  return { row, send };
}

it("does not infer a failed send from portal and mailbox absence without a delivery verdict", async () => {
  const aiClient = scriptedAiClient([
    {
      name: "record_send_investigation",
      args: { channel: "employer_site", result: "no_receipt_observed" },
    },
    {
      name: "record_send_investigation",
      args: { channel: "mailbox", result: "no_receipt_observed" },
    },
    {
      name: "finish",
      args: { reason: "No receipt yet. Delivery is unclear." },
    },
  ]);
  const env = await setupUnmockedEnv({ rawPage: makeRawPage(), aiClient });
  const { row, send } = seedUncertainSend(env, "awaiting_receipt");
  const result = await env.service.checkUncertainSend(row.id);
  expect(result).toMatchObject({
    state: "uncertain",
    outcome: "outcome_uncertain",
  });
  expect(env.applications.getSubmissionReceipt(row.id)?.id).toBe(send.id);
  expect(
    await env.guards.getSubmissionIdempotencyRecord(send.idempotencyKey),
  ).toMatchObject({
    outcomeId: send.id,
    outcome: "outcome_uncertain",
    revision: 1,
  });
  expect(env.executeExactlyOneFinalAction).not.toHaveBeenCalled();
  expect(env.clickElement).not.toHaveBeenCalled();
});

it("runs an accepted follow-up that becomes due before the verification turn finishes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  cleanups.push(() => {
    vi.useRealTimers();
  });
  const sendCallId = "due_during_check";
  const checkAt = new Date(Date.now() + 60_000).toISOString();
  let scheduled = false;
  const aiClient = scriptedAiClient([
    {
      name: "record_send_investigation",
      args: { channel: "employer_site", result: "inconclusive" },
    },
    {
      name: "record_send_outcome",
      args: {
        sendCallId,
        outcome: "uncertain",
        evidence: "Processing.",
        receiptCheck: { checkAt },
      },
    },
    {
      name: "finish",
      args: (messages) => {
        scheduled = messages.some((m) =>
          String(m.content).includes("Scheduled another automatic"),
        );
        vi.setSystemTime(new Date(Date.parse(checkAt) + 1));
        return { reason: "Waiting." };
      },
    },
    {
      name: "record_send_investigation",
      args: { channel: "employer_site", result: "receipt_observed" },
    },
    {
      name: "record_send_outcome",
      args: { sendCallId, outcome: "confirmed", evidence: "Received." },
    },
    { name: "finish", args: { reason: "Received." } },
  ]);
  const env = await setupUnmockedEnv({ rawPage: makeRawPage(), aiClient });
  const { row } = seedUncertainSend(env, sendCallId);
  env.applications.scheduleReceiptCheck(row.id, row.attempt);
  await env.service.start();
  await vi.waitFor(() => expect(scheduled).toBe(true));
  await vi.waitFor(() =>
    expect(env.applications.getApplication(row.id)?.state).toBe("submitted"),
  );
  expect(env.executeExactlyOneFinalAction).not.toHaveBeenCalled();
});

it("retains an inconclusive portal and mailbox check across restart and checks again without replaying Send", async () => {
  const sendCallId = "delayed_receipt";
  const checkAt = new Date(Date.now() + 60_000).toISOString();
  const investigations = [
    { channel: "employer_site", result: "no_receipt_observed" },
    { channel: "mailbox", result: "no_receipt_observed" },
  ];
  const aiClient = scriptedAiClient([
    ...investigations.map((args) => ({
      name: "record_send_investigation",
      args,
    })),
    {
      name: "record_send_outcome",
      args: {
        sendCallId,
        outcome: "uncertain",
        evidence: "No entry in the portal or receipt in the mailbox yet.",
        receiptCheck: { checkAt, reason: "Acknowledgement still pending." },
      },
    },
    { name: "finish", args: { reason: "Delivery remains uncertain." } },
    {
      name: "record_send_investigation",
      args: { channel: "employer_site", result: "receipt_observed" },
    },
    {
      name: "record_send_outcome",
      args: {
        sendCallId,
        outcome: "confirmed",
        evidence: "The portal now confirms this posting.",
      },
    },
    { name: "finish", args: { reason: "Receipt confirmed." } },
  ]);
  const env = await setupUnmockedEnv({ rawPage: makeRawPage(), aiClient });
  const { row, send } = seedUncertainSend(env, sendCallId);
  env.applications.scheduleReceiptCheck(row.id, row.attempt);
  await env.service.start();
  const pending = {
    state: "uncertain",
    attempt: row.attempt,
    receiptCheckPending: true,
    receiptCheckAt: checkAt,
  };
  await vi.waitFor(() => {
    expect(env.applications.getApplication(row.id)).toMatchObject(pending);
    expect(env.service.isActive()).toBe(false);
  });
  env.service.stop();
  env.jobs.close();

  const jobs = openJobStore(env.dbPath);
  const applications = createApplicationStore(jobs);
  const guards = createSendGuards(jobs);
  const service = createApplicationService({
    ...env.deps,
    jobs,
    applications,
    authorityRepository: guards,
  });
  cleanups.push(() => {
    service.stop();
    jobs.close();
  });
  expect(applications.getApplication(row.id)).toMatchObject(pending);
  expect(applications.getSubmissionReceipt(row.id)).toMatchObject({
    idempotencyKey: sendCallId,
    outcome: "outcome_uncertain",
    retry: { eligible: false },
    evidence: [{ receiptCheck: { automatic: true, investigations } }],
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  cleanups.push(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(new Date(checkAt));
  await service.start();
  await vi.waitFor(() =>
    expect(applications.getApplication(row.id)?.state).toBe("submitted"),
  );
  expect(
    applications.getApplication(row.id)?.receiptCheckPending,
  ).toBeUndefined();
  expect(applications.getApplication(row.id)?.attempt).toBe(row.attempt);
  const effective = await currentSendOutcomes(
    guards,
    await guards.listSubmissionOutcomeRecords({ jobId: send.jobId }),
  );
  expect(effective).toMatchObject([
    { idempotencyKey: sendCallId, outcome: "submitted" },
  ]);
  expect(env.executeExactlyOneFinalAction).not.toHaveBeenCalled();
  expect(env.clickElement).not.toHaveBeenCalled();
  expect(env.authorizeSending).not.toHaveBeenCalled();
});

it("P0/P1 settlement safety: preserves waiting OTP keys and per-key destinations, projects already-submitted sibling, preserves posting_closed, settles legacy failed rows, requires exact multi-key attribution, and preserves legacy pointerless outcomes", async () => {
  const aiClient = scriptedAiClient([
    // With 2 unsettled keys, unknown sendCallId MUST be refused (no silent substitution).
    {
      name: "record_send_outcome",
      args: {
        sendCallId: "unknown_guessed_key",
        outcome: "failed",
        evidence: "Checking ambiguous attribution refusal.",
      },
    },
    {
      name: "finish",
      args: { reason: "Could not attribute ambiguous sendCallId." },
    },
  ]);
  const env = await setupUnmockedEnv({
    rawPage: makeRawPage(),
    aiClient,
    jobCount: 4,
  });

  const insertKeyAndOutcome = ledgerFixture(env);
  env.applications.applyJobs({ selection: { ids: env.ids } });
  const r0 = env.applications.claimNext()!;
  const r1 = env.applications.claimNext()!;
  const r2 = env.applications.claimNext()!;
  const r3 = env.applications.claimNext()!;

  // Case A (r0): waiting OTP key + non-waiting key with own destination + already-submitted sibling!
  const r0Waiting = insertKeyAndOutcome(r0.id, r0.jobId, r0.attempt, {
    key: "r0_waiting_otp",
    outcome: "outcome_uncertain",
    at: "2026-12-01T10:00:00.000Z",
    origin: "https://otp.example.test",
    safePath: "/verify",
    waiting: true,
  });
  const r0Sibling = insertKeyAndOutcome(r0.id, r0.jobId, r0.attempt, {
    key: "r0_nonwaiting_sibling",
    outcome: "outcome_uncertain",
    at: "2026-12-01T10:01:00.000Z",
    origin: "https://original-sibling.example.test",
    safePath: "/sibling-form",
  });
  const r0Submitted = insertKeyAndOutcome(r0.id, r0.jobId, r0.attempt, {
    key: "r0_already_submitted",
    outcome: "submitted",
    at: "2026-12-01T10:02:00.000Z",
    origin: "https://confirmed.example.test",
    safePath: "/done",
  });
  const settledR0 = await settleAllUnsettledApplicationSends({
    repository: env.guards,
    jobId: String(r0.jobId),
    applicationRecordId: `application_${r0.id}`,
    resolution: "not_submitted",
    evidenceKind: "operator_confirmation",
    summary: "Settled non-waiting sibling.",
    destination: { origin: "https://caller.example.test", safePath: "/other" },
  });
  expect(settledR0.allSettled).toBe(true);
  // Already-submitted sibling MUST be selected as primaryOutcome!
  expect(settledR0.primaryOutcome?.id).toBe(r0Submitted.id);
  expect(settledR0.primaryOutcome?.outcome).toBe("submitted");
  // Waiting OTP key MUST remain untouched; non-waiting sibling preserves its OWN destination URL!
  expect(settledR0.effectiveAfter.unsettledWaiting.map((o) => o.id)).toEqual([
    r0Waiting.id,
  ]);
  const updatedSibling = settledR0.effectiveAfter.notSubmitted.find(
    (o) => o.idempotencyKey === r0Sibling.idempotencyKey,
  );
  expect(updatedSibling?.evidence[0]?.destination).toEqual({
    origin: "https://original-sibling.example.test",
    safePath: "/sibling-form",
  });
  // Calling reportSendByPerson(false) on r0 projects to submitted (never downgrades to stopped).
  expect(await env.service.reportSendByPerson(r0.id, false)).toBe(true);
  expect(env.applications.getApplication(r0.id)?.state).toBe("submitted");

  // Case B (r1): closed posting (posting_closed=1) settled to not_submitted preserves closed state!
  const r1Uncertain = insertKeyAndOutcome(r1.id, r1.jobId, r1.attempt, {
    key: "r1_closed_uncertain",
    outcome: "outcome_uncertain",
    at: "2026-12-01T10:00:00.000Z",
    origin: "https://replica.test",
    safePath: "/jobs/1/apply",
  });
  env.applications.beginSubmission(r1.id, r1.attempt);
  env.applications.recordSubmission(r1.id, r1.attempt, r1Uncertain);
  env.jobs
    .sql("UPDATE applications SET posting_closed = 1 WHERE id = ?")
    .run(r1.id);
  expect(await env.service.reportSendByPerson(r1.id, false)).toBe(true);
  expect(env.applications.getApplication(r1.id)?.state).toBe("closed");

  // Case C (r2): legacy failed row with an uncertain receipt settles via canResolveUncertainSend / resolveUncertainSend.
  const r2Uncertain = insertKeyAndOutcome(r2.id, r2.jobId, r2.attempt, {
    key: "r2_failed_row_uncertain",
    outcome: "outcome_uncertain",
    at: "2026-12-01T10:00:00.000Z",
    origin: "https://replica.test",
    safePath: "/jobs/2/apply",
  });
  env.applications.beginSubmission(r2.id, r2.attempt);
  env.applications.recordSubmission(r2.id, r2.attempt, r2Uncertain);
  env.jobs
    .sql("UPDATE applications SET state = 'failed' WHERE id = ?")
    .run(r2.id);
  expect(env.applications.canResolveUncertainSend(r2.id, r2Uncertain)).toBe(
    true,
  );
  expect(
    env.applications.resolveUncertainSend(r2.id, {
      ...r2Uncertain,
      id: "r2_settled_not_sent",
      outcome: "not_submitted",
      verifiedAt: "2026-12-01T10:05:00.000Z",
      retry: { eligible: false, blockReason: "policy_decision" },
    }),
  ).toBe(true);
  expect(env.applications.getApplication(r2.id)?.state).toBe("stopped");

  // Case D (r3): 2 unsettled keys -> runCheckUncertainSend refuses unknown sendCallId (exact key attribution!).
  const r3Key1 = insertKeyAndOutcome(r3.id, r3.jobId, r3.attempt, {
    key: "r3_ambig_1",
    outcome: "outcome_uncertain",
    at: "2026-12-01T10:00:00.000Z",
    origin: "https://replica.test",
    safePath: "/jobs/3/apply",
  });
  const r3Key2 = insertKeyAndOutcome(r3.id, r3.jobId, r3.attempt, {
    key: "r3_ambig_2",
    outcome: "outcome_uncertain",
    at: "2026-12-01T10:01:00.000Z",
    origin: "https://replica.test",
    safePath: "/jobs/3/apply",
  });
  env.applications.beginSubmission(r3.id, r3.attempt);
  env.applications.recordSubmission(r3.id, r3.attempt, r3Key2);
  await env.service.checkUncertainSend(r3.id);
  // Both keys MUST remain outcome_uncertain because unknown_guessed_key was rejected!
  const r3Effective = await currentSendOutcomes(
    env.guards,
    await env.guards.listSubmissionOutcomeRecords({ jobId: String(r3.jobId) }),
  );
  expect(
    r3Effective
      .filter((o) => o.outcome === "outcome_uncertain")
      .map((o) => o.idempotencyKey)
      .sort(),
  ).toEqual([r3Key1.idempotencyKey, r3Key2.idempotencyKey]);

  // Case E: currentSendOutcomes preserves legacy pointerless & dangling-pointer outcomes (sent-postings parity).
  const legacyNoKey = insertKeyAndOutcome(r2.id, r2.jobId, r2.attempt, {
    key: "legacy_no_send_key",
    outcome: "outcome_uncertain",
    at: "2026-12-01T11:00:00.000Z",
    origin: "https://replica.test",
    safePath: "/legacy-1",
    skipSendKey: true,
  });
  const legacyDangling = insertKeyAndOutcome(r2.id, r2.jobId, r2.attempt, {
    key: "legacy_dangling_key",
    outcome: "outcome_uncertain",
    at: "2026-12-01T11:01:00.000Z",
    origin: "https://replica.test",
    safePath: "/legacy-2",
    danglingPointer: true,
  });
  const legacyEffective = await currentSendOutcomes(
    env.guards,
    await env.guards.listSubmissionOutcomeRecords({ jobId: String(r2.jobId) }),
  );
  const effectiveIds = new Set(legacyEffective.map((o) => o.id));
  expect(effectiveIds.has(legacyNoKey.id)).toBe(true);
  expect(effectiveIds.has(legacyDangling.id)).toBe(true);

  // Also ensure SubmissionIdempotencyRecordSchema import stays clean if unused — verify dangling pointer record itself exists.
  const danglingKeyRecord = await env.guards.getSubmissionIdempotencyRecord(
    legacyDangling.idempotencyKey,
  );
  expect(
    SubmissionIdempotencyRecordSchema.parse(danglingKeyRecord).outcomeId,
  ).toBe("missing_outcome_id");
});

it("reopenConfirmedSend and settleAllUnsettledApplicationSends handle legacy row-only manual confirmations with zero send_keys or raw ISO dates", async () => {
  const env = await setupUnmockedEnv({
    rawPage: makeRawPage(),
    aiClient: scriptedAiClient([]),
    jobCount: 2,
  });
  env.applications.applyJobs({ selection: { ids: env.ids } });
  const [rowYes, rowNo] = env.applications.forJobs(env.ids);
  const dec5 = "2026-12-05T10:01:00.000Z";
  const dec13Reopen = new Date("2026-12-13T17:00:00.000Z");
  const dec13Check = "2026-12-13T17:05:00.000Z";

  for (const row of [rowYes!, rowNo!]) {
    const key = `person_application_${row.id}_attempt_1`;
    const legacyReceipt = SubmissionOutcomeRecordSchema.parse({
      id: `legacy_row_only_${row.id}`,
      preflightId: key,
      idempotencyKey: key,
      authorityEnvelopeId: `application_${row.id}`,
      authorityRevision: 1,
      runId: `application_run_${row.id}`,
      jobId: String(row.jobId),
      resultId: `application_${row.id}_attempt_1`,
      applicationRecordId: `application_${row.id}`,
      outcome: "submitted",
      attemptedAt: "2026-12-05T10:00:00.000Z",
      verifiedAt: dec5,
      evidence: [
        {
          id: `ev_legacy_${row.id}`,
          kind: "operator_confirmation",
          observedAt: dec5,
          destination: { origin: "https://replica.test", safePath: "/apply" },
          artifactRefId: null,
          summary:
            "The applicant confirmed this application on the employer site.",
        },
      ],
      retry: { eligible: false, blockReason: "submission_confirmed" },
    });
    env.jobs
      .sql(
        `UPDATE applications SET attempt = 1, state = 'submitted', submitted_at = ?,
          submission_outcome_id = ?, submission_outcome_json = ? WHERE id = ?`,
      )
      .run(
        Date.parse(dec5),
        legacyReceipt.id,
        JSON.stringify(legacyReceipt),
        row.id,
      );
  }

  // Reopen both legacy rows: succeeds without creating send_keys or send_markers, and omits raw ISO dates in summary.
  const reopenedYes = await reopenConfirmedSend({
    applications: env.applications,
    repository: env.guards,
    id: rowYes!.id,
    note: "Double-checking inbox",
    now: () => dec13Reopen,
  });
  expect(reopenedYes).toMatchObject({
    reopened: true,
    outcome: { outcome: "outcome_uncertain" },
  });
  expect(reopenedYes.outcome?.evidence[0]?.summary).toBe(
    "The person reopened this send for checking: Double-checking inbox",
  );
  expect(reopenedYes.outcome?.evidence[0]?.summary).not.toMatch(
    /\d{4}-\d{2}-\d{2}T/u,
  );
  // Reopening a second time returns not_confirmed.
  expect(
    await reopenConfirmedSend({
      applications: env.applications,
      repository: env.guards,
      id: rowYes!.id,
      now: () => dec13Reopen,
    }),
  ).toEqual({ reopened: false, reason: "not_confirmed" });

  const reopenedNo = await reopenConfirmedSend({
    applications: env.applications,
    repository: env.guards,
    id: rowNo!.id,
    now: () => dec13Reopen,
  });
  expect(reopenedNo.reopened).toBe(true);
  expect(reopenedNo.outcome?.evidence[0]?.summary).toBe(
    "The person reopened this send for checking.",
  );

  // Settle both ways via settleAllUnsettledApplicationSends.
  const settledYes = await settleAllUnsettledApplicationSends({
    repository: env.guards,
    jobId: String(rowYes!.jobId),
    applicationRecordId: `application_${rowYes!.id}`,
    resolution: "submitted",
    evidenceKind: "operator_confirmation",
    summary: "User verified submission on the employer site.",
    destination: { origin: "https://replica.test", safePath: "/apply" },
    now: dec13Check,
  });
  expect(settledYes.allSettled).toBe(true);
  expect(env.applications.getApplication(rowYes!.id)).toMatchObject({
    state: "submitted",
    submittedAt: dec5,
  });
  expect(
    env.applications.getSendHistory(rowYes!.id).map((r) => r.outcome),
  ).toEqual(["submitted", "outcome_uncertain", "submitted"]);

  const settledNo = await settleAllUnsettledApplicationSends({
    repository: env.guards,
    jobId: String(rowNo!.jobId),
    applicationRecordId: `application_${rowNo!.id}`,
    resolution: "not_submitted",
    evidenceKind: "operator_confirmation",
    summary: "User verified not submitted on the employer site.",
    destination: { origin: "https://replica.test", safePath: "/apply" },
    now: dec13Check,
  });
  expect(settledNo.allSettled).toBe(true);
  expect(env.applications.getApplication(rowNo!.id)?.submittedAt).toBeNull();
  expect(
    env.applications.getSendHistory(rowNo!.id).map((r) => r.outcome),
  ).toEqual(["submitted", "outcome_uncertain", "not_submitted"]);

  expect(env.jobs.sql("SELECT COUNT(*) AS n FROM send_keys").get()).toEqual({
    n: 0,
  });
  expect(env.jobs.sql("SELECT COUNT(*) AS n FROM send_markers").get()).toEqual({
    n: 0,
  });
});

it("redacts observed mailbox headers, URLs, and body excerpts in place across alreadyApplied, skipReason, error, and send-ledger evidence", async () => {
  const bareSender = "apply@lemon.io";
  const bareSubject = "Application to Lemon.io platform";
  const bareBody =
    "Thank you for applying to Lemon.io. Your profile is under review.";
  const mailboxUrl = "https://mail.google.com/mail/u/0/#inbox/msg-99";
  const mailboxBody = [
    `From: ${bareSender}`,
    `Subject: ${bareSubject}`,
    bareBody,
  ].join("\n");

  let onMailbox = false;
  let activeJobIndex = 0;
  const currentPage = (): RawApplyPage =>
    onMailbox
      ? makeRawPage({
          url: mailboxUrl,
          title: "Inbox",
          bodyText: mailboxBody,
          controls: [],
          actions: [],
          tabs: [
            {
              id: "primary",
              url: `https://replica.test/jobs/${activeJobIndex}/apply`,
              title: "Apply",
              active: false,
              primary: true,
            },
            {
              id: "mail",
              url: mailboxUrl,
              title: "Inbox",
              active: true,
              primary: false,
            },
          ],
        })
      : makeRawPage({
          url: `https://replica.test/jobs/${activeJobIndex}/apply`,
          tabs: [
            {
              id: "primary",
              url: `https://replica.test/jobs/${activeJobIndex}/apply`,
              title: "Apply",
              active: true,
              primary: true,
            },
          ],
        });

  const aiClient = scriptedAiClient([
    // Job 0: visit mailbox, then report alreadyApplied with raw header + URL + observed subject.
    { name: "open_tab", args: { url: mailboxUrl } },
    {
      name: "finish",
      args: {
        reason: `Checked ${mailboxUrl}: From: ${bareSender} | Subject: ${bareSubject} — ${bareBody}`,
        alreadyApplied: {
          appliedDate: "November 28, 2026",
          evidence: `Already applied on November 28, 2026 per ${bareSender} ("${bareSubject}")`,
        },
      },
    },
    // Job 1: submit_application, visit mailbox, record_send_outcome with mailbox body, then finish.
    { name: "submit_application", args: { ref: "a0" } },
    { name: "open_tab", args: { url: mailboxUrl } },
    {
      name: "record_send_outcome",
      args: (messages) => {
        const sendCallId = /sendCallId=([a-zA-Z0-9_-]+)/u.exec(
          JSON.stringify(messages),
        )?.[1];
        return {
          sendCallId,
          outcome: "confirmed",
          evidence: `Confirmed by email from ${bareSender}: "${bareSubject}" — ${bareBody}`,
        };
      },
    },
    {
      name: "finish",
      args: {
        reason: `Receipt seen at ${mailboxUrl}: ${bareBody}`,
      },
    },
  ]);

  const env = await setupUnmockedEnv({
    rawPage: makeRawPage(),
    aiClient,
    jobCount: 2,
  });
  let flowCount = 0;
  env.browser.executeApplicationFlow = vi.fn<
    NonNullable<BrowserSessionRuntime["executeApplicationFlow"]>
  >(async (_source, flowInput): Promise<ApplyExecutionResult> => {
    activeJobIndex = flowCount++;
    onMailbox = false;
    const baseSession = {
      readPage: () => Promise.resolve(currentPage()),
      navigate: (url: string) => Promise.resolve({ ok: true as const, url }),
      clickElement: env.clickElement,
      pressKey: () =>
        Promise.resolve({ ok: true as const, observedValue: "pressed" }),
      scroll: () => Promise.resolve({ ok: true as const, observedValue: "ok" }),
      wait: () => Promise.resolve({ ok: true as const, observedValue: "ok" }),
      goBack: () =>
        Promise.resolve({ ok: true as const, url: currentPage().url }),
      readText: () => Promise.resolve({ ok: true as const, text: "" }),
      fillText: (_ref: string, value: string) =>
        Promise.resolve({ ok: true as const, observedValue: value }),
      chooseOption: (_ref: string, value: string) =>
        Promise.resolve({ ok: true as const, observedValue: value }),
      setToggle: (_ref: string, checked: boolean) =>
        Promise.resolve({ ok: true as const, observedValue: String(checked) }),
      uploadFile: () =>
        Promise.resolve({ ok: true as const, observedValue: "resume.pdf" }),
      clickAction: () =>
        Promise.resolve({ ok: true as const, observedValue: "clicked" }),
      followLink: () =>
        Promise.resolve({ ok: true as const, url: currentPage().url }),
      openTab: (url: string) => {
        onMailbox = url.includes("mail.google.com");
        return Promise.resolve({ ok: true as const, url });
      },
      switchTab: (tabId: string) => {
        onMailbox = tabId === "mail";
        return Promise.resolve({ ok: true as const, url: currentPage().url });
      },
      readIntermediateWriteCount: () => 0,
      assertUrlAllowed: () => {},
    };
    return await flowInput.prepareApplicationForm({
      session: baseSession as never,
      currentUrl: `https://replica.test/jobs/${activeJobIndex}/apply`,
      startedAt: new Date().toISOString(),
      signal: new AbortController().signal,
      onProgress: () => {},
    });
  });

  await env.service.start();
  env.applications.applyJobs({
    selection: { ids: [env.ids[0]!, env.ids[1]!] },
  });

  await vi.waitFor(() => {
    const rows = env.applications.listApplications().rows;
    expect(
      rows.filter((r) => r.state === "skipped" || r.state === "submitted"),
    ).toHaveLength(2);
  });

  const rows = env.applications.listApplications().rows;
  const alreadyRow = rows.find((r) => r.jobId === env.ids[0])!;
  const submittedRow = rows.find((r) => r.jobId === env.ids[1])!;

  for (const row of [alreadyRow, submittedRow]) {
    const serialized = JSON.stringify({
      row,
      work: env.applications.getWork(row.id),
    });
    expect(serialized).not.toContain(bareSender);
    expect(serialized).not.toContain(bareSubject);
    expect(serialized).not.toContain("mail.google.com");
    expect(serialized).not.toContain("Thank you for applying to Lemon.io");
  }
  const alreadyWork = env.applications.getWork(alreadyRow.id);
  expect(alreadyWork?.execution.alreadyApplied?.appliedDate).toBe(
    "November 28, 2026",
  );
  expect(alreadyWork?.execution.alreadyApplied?.evidence).toContain(
    "@lemon.io",
  );
  expect(alreadyWork?.execution.alreadyApplied?.evidence).toContain(
    "[mailbox text omitted]",
  );
  expect(alreadyWork?.execution.skipReason).toContain("@lemon.io");
  expect(alreadyRow.error).toContain("@lemon.io");

  const ledgerOutcomes = (
    await env.guards.listSubmissionOutcomeRecords()
  ).filter((entry) => entry.jobId === String(env.ids[1]));
  const confirmedEvidence = ledgerOutcomes.find(
    (entry) => entry.outcome === "submitted",
  )?.evidence[0]?.summary;
  expect(confirmedEvidence).toBeTruthy();
  expect(confirmedEvidence).not.toContain(bareSender);
  expect(confirmedEvidence).not.toContain(bareSubject);
  expect(confirmedEvidence).not.toContain("Thank you for applying to Lemon.io");
  expect(confirmedEvidence).toContain("@lemon.io");
  expect(confirmedEvidence).toContain("[mailbox text omitted]");
});

it("checkUncertainSend falls back to a fresh read-only check tab when the retained tab is detached or person-held", async () => {
  const aiClient = scriptedAiClient([
    {
      id: "inv_mail",
      name: "record_send_investigation",
      args: {
        channel: "mailbox",
        result: "receipt_observed",
      },
    },
    {
      id: "rec_confirmed",
      name: "record_send_outcome",
      args: {
        sendCallId: "person_application_1_attempt_1_pressed",
        outcome: "confirmed",
        evidence:
          "Mailbox confirmation confirms the Quarry Tech application was received.",
      },
    },
    {
      id: "fin",
      name: "finish",
      args: {
        reason: "Confirmed received via mailbox.",
      },
    },
  ]);

  const env = await setupUnmockedEnv({
    rawPage: makeRawPage(),
    aiClient,
  });

  // Seed an uncertain person-pressed send on attempt 1
  env.jobs
    .sql(
      `INSERT INTO applications (id, job_id, mode, state, attempt, queued_at, updated_at, submission_outcome_id, submission_outcome_json)
       VALUES (1, ?, 'confirm_before_submit', 'uncertain', 1, 1000, 1000, 'person_application_1_attempt_1_pressed', ?)`,
    )
    .run(
      env.ids[0]!,
      JSON.stringify({
        id: "person_application_1_attempt_1_pressed",
        preflightId: "person_application_1_attempt_1",
        idempotencyKey: "person_application_1_attempt_1_pressed",
        authorityEnvelopeId: "person_application_1_attempt_1",
        authorityRevision: 1,
        runId: "application_run_1",
        jobId: String(env.ids[0]!),
        resultId: "application_1_attempt_1",
        applicationRecordId: "application_1",
        outcome: "outcome_uncertain",
        attemptedAt: "2026-12-21T14:43:39.410Z",
        verifiedAt: null,
        evidence: [
          {
            id: "person_ev_1",
            kind: "employer_site_state",
            observedAt: "2026-12-21T14:43:39.410Z",
            destination: { origin: "https://replica.test", safePath: "/apply" },
            artifactRefId: null,
            summary:
              "You pressed send on the site; it has not confirmed the application yet.",
          },
        ],
        retry: { eligible: false, blockReason: "outcome_uncertain" },
      }),
    );

  // Simulate a person-held native tab: hasApplicationPageBinding is true,
  // but readApplicationPageBinding throws because the automation Page detached.
  env.browser.hasApplicationPageBinding = vi.fn(() => Promise.resolve(true));
  env.browser.readApplicationPageBinding = vi.fn(() =>
    Promise.reject(
      new Error("The exact prepared application page is no longer open."),
    ),
  );
  const seenBindingKeys: string[] = [];
  const origExec = env.browser.executeApplicationFlow.bind(env.browser);
  env.browser.executeApplicationFlow = vi.fn<
    NonNullable<BrowserSessionRuntime["executeApplicationFlow"]>
  >(async (source, flowInput, opts) => {
    seenBindingKeys.push(flowInput.applicationPageBindingKey ?? "");
    return await origExec(source, flowInput, opts);
  });

  const result = await env.service.checkUncertainSend(1);
  expect(result.checked).toBe(true);
  expect(result.outcome).toBe("submitted");
  expect(result.state).toBe("submitted");
  // Must use a fresh read-only check key rather than the detached retained key
  expect(seenBindingKeys).toHaveLength(1);
  expect(seenBindingKeys[0]).toContain("application_1_attempt_1_check_");
});
