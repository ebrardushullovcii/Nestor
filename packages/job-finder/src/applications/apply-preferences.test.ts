import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AiBehaviorPreferenceSchema,
  ApplyExecutionResultSchema,
  ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER,
  ELIGIBILITY_CONFLICT_APPLY_ONCE_ANSWER,
  ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS,
  ELIGIBILITY_CONFLICT_SKIP_ANSWER,
  eligibilityConflictConfirmKey,
  isEligibilityConflictConfirmKey,
  type ApplicationAttestationKind,
  type ApplyPageSession,
  type FoundJob,
} from "@nestor/contracts";
import {
  createApplySystemPrompt,
  parseApplyProposal,
  verifyStructuredAtsPosting,
  type LLMClient,
} from "@nestor/browser-agent";
import type {
  BrowserSessionRuntime,
  ExecuteApplicationFlowInput,
} from "@nestor/browser-runtime";
import { createApplicationStore } from "@nestor/db/applications";
import {
  createPreferencesStore,
  createProfileStore,
  createResumeStore,
  createSendGuards,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { createDeterministicJobFinderAiClient } from "@nestor/ai-providers";
import {
  readSettingsTool,
  updateAiBehaviorTool,
} from "../assistant/tools/settings-tools";
import { createSeed } from "../test-fixtures";
import {
  createApplicationService,
  jobFitFactsInstruction,
} from "./application-service";
import { FACTS_RECHECK_INSTRUCTION } from "./facts-recheck";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const ALL_DECLARATIONS: readonly ApplicationAttestationKind[] = [
  "truthfulness_certification",
  "privacy_notice_acknowledgement",
  "terms_acceptance",
  "background_check_consent",
  "equal_opportunity_self_identification",
  "marketing_contact_consent",
];

function makeUkJob(index: number, overrides: Partial<FoundJob> = {}): FoundJob {
  return {
    title: `Backend Engineer ${index}`,
    company: `UK Employer ${index}`,
    location: "London, United Kingdom",
    workModes: ["hybrid"],
    url: `https://replica.test/jobs/uk-${index}`,
    applyUrl: `https://replica.test/apply/uk-${index}`,
    sourceId: "replica",
    sourceLabel: "Replica Board",
    sourceJobId: `uk-${index}`,
    postedAt: null,
    salaryText: null,
    summary: "Backend role requiring UK right to work.",
    description:
      "Applicants must have valid UK work authorization. Form asks Do you have UK right to work? (Yes / No).",
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: "Mid",
    employmentType: "Full-time",
    ...overrides,
  };
}

async function seedResumePdf(dir: string) {
  const pdfPath = path.join(dir, "resume.pdf");
  const pdfBytes = Buffer.from("%PDF-1.4\n%test-resume\n");
  await writeFile(pdfPath, pdfBytes);
  const pdfSha = createHash("sha256").update(pdfBytes).digest("hex");
  return { pdfPath, pdfSha };
}

describe("Apply representation and eligibility-conflict preferences", () => {
  it("migrates legacy DBs cleanly without silently opting into representMe, defaults eligibilityConflictBehavior=ask_once, and preserves saved declarations", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "nestor-apply-prefs-mig-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const dbPath = path.join(dir, "workspace.sqlite");

    const initial = openJobStore(dbPath);
    const prefs = createPreferencesStore(initial);
    // Fresh profile must also start with representMe=false (affirmative opt-in).
    expect(
      AiBehaviorPreferenceSchema.parse(prefs.settings.read().aiBehavior ?? {})
        .applying.representMe,
    ).toBe(false);

    prefs.settings.patch({
      lists: {
        "aiBehavior.applying.preApprovedDeclarations": [
          "terms_acceptance",
          "privacy_notice_acknowledgement",
        ],
      },
    });
    // Simulate a pre-migration database without the three new columns.
    initial.db.exec(
      "ALTER TABLE profile_settings DROP COLUMN ai_behavior_applying_represent_me",
    );
    initial.db.exec(
      "ALTER TABLE profile_settings DROP COLUMN ai_behavior_applying_eligibility_conflict_behavior",
    );
    initial.db.exec(
      "ALTER TABLE applications DROP COLUMN eligibility_conflict_confirmed",
    );
    initial.close();

    const reopened = openJobStore(dbPath);
    cleanups.push(() => reopened.close());
    const migratedPrefs = createPreferencesStore(reopened);
    const read = migratedPrefs.settings.read();
    const applying = AiBehaviorPreferenceSchema.parse(
      read.aiBehavior ?? {},
    ).applying;

    expect(applying.representMe).toBe(false);
    expect(applying.eligibilityConflictBehavior).toBe("ask_once");
    expect(applying.preApprovedDeclarations).toEqual([
      "terms_acceptance",
      "privacy_notice_acknowledgement",
    ]);

    // Explicitly opting into representMe and then turning it back off preserves saved declarations.
    migratedPrefs.settings.patch({
      fields: { "aiBehavior.applying.representMe": true },
    });
    expect(
      AiBehaviorPreferenceSchema.parse(
        migratedPrefs.settings.read().aiBehavior ?? {},
      ).applying.representMe,
    ).toBe(true);

    migratedPrefs.settings.patch({
      fields: { "aiBehavior.applying.representMe": false },
    });
    const afterOff = AiBehaviorPreferenceSchema.parse(
      migratedPrefs.settings.read().aiBehavior ?? {},
    ).applying;
    expect(afterOff.representMe).toBe(false);
    expect(afterOff.preApprovedDeclarations).toEqual([
      "terms_acceptance",
      "privacy_notice_acknowledgement",
    ]);
  });

  it("confirms one pick or the displayed waiting group, undoes the group, and releases a skipped form without changing Daily", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "nestor-apply-prefs-form-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const { pdfPath, pdfSha } = await seedResumePdf(dir);

    const store: JobStore = openJobStore(":memory:");
    cleanups.push(() => store.close());
    const seed = createSeed();
    seed.profile.baseResume.storagePath = pdfPath;
    seed.profile.baseResume.sha256 = pdfSha;
    seed.settings.resumeApplicationMode = "original_resume";
    seed.settings.writeResumesOnShortlist = false;

    const profileStore = createProfileStore(store);
    profileStore.replace(seed.profile);
    const preferences = createPreferencesStore(store);
    preferences.settings.replace(seed.settings);
    preferences.goals.replace(seed.searchPreferences);

    const applications = createApplicationStore(store);
    const resumes = createResumeStore(store);
    const sendGuards = createSendGuards(store);

    const observedInputs: Array<{
      jobUrl: string;
      representMe: boolean | undefined;
      eligibilityConflictPolicy: string | undefined;
      eligibilityConflictConfirmed: boolean | undefined;
      preApprovedAttestationKinds: readonly string[] | undefined;
    }> = [];

    const executeApplicationFlow = vi.fn(
      (_source: string, input: ExecuteApplicationFlowInput) => {
        observedInputs.push({
          jobUrl: input.job.canonicalUrl,
          representMe: input.representMe,
          eligibilityConflictPolicy: input.eligibilityConflictPolicy,
          eligibilityConflictConfirmed: input.eligibilityConflictConfirmed,
          preApprovedAttestationKinds: input.preApprovedAttestationKinds,
        });
        if (input.eligibilityConflictPolicy === "ask_once") {
          const matchingApp = applications
            .listApplications()
            .rows.find(
              (row) =>
                store.getJob(row.jobId)?.url === input.job.canonicalUrl,
            );
          if (matchingApp) {
            const key = eligibilityConflictConfirmKey(matchingApp.id);
            expect(isEligibilityConflictConfirmKey(key)).toBe(true);
            applications.needsYou.request(
              {
                applicationId: matchingApp.id,
                attempt: matchingApp.attempt,
                fieldKey: key,
                kind: "question",
                key,
                scope: { siteOrigin: "https://replica.test" },
                prompt:
                  "This job states an eligibility requirement that conflicts with your profile: UK right to work required.",
                input: "choice",
                options: [...ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS],
                reusePrompt: false,
                answerScope: "employer",
                askReason: {
                  kind: "no_source",
                  check: "eligibility_conflict_confirmation",
                  detail: "UK right to work required (no UK permit in profile).",
                  eligibilityConflict: {
                    kind: "work_authorization",
                    requirement: "UK right to work required.",
                    applicantFact: "No UK permit.",
                  },
                },
              },
              { reuseAnswers: false, degradeOnConflict: true },
            );
          }
          return Promise.resolve(
            ApplyExecutionResultSchema.parse({
              state: "paused",
              outcome: null,
              submittedAt: null,
              nextActionLabel: "Confirm in Needs you",
              summary: "Confirm applying despite eligibility requirement",
              detail:
                "Posting requires UK work permit; profile says no UK permit, and form accepts an honest No.",
              questions: [],
              blocker: null,
              replay: {
                lastUrl: input.job.applicationUrl ?? input.job.canonicalUrl,
              },
              stepReceipts: [],
            }),
          );
        }
        return Promise.resolve(
          ApplyExecutionResultSchema.parse({
            state: "ready",
            outcome: "ready_for_review",
            submittedAt: null,
            nextActionLabel: "Review and send",
            summary: `Prepared ${input.job.title} with honest No for UK work permit`,
            detail: "Filled honestly with real profile details.",
            questions: [],
            blocker: null,
            replay: {
              lastUrl: input.job.applicationUrl ?? input.job.canonicalUrl,
            },
            stepReceipts: [],
          }),
        );
      },
    );

    // Verify parseApplyProposal accepts eligibilityConflictConfirmation with needsPerson: true and empty forPerson.
    const parsedProposal = parseApplyProposal(
      "finish",
      JSON.stringify({
        reason: "Posting requires UK right to work; form accepts honest No.",
        needsPerson: true,
        eligibilityConflictConfirmation: {
          kind: "work_authorization",
          requirement: "UK right to work required",
          applicantFact: "Profile shows no UK work permit",
        },
      }),
    );
    expect(parsedProposal.ok).toBe(true);
    if (parsedProposal.ok && parsedProposal.proposal.tool === "finish") {
      expect(parsedProposal.proposal.needsPerson).toBe(true);
      expect(parsedProposal.proposal.eligibilityConflictConfirmation).toEqual({
        kind: "work_authorization",
        requirement: "UK right to work required",
        applicantFact: "Profile shows no UK work permit",
      });
    }

    const releaseApplicationPageBinding = vi.fn(() => Promise.resolve());
    const browser = {
      executeApplicationFlow,
      releaseApplicationPageBinding,
      transferApplicationPageBinding: vi.fn(() => Promise.resolve(true)),
      handApplicationPageToPerson: vi.fn(() => Promise.resolve({ ok: true })),
    } as unknown as BrowserSessionRuntime;

    const documentManager = {
      renderResumeArtifact: vi.fn(() =>
        Promise.resolve({
          fileName: "resume.pdf",
          storagePath: pdfPath,
          format: "pdf",
          sha256: pdfSha,
        }),
      ),
    } as never;

    const onError = vi.fn();
    const service = createApplicationService({
      jobs: store,
      applications,
      browser,
      aiClient: createDeterministicJobFinderAiClient(),
      documentManager,
      authorityRepository: sendGuards,
      readInputs: () =>
        Promise.resolve({
          profile: profileStore.read(),
          settings: preferences.settings.read(),
          searchPreferences: preferences.goals.read(),
        }),
      isPaused: () => Promise.resolve(false),
      authorizeSending: () => Promise.resolve(null),
      isHoldingCurrent: () => Promise.resolve(false),
      onError,
    });
    cleanups.push(() => service.stop());

    // Add 5 jobs: job1 (apply once), job2 (skip), job3 (always apply), job4 (sibling waiting), job5 (Daily run)
    const ids = store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeUkJob(1),
        makeUkJob(2),
        makeUkJob(3),
        makeUkJob(4),
        makeUkJob(5),
      ],
    }).added;
    const [job1, job2, job3, job4, job5] = ids as [
      number,
      number,
      number,
      number,
      number,
    ];
    store.setFit([
      {
        id: job1,
        score: 18,
        summary: "Low fit score role.",
        reasons: [],
        gaps: ["Skill gap"],
      },
    ]);
    store.moveJobs({ selection: { ids }, to: "shortlisted" });
    for (const id of ids) {
      resumes.startWriting(id, "original");
      resumes.finishWriting(id, null);
    }

    // Verify low fit score instruction explicitly says a low fitScore is never an eligibility conflict.
    const lowFitText = jobFitFactsInstruction(store.getJob(job1)!);
    expect(lowFitText).toContain("fitScore=18");
    expect(lowFitText).toContain(
      "a low fitScore is never itself an eligibility conflict",
    );

    // Verify structured fitEligibility (e.g. compatible relocation+sponsorship) reaches Apply.
    const compatText = jobFitFactsInstruction({
      ...store.getJob(job1)!,
      fit: {
        score: 78,
        summary: "Strong fit with visa sponsorship.",
        reasons: [],
        gaps: [],
        scoredAt: "2026-12-16T00:00:00.000Z",
        eligibility: {
          assessment: "compatible",
          kind: "hybrid",
          countries: ["NL"],
          quote: "Visa sponsorship and relocation compensation to expats",
          explanation: "Relocation and visa sponsorship offered for NL.",
        },
      },
    });
    expect(compatText).toContain("fitEligibility=");
    expect(compatText).toContain(
      "Visa sponsorship and relocation compensation to expats",
    );

    // Queue job1..job4 explicitly; queue job5 as Daily-run-owned.
    applications.applyJobs({ selection: { ids: [job1, job2, job3, job4] } });
    store
      .sql(
        `INSERT INTO daily_run_cycles (
           id, trigger, status, phase, started_at,
           found_count, shortlisted_count, applied_count, sent_count,
           needs_you_count, skipped_blocked_employers_count, skipped_cap_count
         ) VALUES ('cycle_1', 'scheduled', 'running', 'applying', ?, 0, 0, 0, 0, 0, 0, 0)`,
      )
      .run(Date.now());
    store
      .sql(
        "INSERT INTO daily_run_shortlist (job_id, cycle_id) VALUES (?, 'cycle_1')",
      )
      .run(job5);
    applications.applyJobs({
      selection: { ids: [job5] },
      bulk: true,
      quietNeedsYou: true,
    });
    const app5 = applications.forJobs([job5])[0]!;
    expect(applications.isDailyRunOwned(app5.id)).toBe(true);

    await service.start();
    await vi.waitFor(
      () => {
        expect(observedInputs.length).toBeGreaterThanOrEqual(5);
      },
      { timeout: 10_000 },
    );
    await vi.waitFor(
      () => {
        expect(applications.needsYou.triage().writeUpload).toHaveLength(4);
      },
      { timeout: 10_000 },
    );

    const byUrl = new Map(observedInputs.map((entry) => [entry.jobUrl, entry]));
    expect(byUrl.get("https://replica.test/jobs/uk-1")).toMatchObject({
      representMe: false,
      eligibilityConflictPolicy: "ask_once",
      eligibilityConflictConfirmed: false,
    });
    expect(byUrl.get("https://replica.test/jobs/uk-5")).toMatchObject({
      representMe: false,
      eligibilityConflictPolicy: "skip",
      eligibilityConflictConfirmed: false,
    });

    service.stop();

    const [app1, app2, app3, app4] = [job1, job2, job3, job4].map(
      (id) => applications.forJobs([id])[0]!,
    ) as [
      ReturnType<typeof applications.forJobs>[number],
      ReturnType<typeof applications.forJobs>[number],
      ReturnType<typeof applications.forJobs>[number],
      ReturnType<typeof applications.forJobs>[number],
    ];

    // All 4 confirmation cards appear in writeUpload (never answerOnce -> no scope picker required).
    const triage = applications.needsYou.triage();
    expect(triage.answerOnce).toHaveLength(0);
    expect(triage.writeUpload).toHaveLength(4);

    const taskFor = (appId: number) =>
      triage.writeUpload.find(
        (item) => item.task.key === eligibilityConflictConfirmKey(appId),
      )!.task;
    const task1 = taskFor(app1.id);
    const task2 = taskFor(app2.id);
    const task3 = taskFor(app3.id);
    const task4 = taskFor(app4.id);

    // 1) Confirm ONCE for app1 (via direct needsYou.answer with no scope picker):
    // only app1 confirmed & re-queued; durable setting stays ask_once; nothing saved to form_answers.
    const onceDirect = applications.needsYou.answer({
      id: task1.id,
      answer: ELIGIBILITY_CONFLICT_APPLY_ONCE_ANSWER,
      remember: false,
    });
    expect(onceDirect).toEqual({ resolved: true, queued: 1 });
    expect(applications.isEligibilityConflictConfirmed(app1.id)).toBe(true);
    expect(applications.isEligibilityConflictConfirmed(app2.id)).toBe(false);
    expect(applications.isEligibilityConflictConfirmed(app3.id)).toBe(false);
    expect(applications.isEligibilityConflictConfirmed(app4.id)).toBe(false);
    expect(
      AiBehaviorPreferenceSchema.parse(
        preferences.settings.read().aiBehavior ?? {},
      ).applying.eligibilityConflictBehavior,
    ).toBe("ask_once");
    expect(
      (store.sql("SELECT COUNT(*) AS n FROM form_answers").get() as { n: number })
        .n,
    ).toBe(0);

    // Real claim/resume of app1: receives eligibilityConflictPolicy="always_apply", eligibilityConflictConfirmed=true!
    observedInputs.length = 0;
    const resumedService = createApplicationService({
      jobs: store,
      applications,
      browser,
      aiClient: createDeterministicJobFinderAiClient(),
      documentManager,
      authorityRepository: sendGuards,
      readInputs: () =>
        Promise.resolve({
          profile: profileStore.read(),
          settings: preferences.settings.read(),
          searchPreferences: preferences.goals.read(),
        }),
      isPaused: () => Promise.resolve(false),
      authorizeSending: () => Promise.resolve(null),
      isHoldingCurrent: () => Promise.resolve(false),
      onError,
    });
    cleanups.push(() => resumedService.stop());
    await resumedService.start();
    await vi.waitFor(
      () => {
        expect(
          observedInputs.some(
            (entry) => entry.jobUrl === "https://replica.test/jobs/uk-1",
          ),
        ).toBe(true);
      },
      { timeout: 10_000 },
    );
    expect(
      observedInputs.find(
        (entry) => entry.jobUrl === "https://replica.test/jobs/uk-1",
      ),
    ).toMatchObject({
      eligibilityConflictPolicy: "always_apply",
      eligibilityConflictConfirmed: true,
    });
    // 2) Skip app2 explicitly: app2 skipped; app3 & app4 still waiting; setting still ask_once.
    const skipResult = applications.needsYou.answerGroup({
      taskIds: [task2.id],
      answer: ELIGIBILITY_CONFLICT_SKIP_ANSWER,
      answerScope: "employer",
      applicationIds: [app2.id],
    });
    expect(skipResult.resolved).toBe(1);
    expect(skipResult.queued).toBe(0);
    expect(applications.getApplication(app2.id)).toMatchObject({
      state: "skipped",
      error: "You skipped this job. Nestor didn’t send an application. UK right to work required.",
    });
    expect(applications.isEligibilityConflictConfirmed(app2.id)).toBe(false);
    expect(skipResult.undoId).not.toBeNull();
    await vi.waitFor(
      () => expect(releaseApplicationPageBinding).toHaveBeenCalledWith(
        "target_site",
        `application_${app2.id}_attempt_${app2.attempt}`,
      ),
      { timeout: 5_000 },
    );
    resumedService.stop();

    // 3) Both remaining picks are waiting on work authorization.
    const scope = applications.needsYou.details(task3.id)?.task.eligibilityContinuation;
    expect(scope).toMatchObject({ applicationIds: [app3.id, app4.id], ready: 2 });
    const alwaysResult = applications.needsYou.answerGroup({
      taskIds: [task3.id],
      answer: ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER,
      answerScope: "employer",
      applicationIds: scope!.applicationIds,
    });
    expect(alwaysResult.resolved).toBe(2);
    expect(alwaysResult.queued).toBe(2);
    expect(applications.isEligibilityConflictConfirmed(app3.id)).toBe(true);
    expect(applications.isEligibilityConflictConfirmed(app4.id)).toBe(true);
    expect(applications.getApplication(app4.id)?.state).toBe("queued");
    expect(applications.needsYou.details(task4.id)).toBeNull();
    expect(
      AiBehaviorPreferenceSchema.parse(
        preferences.settings.read().aiBehavior ?? {},
      ).applying.eligibilityConflictBehavior,
    ).toBe("always_apply");
    expect(alwaysResult.undoId).not.toBeNull();

    // One Undo restores the preference and both pending decisions.
    const undone = applications.needsYou.undoBulk({
      undoId: alwaysResult.undoId!,
    });
    expect(undone.changed).toBeGreaterThan(0);
    expect(
      AiBehaviorPreferenceSchema.parse(
        preferences.settings.read().aiBehavior ?? {},
      ).applying.eligibilityConflictBehavior,
    ).toBe("ask_once");
    expect(applications.isEligibilityConflictConfirmed(app3.id)).toBe(false);
    expect(applications.getApplication(app3.id)?.state).toBe("needs_you");
    expect(applications.isEligibilityConflictConfirmed(app4.id)).toBe(false);
    expect(applications.getApplication(app4.id)?.state).toBe("needs_you");
    expect(applications.needsYou.details(task4.id)).not.toBeNull();
    expect(applications.needsYou.answerProgress().filter(
      ({ id }) => id === app3.id || id === app4.id,
    )).toEqual([]);

    // Turning on both preferences in Settings is different from answering
    // a card. New picks use both instructions without a per-job confirmation.
    preferences.settings.patch({
      fields: {
        "aiBehavior.applying.eligibilityConflictBehavior": "always_apply",
        "aiBehavior.applying.representMe": true,
      },
    });
    const [next] = store.saveFoundJobs({ searchId: null, jobs: [makeUkJob(6)] }).added;
    store.moveJobs({ selection: { ids: [next!] }, to: "shortlisted" });
    resumes.startWriting(next!, "original");
    resumes.finishWriting(next!, null);
    applications.applyJobs({ selection: { ids: [next!] } });
    await resumedService.start();
    await vi.waitFor(() => {
      expect(observedInputs.find((entry) => entry.jobUrl === "https://replica.test/jobs/uk-6"))
        .toMatchObject({
          eligibilityConflictPolicy: "always_apply",
          eligibilityConflictConfirmed: false,
          representMe: true,
        });
    }, { timeout: 10_000 });
    expect(applications.needsYou.details(task3.id)).not.toBeNull();
    expect(applications.needsYou.details(task4.id)).not.toBeNull();
    expect(onError).not.toHaveBeenCalled();
  });

  it("never loops on nondefault declarations (all 6 enabled), reopens only for relevant permission changes, and never gratuitously reopens", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "nestor-digest-loop-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const { pdfPath, pdfSha } = await seedResumePdf(dir);

    const store: JobStore = openJobStore(":memory:");
    cleanups.push(() => store.close());
    const seed = createSeed();
    seed.profile.baseResume.storagePath = pdfPath;
    seed.profile.baseResume.sha256 = pdfSha;
    seed.settings.resumeApplicationMode = "original_resume";
    seed.settings.writeResumesOnShortlist = false;
    // Enable ALL 6 declarations (nondefault!) — this previously triggered a 31+ attempt loop.
    seed.settings.aiBehavior = AiBehaviorPreferenceSchema.parse({
      applying: {
        representMe: false,
        eligibilityConflictBehavior: "ask_once",
        preApprovedDeclarations: [...ALL_DECLARATIONS],
      },
    });

    const profileStore = createProfileStore(store);
    profileStore.replace(seed.profile);
    const preferences = createPreferencesStore(store);
    preferences.settings.replace(seed.settings);
    preferences.goals.replace(seed.searchPreferences);

    const applications = createApplicationStore(store);
    const resumes = createResumeStore(store);
    const sendGuards = createSendGuards(store);

    const attempts: Array<{
      representMe: boolean | undefined;
      declarations: readonly string[] | undefined;
    }> = [];
    const executeApplicationFlow = vi.fn(
      (_source: string, input: ExecuteApplicationFlowInput) => {
        attempts.push({
          representMe: input.representMe,
          declarations: input.preApprovedAttestationKinds,
        });
        return Promise.resolve(
          ApplyExecutionResultSchema.parse({
            state: "paused",
            outcome: null,
            submittedAt: null,
            nextActionLabel: "Answer in Needs you",
            summary: "Waiting for person",
            detail: "Needs an answer.",
            questions: [
              {
                id: "own-words-essay",
                prompt: "Why do you want to work at Northstar?",
                answerControlType: "text",
                detectedAt: new Date().toISOString(),
              },
            ],
            blocker: null,
            replay: {
              lastUrl: input.job.applicationUrl ?? input.job.canonicalUrl,
            },
            stepReceipts: [],
          }),
        );
      },
    );

    const browser = {
      executeApplicationFlow,
      releaseApplicationPageBinding: vi.fn(() => Promise.resolve()),
      transferApplicationPageBinding: vi.fn(() => Promise.resolve(true)),
      handApplicationPageToPerson: vi.fn(() => Promise.resolve({ ok: true })),
    } as unknown as BrowserSessionRuntime;

    const documentManager = {
      renderResumeArtifact: vi.fn(() =>
        Promise.resolve({
          fileName: "resume.pdf",
          storagePath: pdfPath,
          format: "pdf",
          sha256: pdfSha,
        }),
      ),
    } as never;

    const onError = vi.fn();
    const reviews: Array<{
      changes: Record<string, Array<Record<string, unknown>> | null>;
      waitingEmployers: string[];
      reopenedEmployers: string[];
    }> = [];
    const makeService = () =>
      createApplicationService({
        jobs: store,
        applications,
        browser,
        aiClient: {
          ...createDeterministicJobFinderAiClient(),
          chatWithTools: (messages, _tools, options) => {
            if (!options?.conversationKey?.startsWith("facts-recheck:")) {
              return Promise.reject(
                new Error(
                  `Unexpected chatWithTools call: ${options?.conversationKey}`,
                ),
              );
            }
            const payload = JSON.parse(String(messages[1]!.content)) as {
              changes: Record<string, Array<Record<string, unknown>> | null>;
              waitingApplications: Array<{
                applicationId: number;
                employer: string;
                changesSince: string;
                openQuestions: Array<{ questionId: number; question: string }>;
              }>;
            };
            const reopen = payload.waitingApplications.filter((app) => {
              const diffs = payload.changes[app.changesSince] ?? [];
              const repOn = diffs.some(
                (change) =>
                  change.fact === "permissions.representMe" &&
                  change.after === true,
              );
              return (
                repOn &&
                app.openQuestions.some((q) => q.question.includes("Northstar"))
              );
            });
            reviews.push({
              changes: payload.changes,
              waitingEmployers: payload.waitingApplications.map(
                (app) => app.employer,
              ),
              reopenedEmployers: reopen.map((app) => app.employer),
            });
            return Promise.resolve({
              content: JSON.stringify({
                reopen: reopen.map((app) => ({
                  applicationId: app.applicationId,
                  questionIds: app.openQuestions.map((q) => q.questionId),
                  why: "representMe opt-in allows drafting this own-words answer.",
                })),
              }),
            });
          },
        },
        documentManager,
        authorityRepository: sendGuards,
        readInputs: () =>
          Promise.resolve({
            profile: profileStore.read(),
            settings: preferences.settings.read(),
            searchPreferences: preferences.goals.read(),
          }),
        isPaused: () => Promise.resolve(false),
        authorizeSending: () => Promise.resolve(null),
        isHoldingCurrent: () => Promise.resolve(false),
        onError,
      });

    const [jobId] = store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeUkJob(99, {
          title: "Senior Engineer",
          company: "Northstar",
          url: "https://northstar.replica.test/jobs/99",
          applyUrl: "https://northstar.replica.test/apply/99",
        }),
      ],
    }).added as [number];
    store.moveJobs({ selection: { ids: [jobId] }, to: "shortlisted" });
    resumes.startWriting(jobId, "original");
    resumes.finishWriting(jobId, null);
    applications.applyJobs({ selection: { ids: [jobId] } });

    const baseNow = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(baseNow);
    cleanups.push(() => clock.mockRestore());

    const service = makeService();
    cleanups.push(() => service.stop());
    await service.start();

    await vi.waitFor(() => expect(executeApplicationFlow).toHaveBeenCalledOnce());
    await vi.waitFor(() =>
      expect(applications.forJobs([jobId])[0]?.state).toBe("needs_you"),
    );

    // Let quiet period & wake settle — MUST NOT loop with all 6 nondefault declarations!
    clock.mockReturnValue(baseNow + 15_000);
    for (let i = 0; i < 4; i += 1) {
      service.wake();
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(executeApplicationFlow).toHaveBeenCalledTimes(1);
    expect(reviews).toHaveLength(0);
    const appRow = applications.forJobs([jobId])[0]!;
    expect(appRow.attempt).toBe(1);

    // Unrelated setting changes MUST NOT advance facts revision or reopen the waiting form.
    clock.mockReturnValue(baseNow + 16_000);
    preferences.settings.patch({
      fields: {
        "aiBehavior.applying.coverLetterPolicy": "when_possible",
        "aiBehavior.applying.writtenAnswerLength": "full",
        "aiBehavior.applying.eligibilityConflictBehavior": "skip",
      },
    });
    clock.mockReturnValue(baseNow + 30_000);
    for (let i = 0; i < 4; i += 1) {
      service.wake();
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(executeApplicationFlow).toHaveBeenCalledTimes(1);
    expect(reviews).toHaveLength(0);

    // Relevant change: affirmatively enabling representMe (false -> true) triggers one review, reopens ONCE and then stops.
    clock.mockReturnValue(baseNow + 31_000);
    preferences.settings.patch({
      fields: { "aiBehavior.applying.representMe": true },
    });
    // Still inside quiet period: must not review or reopen early.
    clock.mockReturnValue(baseNow + 40_999);
    service.wake();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(executeApplicationFlow).toHaveBeenCalledTimes(1);
    expect(reviews).toHaveLength(0);

    clock.mockReturnValue(baseNow + 41_000);
    service.wake();
    await vi.waitFor(() =>
      expect(executeApplicationFlow).toHaveBeenCalledTimes(2),
    );
    await vi.waitFor(() =>
      expect(applications.forJobs([jobId])[0]).toMatchObject({
        attempt: 2,
        state: "needs_you",
      }),
    );
    expect(attempts[1]?.representMe).toBe(true);
    expect(reviews).toHaveLength(1);
    expect(Object.values(reviews[0]!.changes)[0]).toEqual([
      { fact: "permissions.representMe", before: false, after: true },
    ]);

    // Must NOT loop after Attempt 2 finishes with representMe=true!
    clock.mockReturnValue(baseNow + 60_000);
    for (let i = 0; i < 4; i += 1) {
      service.wake();
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(executeApplicationFlow).toHaveBeenCalledTimes(2);
    expect(reviews).toHaveLength(1);

    // Turning representMe OFF (true -> false) goes to the model (no code prefilter),
    // which declines to reopen and settles cleanly without re-running Apply.
    clock.mockReturnValue(baseNow + 61_000);
    preferences.settings.patch({
      fields: { "aiBehavior.applying.representMe": false },
    });
    clock.mockReturnValue(baseNow + 72_000);
    service.wake();
    await vi.waitFor(() => expect(reviews).toHaveLength(2));
    for (let i = 0; i < 3; i += 1) {
      service.wake();
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(reviews).toHaveLength(2);
    expect(reviews[1]!.reopenedEmployers).toEqual([]);
    expect(Object.values(reviews[1]!.changes)[0]).toEqual([
      { fact: "permissions.representMe", before: true, after: false },
    ]);
    expect(executeApplicationFlow).toHaveBeenCalledTimes(2);

    // Restarting the service with nondefault declarations still MUST NOT review or reopen.
    service.stop();
    const restarted = makeService();
    cleanups.push(() => restarted.stop());
    clock.mockReturnValue(baseNow + 90_000);
    await restarted.start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reviews).toHaveLength(2);
    expect(executeApplicationFlow).toHaveBeenCalledTimes(2);

    // An application parked ONLY on an eligibility_conflict_confirm card must
    // NEVER enter factsRecheck or be reopened when declarations or representMe change.
    const [confirmJobId] = store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeUkJob(100, {
          title: "Platform Engineer",
          company: "Northstar UK",
          url: "https://northstar.replica.test/jobs/100",
          applyUrl: "https://northstar.replica.test/apply/100",
        }),
      ],
    }).added as [number];
    store.moveJobs({ selection: { ids: [confirmJobId] }, to: "shortlisted" });
    resumes.startWriting(confirmJobId, "original");
    resumes.finishWriting(confirmJobId, null);
    applications.applyJobs({ selection: { ids: [confirmJobId] } });
    const confirmApp = applications.forJobs([confirmJobId])[0]!;
    const confirmKey = eligibilityConflictConfirmKey(confirmApp.id);
    // Simulate a running attempt pausing strictly on eligibility_conflict_confirm.
    store
      .sql("UPDATE applications SET state = 'running', attempt = 1 WHERE id = ?")
      .run(confirmApp.id);
    applications.setResumeArtifact(
      confirmApp.id,
      1,
      {
        id: "resume_1",
        jobId: String(confirmJobId),
        source: "original_upload",
        level: "original",
        fileName: "resume.pdf",
        filePath: pdfPath,
        sha256: pdfSha,
        sourceDocumentId: null,
        exportArtifactId: null,
        approvedAt: null,
      },
      "facts:olddecl:rep0:ask_once",
    );
    applications.needsYou.request(
      {
        applicationId: confirmApp.id,
        attempt: 1,
        fieldKey: confirmKey,
        kind: "question",
        key: confirmKey,
        scope: { siteOrigin: "https://northstar.replica.test" },
        prompt: "Confirm applying despite eligibility requirement?",
        input: "choice",
        options: [...ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS],
        reusePrompt: false,
        answerScope: "employer",
        askReason: {
          kind: "no_source",
          check: "eligibility_conflict_confirmation",
          detail: "UK permit required.",
        },
      },
      { reuseAnswers: false, degradeOnConflict: true },
    );
    expect(applications.getApplication(confirmApp.id)?.state).toBe("needs_you");

    clock.mockReturnValue(baseNow + 91_000);
    preferences.settings.patch({
      fields: { "aiBehavior.applying.representMe": true },
      lists: {
        "aiBehavior.applying.preApprovedDeclarations": [
          "truthfulness_certification",
          "terms_acceptance",
        ],
      },
    });
    clock.mockReturnValue(baseNow + 105_000);
    for (let i = 0; i < 4; i += 1) {
      restarted.wake();
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(applications.getApplication(confirmApp.id)?.state).toBe("needs_you");
    expect(applications.getApplication(confirmApp.id)?.attempt).toBe(1);
    expect(
      reviews.some((review) =>
        review.waitingEmployers.includes("Northstar UK"),
      ),
    ).toBe(false);
    expect(onError).not.toHaveBeenCalled();
  });

  it("rechecks waiting forms on representMe, declaration, and salaryDisclosure changes with one model decision, waking only matching employers while protecting unrelated forms, drafts, parked cards, access handoffs, file uploads, and hard eligibility confirmations", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "nestor-perm-targeting-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const { pdfPath, pdfSha } = await seedResumePdf(dir);

    const store: JobStore = openJobStore(":memory:");
    cleanups.push(() => store.close());
    const seed = createSeed();
    seed.profile.baseResume.storagePath = pdfPath;
    seed.profile.baseResume.sha256 = pdfSha;
    seed.settings.resumeApplicationMode = "original_resume";
    seed.settings.writeResumesOnShortlist = false;
    seed.settings.salaryDisclosure = "pause_for_user";
    seed.settings.aiBehavior = AiBehaviorPreferenceSchema.parse({
      applying: {
        representMe: false,
        eligibilityConflictBehavior: "ask_once",
      },
    });

    const profileStore = createProfileStore(store);
    profileStore.replace(seed.profile);
    const preferences = createPreferencesStore(store);
    preferences.settings.replace(seed.settings);
    preferences.goals.replace(seed.searchPreferences);

    const applications = createApplicationStore(store);
    const resumes = createResumeStore(store);
    const sendGuards = createSendGuards(store);

    const questionsByCompany: Record<
      string,
      Array<{ id: string; prompt: string; input: "text" | "boolean" | "file" }>
    > = {
      Northstar: [
        {
          id: "own-words",
          prompt:
            "In your own words (no generic AI), why do you want to work at Northstar?",
          input: "text",
        },
      ],
      "Consent Co": [
        {
          id: "mkt-consent",
          prompt: "May we contact you about future opportunities?",
          input: "boolean",
        },
      ],
      "Pay Co": [
        {
          id: "salary-exp",
          prompt: "What is your expected annual salary?",
          input: "text",
        },
      ],
      "River B": [
        {
          id: "prior-emp",
          prompt: "Have you previously worked at River B?",
          input: "text",
        },
      ],
      "Spruce C": [
        {
          id: "call-time",
          prompt: "When can we call you?",
          input: "text",
        },
      ],
      "Drafting Co": [
        {
          id: "draft-own-words",
          prompt:
            "In your own words (no generic AI), tell us about your proudest system.",
          input: "text",
        },
      ],
      "Parked Co": [
        {
          id: "parked-own-words",
          prompt:
            "In your own words (no generic AI), describe how you debug production issues.",
          input: "text",
        },
      ],
      "Access Co": [
        {
          id: "access-own-words",
          prompt:
            "In your own words (no generic AI), why do you want to join Access Co?",
          input: "text",
        },
      ],
      "File Co": [
        {
          id: "portfolio-upload",
          prompt: "Upload your portfolio PDF",
          input: "file",
        },
      ],
    };

    const observedInputs: Array<{
      company: string;
      representMe: boolean | undefined;
      declarations: readonly string[] | undefined;
      salaryDisclosure: string | undefined;
    }> = [];
    const attemptsByCompany: Record<string, number> = {};

    const executeApplicationFlow = vi.fn(
      (_source: string, input: ExecuteApplicationFlowInput) => {
        const company = input.job.company;
        const attempt = (attemptsByCompany[company] ?? 0) + 1;
        attemptsByCompany[company] = attempt;
        observedInputs.push({
          company,
          representMe: input.representMe,
          declarations: input.preApprovedAttestationKinds,
          salaryDisclosure: input.salaryDisclosure,
        });
        const settledOnAttempt2 =
          attempt >= 2 &&
          ((company === "Northstar" && input.representMe === true) ||
            (company === "Drafting Co" && input.representMe === true) ||
            (company === "Parked Co" && input.representMe === true) ||
            (company === "Consent Co" &&
              input.preApprovedAttestationKinds?.includes(
                "marketing_contact_consent",
              )) ||
            (company === "Pay Co" &&
              input.salaryDisclosure === "answer_from_profile"));
        if (settledOnAttempt2) {
          return Promise.resolve(
            ApplyExecutionResultSchema.parse({
              state: "ready",
              outcome: "ready_for_review",
              submittedAt: null,
              nextActionLabel: "Review and send",
              summary: `Prepared ${company} after permission update`,
              detail: "Settled using updated permission.",
              questions: [],
              blocker: null,
              replay: {
                lastUrl: input.job.applicationUrl ?? input.job.canonicalUrl,
              },
              stepReceipts: [],
            }),
          );
        }
        return Promise.resolve(
          ApplyExecutionResultSchema.parse({
            state: "paused",
            outcome: null,
            submittedAt: null,
            nextActionLabel: "Answer in Needs you",
            summary: `Waiting for ${company}`,
            detail: "Needs input.",
            questions: (questionsByCompany[company] ?? []).map((q) => ({
              id: q.id,
              prompt: q.prompt,
              answerControlType: q.input,
              detectedAt: new Date().toISOString(),
            })),
            blocker: null,
            replay: {
              lastUrl: input.job.applicationUrl ?? input.job.canonicalUrl,
            },
            stepReceipts: [],
          }),
        );
      },
    );

    const reviews: Array<{
      changes: Record<string, Array<Record<string, unknown>> | null>;
      waitingEmployers: string[];
      reopenedEmployers: string[];
    }> = [];

    const browser = {
      executeApplicationFlow,
      releaseApplicationPageBinding: vi.fn(() => Promise.resolve()),
      transferApplicationPageBinding: vi.fn(() => Promise.resolve(true)),
      handApplicationPageToPerson: vi.fn(() => Promise.resolve({ ok: true })),
    } as unknown as BrowserSessionRuntime;

    const documentManager = {
      renderResumeArtifact: vi.fn(() =>
        Promise.resolve({
          fileName: "resume.pdf",
          storagePath: pdfPath,
          format: "pdf",
          sha256: pdfSha,
        }),
      ),
    } as never;

    const onError = vi.fn();
    const service = createApplicationService({
      jobs: store,
      applications,
      browser,
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        chatWithTools: (messages, _tools, options) => {
          if (!options?.conversationKey?.startsWith("facts-recheck:")) {
            return Promise.reject(
              new Error(
                `Unexpected chatWithTools call: ${options?.conversationKey}`,
              ),
            );
          }
          expect(String(messages[0]!.content)).toContain(
            "permissions.representMe",
          );
          expect(String(messages[0]!.content)).toContain(
            "permissions.preApprovedDeclarations",
          );
          expect(String(messages[0]!.content)).toContain(
            "permissions.salaryDisclosure",
          );
          const payload = JSON.parse(String(messages[1]!.content)) as {
            changes: Record<string, Array<Record<string, unknown>> | null>;
            waitingApplications: Array<{
              applicationId: number;
              employer: string;
              changesSince: string;
              openQuestions: Array<{ questionId: number; question: string }>;
            }>;
          };
          const reopened = payload.waitingApplications
            .map((app) => {
              const diffs = payload.changes[app.changesSince] ?? [];
              const repOn = diffs.some(
                (change) =>
                  change.fact === "permissions.representMe" &&
                  change.after === true,
              );
              const marketingAdded = diffs.some(
                (change) =>
                  change.fact === "permissions.preApprovedDeclarations" &&
                  Array.isArray(change.added) &&
                  change.added.includes("marketing_contact_consent"),
              );
              const salaryOn = diffs.some(
                (change) =>
                  change.fact === "permissions.salaryDisclosure" &&
                  change.after === "answer_from_profile",
              );
              const matched = app.openQuestions.filter((q) => {
                if (repOn && q.question.includes("own words")) return true;
                if (
                  marketingAdded &&
                  q.question.includes("future opportunities")
                )
                  return true;
                if (salaryOn && q.question.includes("expected annual salary"))
                  return true;
                return false;
              });
              return matched.length
                ? {
                    applicationId: app.applicationId,
                    employer: app.employer,
                    questionIds: matched.map((q) => q.questionId),
                  }
                : null;
            })
            .filter((entry): entry is NonNullable<typeof entry> =>
              Boolean(entry),
            );
          reviews.push({
            changes: payload.changes,
            waitingEmployers: payload.waitingApplications.map(
              (app) => app.employer,
            ),
            reopenedEmployers: reopened.map((entry) => entry.employer),
          });
          return Promise.resolve({
            content: JSON.stringify({
              reopen: reopened.map((entry) => ({
                applicationId: entry.applicationId,
                questionIds: entry.questionIds,
                why: "The changed applying permission covers this open question.",
              })),
            }),
          });
        },
      },
      documentManager,
      authorityRepository: sendGuards,
      readInputs: () =>
        Promise.resolve({
          profile: profileStore.read(),
          settings: preferences.settings.read(),
          searchPreferences: preferences.goals.read(),
        }),
      isPaused: () => Promise.resolve(false),
      authorizeSending: () => Promise.resolve(null),
      isHoldingCurrent: () => Promise.resolve(false),
      onError,
    });
    cleanups.push(() => service.stop());

    const companies = Object.keys(questionsByCompany);
    const ids = store.saveFoundJobs({
      searchId: null,
      jobs: companies.map((company, index) =>
        makeUkJob(200 + index, {
          title: `Engineer ${index}`,
          company,
          url: `https://replica.test/jobs/perm-${index}`,
          applyUrl: `https://replica.test/apply/perm-${index}`,
        }),
      ),
    }).added;
    store.moveJobs({ selection: { ids }, to: "shortlisted" });
    for (const id of ids) {
      resumes.startWriting(id, "original");
      resumes.finishWriting(id, null);
    }
    applications.applyJobs({ selection: { ids } });

    const baseNow = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(baseNow);
    cleanups.push(() => clock.mockRestore());

    await service.start();
    await vi.waitFor(
      () => {
        for (const company of companies) {
          expect(attemptsByCompany[company], company).toBe(1);
        }
        expect(applications.listWorkInState("needs_you", null)).toHaveLength(
          companies.length,
        );
      },
      { timeout: 15_000 },
    );

    const appOf = (company: string) =>
      applications.forJobs([ids[companies.indexOf(company)]!])[0]!;

    // Protect personal work: active draft on Drafting Co, parked card on Parked Co, open sign_in on Access Co.
    const [draftQ] = applications.needsYou.openFactQuestions(
      appOf("Drafting Co").id,
    );
    applications.needsYou.saveDraft({
      id: draftQ!.task.id,
      answer: "My partial draft...",
      remember: false,
      revision: 0,
    });
    const [parkedQ] = applications.needsYou.openFactQuestions(
      appOf("Parked Co").id,
    );
    applications.needsYou.park({ taskIds: [parkedQ!.task.id], parked: true });
    applications.needsYou.request({
      applicationId: appOf("Access Co").id,
      attempt: appOf("Access Co").attempt,
      fieldKey: "sign-in-handoff",
      kind: "sign_in",
      key: "sign_in",
      scope: { siteOrigin: "https://replica.test" },
      prompt: "Sign in to Access Co",
      input: "text",
      options: [],
    });

    // Add UK Confirm parked ONLY on eligibility_conflict_confirm.
    const [ukJobId] = store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeUkJob(299, {
          title: "UK Role",
          company: "UK Confirm",
          url: "https://replica.test/jobs/uk-confirm-perm",
          applyUrl: "https://replica.test/apply/uk-confirm-perm",
        }),
      ],
    }).added as [number];
    store.moveJobs({ selection: { ids: [ukJobId] }, to: "shortlisted" });
    resumes.startWriting(ukJobId, "original");
    resumes.finishWriting(ukJobId, null);
    applications.applyJobs({ selection: { ids: [ukJobId] } });
    const ukApp = applications.forJobs([ukJobId])[0]!;
    store
      .sql("UPDATE applications SET state = 'running', attempt = 1 WHERE id = ?")
      .run(ukApp.id);
    const confirmKey = eligibilityConflictConfirmKey(ukApp.id);
    applications.needsYou.request(
      {
        applicationId: ukApp.id,
        attempt: 1,
        fieldKey: confirmKey,
        kind: "question",
        key: confirmKey,
        scope: { siteOrigin: "https://replica.test" },
        prompt: "Confirm applying despite UK right-to-work conflict?",
        input: "choice",
        options: [...ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS],
        reusePrompt: false,
        answerScope: "employer",
      },
      { reuseAnswers: false, degradeOnConflict: true },
    );

    // 1) Enable representMe: ONE review, wakes ONLY Northstar.
    clock.mockReturnValue(baseNow + 1_000);
    preferences.settings.patch({
      fields: { "aiBehavior.applying.representMe": true },
    });
    clock.mockReturnValue(baseNow + 12_000);
    service.wake();
    await vi.waitFor(() => {
      expect(reviews).toHaveLength(1);
      expect(appOf("Northstar").state).toBe("ready");
    });
    expect(reviews[0]!.waitingEmployers).toEqual([
      "Northstar",
      "Consent Co",
      "Pay Co",
      "River B",
      "Spruce C",
    ]);
    expect(reviews[0]!.reopenedEmployers).toEqual(["Northstar"]);
    expect(Object.values(reviews[0]!.changes)[0]).toEqual([
      { fact: "permissions.representMe", before: false, after: true },
    ]);
    for (const untouched of [
      "Consent Co",
      "Pay Co",
      "River B",
      "Spruce C",
      "Drafting Co",
      "Parked Co",
      "Access Co",
      "File Co",
    ]) {
      expect(attemptsByCompany[untouched], untouched).toBe(1);
    }
    expect(applications.getApplication(ukApp.id)).toMatchObject({
      state: "needs_you",
      attempt: 1,
    });

    // No repeat recheck after settling.
    clock.mockReturnValue(baseNow + 25_000);
    service.wake();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(reviews).toHaveLength(1);

    // 2) Add marketing_contact_consent: ONE review, wakes ONLY Consent Co.
    clock.mockReturnValue(baseNow + 26_000);
    const currentDecls =
      preferences.settings.read().aiBehavior!.applying.preApprovedDeclarations;
    preferences.settings.patch({
      lists: {
        "aiBehavior.applying.preApprovedDeclarations": [
          ...currentDecls,
          "marketing_contact_consent",
        ],
      },
    });
    clock.mockReturnValue(baseNow + 37_000);
    service.wake();
    await vi.waitFor(() => {
      expect(reviews).toHaveLength(2);
      expect(appOf("Consent Co").state).toBe("ready");
    });
    expect(reviews[1]!.waitingEmployers).toEqual([
      "Consent Co",
      "Pay Co",
      "River B",
      "Spruce C",
    ]);
    expect(reviews[1]!.reopenedEmployers).toEqual(["Consent Co"]);
    expect(Object.values(reviews[1]!.changes)[0]).toEqual(
      expect.arrayContaining([
        {
          fact: "permissions.preApprovedDeclarations",
          added: ["marketing_contact_consent"],
        },
      ]),
    );
    expect(attemptsByCompany["Pay Co"]).toBe(1);
    expect(attemptsByCompany["River B"]).toBe(1);
    expect(attemptsByCompany["Spruce C"]).toBe(1);

    // 3) Enable salaryDisclosure: ONE review, wakes ONLY Pay Co.
    clock.mockReturnValue(baseNow + 38_000);
    preferences.settings.patch({
      fields: { salaryDisclosure: "answer_from_profile" },
    });
    clock.mockReturnValue(baseNow + 49_000);
    service.wake();
    await vi.waitFor(() => {
      expect(reviews).toHaveLength(3);
      expect(appOf("Pay Co").state).toBe("ready");
    });
    expect(reviews[2]!.waitingEmployers).toEqual(["Pay Co", "River B", "Spruce C"]);
    expect(reviews[2]!.reopenedEmployers).toEqual(["Pay Co"]);
    expect(Object.values(reviews[2]!.changes)[0]).toEqual(
      expect.arrayContaining([
        {
          fact: "permissions.salaryDisclosure",
          before: "pause_for_user",
          after: "answer_from_profile",
        },
      ]),
    );
    expect(attemptsByCompany["River B"]).toBe(1);
    expect(attemptsByCompany["Spruce C"]).toBe(1);

    // 4) Releasing personal draft and unparking allows Drafting Co & Parked Co to be reviewed once and settled.
    applications.needsYou.saveDraft({
      id: draftQ!.task.id,
      answer: "",
      remember: false,
      revision: 1,
    });
    applications.needsYou.park({ taskIds: [parkedQ!.task.id], parked: false });
    clock.mockReturnValue(baseNow + 60_000);
    service.wake();
    await vi.waitFor(() => {
      expect(appOf("Drafting Co").state).toBe("ready");
      expect(appOf("Parked Co").state).toBe("ready");
    });

    // Unrelated & protected forms stayed untouched throughout.
    for (const untouched of ["River B", "Spruce C", "Access Co", "File Co"]) {
      expect(attemptsByCompany[untouched], untouched).toBe(1);
      expect(appOf(untouched).state, untouched).toBe("needs_you");
    }
    expect(applications.getApplication(ukApp.id)).toMatchObject({
      state: "needs_you",
      attempt: 1,
    });
    expect(
      reviews.some(
        (review) =>
          review.waitingEmployers.includes("UK Confirm") ||
          review.waitingEmployers.includes("Access Co") ||
          review.waitingEmployers.includes("File Co"),
      ),
    ).toBe(false);
    expect(
      observedInputs.find(
        (entry) => entry.company === "Pay Co" && entry.salaryDisclosure === "answer_from_profile",
      ),
    ).toBeDefined();
    expect(onError).not.toHaveBeenCalled();
  });

  it("persists changed permission facts through restart before and after review, migrates legacy snapshots without permissions_json, and protects Undo across permission reviews", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "nestor-perm-durable-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const { pdfPath, pdfSha } = await seedResumePdf(dir);
    const dbPath = path.join(dir, "workspace.sqlite");

    const baseNow = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(baseNow);
    cleanups.push(() => clock.mockRestore());

    const questionsByCompany: Record<
      string,
      Array<{ id: string; prompt: string; input: "text" | "boolean" }>
    > = {
      Northstar: [
        {
          id: "own-words",
          prompt:
            "In your own words (no generic AI), why do you want to work at Northstar?",
          input: "text",
        },
      ],
      "River B": [
        {
          id: "prior-emp",
          prompt: "Have you previously worked at River B?",
          input: "text",
        },
      ],
      "Multi Co": [
        { id: "start-soon", prompt: "Can you start in 2 weeks?", input: "text" },
        { id: "notice", prompt: "What is your notice period?", input: "text" },
      ],
      "Consent Co": [
        {
          id: "mkt-consent",
          prompt: "May we contact you about future opportunities?",
          input: "boolean",
        },
      ],
    };

    const openInstance = () => {
      const store = openJobStore(dbPath);
      const profileStore = createProfileStore(store);
      const preferences = createPreferencesStore(store);
      const applications = createApplicationStore(store);
      const resumes = createResumeStore(store);
      const sendGuards = createSendGuards(store);
      const attemptsByCompany: Record<string, number> = {};
      const reviews: Array<{
        changes: Record<string, Array<Record<string, unknown>> | null>;
        waitingEmployers: string[];
        reopenedEmployers: string[];
      }> = [];

      const executeApplicationFlow = vi.fn(
        (_source: string, input: ExecuteApplicationFlowInput) => {
          const company = input.job.company;
          attemptsByCompany[company] = (attemptsByCompany[company] ?? 0) + 1;
          if (
            (company === "Northstar" && input.representMe === true) ||
            (company === "Consent Co" &&
              input.preApprovedAttestationKinds?.includes(
                "marketing_contact_consent",
              ))
          ) {
            return Promise.resolve(
              ApplyExecutionResultSchema.parse({
                state: "ready",
                outcome: "ready_for_review",
                submittedAt: null,
                nextActionLabel: "Review and send",
                summary: `Prepared ${company}`,
                detail: "Settled after restart.",
                questions: [],
                blocker: null,
                replay: {
                  lastUrl: input.job.applicationUrl ?? input.job.canonicalUrl,
                },
                stepReceipts: [],
              }),
            );
          }
          return Promise.resolve(
            ApplyExecutionResultSchema.parse({
              state: "paused",
              outcome: null,
              submittedAt: null,
              nextActionLabel: "Answer in Needs you",
              summary: `Waiting for ${company}`,
              detail: "Needs input.",
              questions: (questionsByCompany[company] ?? []).map((q) => ({
                id: q.id,
                prompt: q.prompt,
                answerControlType: q.input,
                detectedAt: new Date().toISOString(),
              })),
              blocker: null,
              replay: {
                lastUrl: input.job.applicationUrl ?? input.job.canonicalUrl,
              },
              stepReceipts: [],
            }),
          );
        },
      );

      const browser = {
        executeApplicationFlow,
        releaseApplicationPageBinding: vi.fn(() => Promise.resolve()),
        transferApplicationPageBinding: vi.fn(() => Promise.resolve(true)),
        handApplicationPageToPerson: vi.fn(() => Promise.resolve({ ok: true })),
      } as unknown as BrowserSessionRuntime;

      const documentManager = {
        renderResumeArtifact: vi.fn(() =>
          Promise.resolve({
            fileName: "resume.pdf",
            storagePath: pdfPath,
            format: "pdf",
            sha256: pdfSha,
          }),
        ),
      } as never;

      const onError = vi.fn();
      const service = createApplicationService({
        jobs: store,
        applications,
        browser,
        aiClient: {
          ...createDeterministicJobFinderAiClient(),
          chatWithTools: (messages, _tools, options) => {
            if (!options?.conversationKey?.startsWith("facts-recheck:")) {
              return Promise.reject(
                new Error(
                  `Unexpected chatWithTools call: ${options?.conversationKey}`,
                ),
              );
            }
            const payload = JSON.parse(String(messages[1]!.content)) as {
              changes: Record<string, Array<Record<string, unknown>> | null>;
              waitingApplications: Array<{
                applicationId: number;
                employer: string;
                changesSince: string;
                openQuestions: Array<{ questionId: number; question: string }>;
              }>;
            };
            const reopened = payload.waitingApplications.filter((app) => {
              const diffs = payload.changes[app.changesSince] ?? [];
              const repOn = diffs.some(
                (change) =>
                  change.fact === "permissions.representMe" &&
                  change.after === true,
              );
              const marketingAdded = diffs.some(
                (change) =>
                  change.fact === "permissions.preApprovedDeclarations" &&
                  Array.isArray(change.added) &&
                  change.added.includes("marketing_contact_consent"),
              );
              return (
                (repOn &&
                  app.openQuestions.some((q) =>
                    q.question.includes("own words"),
                  )) ||
                (marketingAdded &&
                  app.openQuestions.some((q) =>
                    q.question.includes("future opportunities"),
                  ))
              );
            });
            reviews.push({
              changes: payload.changes,
              waitingEmployers: payload.waitingApplications.map(
                (app) => app.employer,
              ),
              reopenedEmployers: reopened.map((app) => app.employer),
            });
            return Promise.resolve({
              content: JSON.stringify({
                reopen: reopened.map((app) => ({
                  applicationId: app.applicationId,
                  questionIds: app.openQuestions.map((q) => q.questionId),
                  why: "Changed permission answers this open question.",
                })),
              }),
            });
          },
        },
        documentManager,
        authorityRepository: sendGuards,
        readInputs: () =>
          Promise.resolve({
            profile: profileStore.read(),
            settings: preferences.settings.read(),
            searchPreferences: preferences.goals.read(),
          }),
        isPaused: () => Promise.resolve(false),
        authorizeSending: () => Promise.resolve(null),
        isHoldingCurrent: () => Promise.resolve(false),
        onError,
      });

      return {
        store,
        profileStore,
        preferences,
        applications,
        resumes,
        attemptsByCompany,
        reviews,
        service,
        onError,
      };
    };

    // Phase 1: Seed 4 waiting employers on disk.
    const inst1 = openInstance();
    const seed = createSeed();
    seed.profile.baseResume.storagePath = pdfPath;
    seed.profile.baseResume.sha256 = pdfSha;
    seed.settings.resumeApplicationMode = "original_resume";
    seed.settings.writeResumesOnShortlist = false;
    seed.settings.aiBehavior = AiBehaviorPreferenceSchema.parse({
      applying: {
        representMe: false,
        eligibilityConflictBehavior: "ask_once",
      },
    });
    inst1.profileStore.replace(seed.profile);
    inst1.preferences.settings.replace(seed.settings);
    inst1.preferences.goals.replace(seed.searchPreferences);

    const companies = ["Northstar", "River B", "Multi Co", "Consent Co"];
    const ids = inst1.store.saveFoundJobs({
      searchId: null,
      jobs: companies.map((company, index) =>
        makeUkJob(300 + index, {
          title: `Engineer ${index}`,
          company,
          url: `https://replica.test/jobs/dur-${index}`,
          applyUrl: `https://replica.test/apply/dur-${index}`,
        }),
      ),
    }).added;
    inst1.store.moveJobs({ selection: { ids }, to: "shortlisted" });
    for (const id of ids) {
      inst1.resumes.startWriting(id, "original");
      inst1.resumes.finishWriting(id, null);
    }
    inst1.applications.applyJobs({ selection: { ids } });
    await inst1.service.start();
    await vi.waitFor(() => {
      for (const company of companies) {
        expect(inst1.attemptsByCompany[company], company).toBe(1);
      }
      expect(inst1.applications.listWorkInState("needs_you", null)).toHaveLength(
        4,
      );
    });

    // Answer q1 on Multi Co (employer-scoped); Multi Co stays needs_you with undoId.
    const multiApp = inst1.applications.forJobs([ids[2]!])[0]!;
    const [q1] = inst1.applications.needsYou.openFactQuestions(multiApp.id);
    const answered = inst1.applications.needsYou.answerGroup({
      taskIds: [q1!.task.id],
      answer: "Yes",
      answerScope: "employer",
      applicationIds: [multiApp.id],
    });
    expect(answered.undoId).not.toBeNull();

    // Enable representMe and IMMEDIATELY stop + close DB during quiet period!
    clock.mockReturnValue(baseNow + 2_000);
    inst1.preferences.settings.patch({
      fields: { "aiBehavior.applying.representMe": true },
    });
    inst1.service.stop();
    inst1.store.close();

    // Phase 2: Reopen DB from disk -> quiet period settles -> ONE review wakes ONLY Northstar.
    const inst2 = openInstance();
    await inst2.service.start();
    clock.mockReturnValue(baseNow + 13_000);
    inst2.service.wake();
    await vi.waitFor(() => {
      expect(inst2.reviews).toHaveLength(1);
      expect(inst2.applications.forJobs([ids[0]!])[0]?.state).toBe("ready");
    });
    expect(inst2.reviews[0]!.reopenedEmployers).toEqual(["Northstar"]);
    expect(inst2.attemptsByCompany).toEqual({ Northstar: 1 });
    expect(inst2.applications.forJobs([ids[1]!])[0]).toMatchObject({
      state: "needs_you",
      attempt: 1,
    });
    expect(inst2.applications.forJobs([ids[2]!])[0]).toMatchObject({
      state: "needs_you",
      attempt: 1,
    });

    // Undo Multi Co's scoped answer AFTER the permission review settled: MUST succeed cleanly!
    const undo = inst2.applications.needsYou.undoBulk({
      undoId: answered.undoId!,
    });
    expect(undo.skipped).toBe(0);
    expect(undo.changed).toBeGreaterThan(0);
    expect(
      inst2.applications.needsYou.openFactQuestions(multiApp.id),
    ).toHaveLength(2);
    expect(inst2.onError).not.toHaveBeenCalled();

    // Phase 3: Durable continuation AFTER review records reopen, BEFORE claimNext runs!
    inst2.service.stop();
    clock.mockReturnValue(baseNow + 20_000);
    const currentDecls =
      inst2.preferences.settings.read().aiBehavior!.applying
        .preApprovedDeclarations;
    inst2.preferences.settings.patch({
      lists: {
        "aiBehavior.applying.preApprovedDeclarations": [
          ...currentDecls,
          "marketing_contact_consent",
        ],
      },
    });
    const pendingReview = inst2.applications.factsRecheck.review(
      baseNow + 31_000,
    )!;
    expect(pendingReview).not.toBeNull();
    const consentApp = inst2.applications.forJobs([ids[3]!])[0]!;
    expect(
      inst2.applications.factsRecheck.record(
        pendingReview.revision,
        pendingReview.considered,
        [consentApp.id],
      ),
    ).toEqual([consentApp.id]);
    // Close DB BEFORE Consent Co is claimed.
    inst2.store.close();

    // Phase 4: Reopen DB -> ZERO repeat review runs, ONLY Consent Co claims and finishes!
    const inst3 = openInstance();
    clock.mockReturnValue(baseNow + 32_000);
    await inst3.service.start();
    await vi.waitFor(() => {
      expect(inst3.applications.forJobs([ids[3]!])[0]?.state).toBe("ready");
    });
    expect(inst3.reviews).toHaveLength(0);
    expect(inst3.attemptsByCompany).toEqual({ "Consent Co": 1 });
    expect(inst3.applications.forJobs([ids[1]!])[0]).toMatchObject({
      state: "needs_you",
      attempt: 1,
    });
    expect(inst3.applications.forJobs([ids[2]!])[0]).toMatchObject({
      state: "needs_you",
      attempt: 1,
    });
    expect(inst3.onError).not.toHaveBeenCalled();
    inst3.service.stop();
    inst3.store.close();

    // Phase 5: Restart again after everything settled -> ZERO reviews, ZERO attempts.
    const inst4 = openInstance();
    clock.mockReturnValue(baseNow + 60_000);
    await inst4.service.start();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(inst4.reviews).toHaveLength(0);
    expect(inst4.attemptsByCompany).toEqual({});

    // Phase 6: Legacy snapshot with permissions_json = NULL migrates cleanly and reports current permissions.
    inst4.store
      .sql("UPDATE application_facts_snapshot SET permissions_json = NULL")
      .run();
    const riverApp = inst4.applications.forJobs([ids[1]!])[0]!;
    inst4.store
      .sql("UPDATE applications SET facts_triaged = 0 WHERE id = ?")
      .run(riverApp.id);
    // Advance revision with a profile change while River B's snapshot still has NULL permissions_json.
    clock.mockReturnValue(baseNow + 65_000);
    inst4.profileStore.patch({ fields: { postalCode: "94107" } });
    const legacyReview = inst4.applications.factsRecheck.review(
      baseNow + 80_000,
    );
    expect(legacyReview).not.toBeNull();
    const riverEntry = legacyReview!.applications.find(
      (app) => app.applicationId === riverApp.id,
    )!;
    const riverChanges = legacyReview!.changes[riverEntry.changesSince];
    const permissionChange = riverChanges?.find(
      (change) => change.fact === "permissions",
    );
    expect(permissionChange).toBeDefined();
    expect(permissionChange?.after).toMatchObject({ representMe: true });
    inst4.service.stop();
    inst4.store.close();
  });

  it("propagates eligibilityConflictPolicy into structured pre-Apply verification prompts without rejecting low fit scores or always_apply selections", async () => {
    const capturedMessages: Array<{ system: string; user: string }> = [];
    const client: LLMClient = {
      chatWithTools: vi.fn<LLMClient["chatWithTools"]>((messages) => {
        capturedMessages.push({
          system: String(messages[0]?.content ?? ""),
          user: String(messages[1]?.content ?? ""),
        });
        return Promise.resolve({
          content: JSON.stringify({
            same: true,
            sameReason: "Same UK Backend Engineer role.",
            needsBrowserVerification: false,
            rejection: null,
            location: "London, United Kingdom",
            keySkills: ["TypeScript"],
            responsibilities: ["Build APIs"],
            minimumQualifications: ["UK work authorization"],
            preferredQualifications: [],
          }),
          toolCalls: [],
        });
      }),
    };

    const seed = createSeed();
    const result = await verifyStructuredAtsPosting({
      client,
      profile: seed.profile,
      eligibilityConflictPolicy: "always_apply",
      requestedListing: {
        url: "https://boards.greenhouse.io/acme/jobs/123",
        applyUrl: "https://boards.greenhouse.io/acme/jobs/123",
        title: "Backend Engineer",
        company: "Acme UK",
        location: "London, United Kingdom",
        storedLocationFacts: { location: "London, United Kingdom" },
        storedFit: { fitScore: 22, fitSummary: "Low fit score." },
      },
      livePosting: {
        provider: "greenhouse",
        requestedUrl: "https://boards.greenhouse.io/acme/jobs/123",
        observedUrl: "https://boards.greenhouse.io/acme/jobs/123",
        canonicalUrl: "https://boards.greenhouse.io/acme/jobs/123",
        applicationUrl: "https://boards.greenhouse.io/acme/jobs/123",
        sourceJobId: "123",
        title: "Backend Engineer",
        company: "Acme UK",
        location: "London, United Kingdom",
        locationDetails: ["London, United Kingdom"],
        jobLocations: [],
        workModes: ["hybrid"],
        employmentType: "Full-time",
        department: "Engineering",
        team: null,
        salaryText: null,
        postedAt: null,
        metadata: {},
        providerClosed: false,
        description: "Must have UK right to work. Form allows honest Yes/No.",
      },
    });

    expect(result).not.toBeNull();
    expect(result?.searchRejection ?? null).toBeNull();
    expect(capturedMessages).toHaveLength(1);
    expect(capturedMessages[0]!.system).toContain(
      "NEVER reject for a low fit score",
    );
    expect(capturedMessages[0]!.system).toContain(
      "eligibilityConflictPolicy is 'always_apply'",
    );
    expect(capturedMessages[0]!.user).toContain(
      '"eligibilityConflictPolicy":"always_apply"',
    );
  });

  it("defaults representMe to OFF while preserving enabled declarations, supports affirmative opt-in, and honors explicit OFF in Apply system prompts", () => {
    const baseConfig = {
      hands: {} as never,
      siteLabel: "Acme",
      application: {
        jobId: "1",
        applicationId: "1",
        startingUrl: "https://acme.test/apply",
      },
      sources: {} as never,
      authority: {
        mode: "autonomous_submit" as const,
        submitAuthorized: true,
        eligibilityConflictPolicy: "always_apply" as const,
        eligibilityConflictConfirmed: false,
        preApprovedAttestationKinds: [
          "truthfulness_certification" as const,
          "terms_acceptance" as const,
        ],
        salaryDisclosure: "answer_from_profile" as const,
        allowedOrigins: ["https://acme.test"],
      },
    };

    // Default (omitted representMe): OFF, while preserving enabled declarations!
    const defaultPrompt = createApplySystemPrompt(baseConfig);
    expect(defaultPrompt).toContain("Represent me: OFF");
    expect(defaultPrompt).toContain(
      "Enabled declarations: truthfulness certification, required terms (including arbitration).",
    );
    expect(defaultPrompt).not.toContain(
      "marketing or future-role contact consent",
    );

    // Affirmative opt-in (representMe: true): ON, still answers AI-use questions accurately & preserves false no-AI certs.
    const onPrompt = createApplySystemPrompt({
      ...baseConfig,
      authority: { ...baseConfig.authority, representMe: true },
    });
    expect(onPrompt).toContain("Represent me: ON");
    expect(onPrompt).toContain(
      "Enabled declarations: truthfulness certification, required terms (including arbitration).",
    );
    expect(onPrompt).toContain("answer AI-use questions accurately");
    expect(onPrompt).toContain('mandatory false "I did not use AI" cert');
    expect(onPrompt).toContain("Hard conflicts (always apply)");

    // Explicit OFF: honored while preserving enabled declarations.
    const offPrompt = createApplySystemPrompt({
      ...baseConfig,
      authority: { ...baseConfig.authority, representMe: false },
    });
    expect(offPrompt).toContain("Represent me: OFF");
    expect(offPrompt).toContain(
      "Enabled declarations: truthfulness certification, required terms (including arbitration).",
    );
  });

  it("reads and updates representMe and eligibilityConflictBehavior through assistant settings tools without dropping declarations", async () => {
    const store: JobStore = openJobStore(":memory:");
    cleanups.push(() => store.close());
    const preferences = createPreferencesStore(store);
    const seed = createSeed();
    preferences.settings.replace(seed.settings);
    preferences.goals.replace(seed.searchPreferences);

    const recordChange = vi.fn(() =>
      Promise.resolve({
        receipt: { id: "rcpt-1" },
        part: { type: "text" as const, text: "Saved" },
      }),
    );
    const publishWorkspaceUpdate = vi.fn();

    const makeContext = () =>
      ({
        session: {
          assertCurrent: () => undefined,
          recordChange,
        },
        ports: {
          readPersonalState: () =>
            Promise.resolve({
              profile: seed.profile,
              settings: preferences.settings.read(),
              searchPreferences: preferences.goals.read(),
              activityControl: { paused: false },
              availableResumeTemplates: [],
            }),
          publishWorkspaceUpdate,
        },
        service: {
          updateAiBehavior: (input: {
            aiBehavior?: {
              applying?: {
                representMe?: boolean;
                eligibilityConflictBehavior?: "ask_once" | "always_apply" | "skip";
              };
            };
          }) => {
            const applying = input.aiBehavior?.applying;
            preferences.settings.patch({
              fields: {
                ...(applying?.representMe !== undefined
                  ? { "aiBehavior.applying.representMe": applying.representMe }
                  : {}),
                ...(applying?.eligibilityConflictBehavior !== undefined
                  ? {
                      "aiBehavior.applying.eligibilityConflictBehavior":
                        applying.eligibilityConflictBehavior,
                    }
                  : {}),
              },
            });
            return Promise.resolve();
          },
        },
      }) as never;

    const readAiBehavior = (result: { data?: unknown }) =>
      AiBehaviorPreferenceSchema.parse(
        (result.data as { aiBehavior?: unknown } | undefined)?.aiBehavior ?? {},
      );

    const initialRead = await readSettingsTool.execute({}, makeContext());
    // The fixture explicitly asks before pay disclosure. Check both saved
    // choices through the tool, independent of fresh-profile defaults.
    expect(initialRead.data).toMatchObject({
      salaryDisclosure: "pause_for_user",
    });
    preferences.settings.patch({
      fields: { salaryDisclosure: "answer_from_profile" },
    });
    const payAllowed = await readSettingsTool.execute({}, makeContext());
    expect(payAllowed.data).toMatchObject({
      salaryDisclosure: "answer_from_profile",
    });
    expect(readAiBehavior(initialRead).applying).toMatchObject({
      representMe: false,
      eligibilityConflictBehavior: "ask_once",
    });
    const originalDeclarations =
      readAiBehavior(initialRead).applying.preApprovedDeclarations;

    const updated = await updateAiBehaviorTool.execute(
      {
        aiBehavior: {
          applying: {
            representMe: true,
            eligibilityConflictBehavior: "always_apply",
          },
        },
      },
      makeContext(),
    );
    expect(readAiBehavior(updated).applying).toMatchObject({
      representMe: true,
      eligibilityConflictBehavior: "always_apply",
      preApprovedDeclarations: originalDeclarations,
    });

    const reread = await readSettingsTool.execute({}, makeContext());
    expect(readAiBehavior(reread).applying).toMatchObject({
      representMe: true,
      eligibilityConflictBehavior: "always_apply",
      preApprovedDeclarations: originalDeclarations,
    });
  });

  it("defers facts-recheck while paused on startup and after pause, then reviews once immediately upon resume", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "nestor-recheck-pause-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const { pdfPath, pdfSha } = await seedResumePdf(dir);

    const store: JobStore = openJobStore(":memory:");
    cleanups.push(() => store.close());
    const seed = createSeed();
    seed.profile.baseResume.storagePath = pdfPath;
    seed.profile.baseResume.sha256 = pdfSha;
    seed.settings.resumeApplicationMode = "original_resume";
    seed.settings.writeResumesOnShortlist = false;
    seed.settings.aiBehavior = AiBehaviorPreferenceSchema.parse({
      applying: { representMe: false, eligibilityConflictBehavior: "ask_once" },
    });

    const profileStore = createProfileStore(store);
    profileStore.replace(seed.profile);
    const preferences = createPreferencesStore(store);
    preferences.settings.replace(seed.settings);
    preferences.goals.replace(seed.searchPreferences);
    const applications = createApplicationStore(store);
    const resumes = createResumeStore(store);
    const sendGuards = createSendGuards(store);

    const [jobId] = store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeUkJob(401, {
          title: "Backend Engineer",
          company: "Pause Co",
          url: "https://pause.replica.test/jobs/401",
          applyUrl: "https://pause.replica.test/apply/401",
        }),
      ],
    }).added as [number];
    store.moveJobs({ selection: { ids: [jobId] }, to: "shortlisted" });
    resumes.startWriting(jobId, "original");
    resumes.finishWriting(jobId, null);
    applications.applyJobs({ selection: { ids: [jobId] } });

    const claimed = applications.claimNext()!;
    applications.needsYou.request({
      applicationId: claimed.id,
      attempt: claimed.attempt,
      fieldKey: "own-words",
      kind: "question",
      key: "own-words",
      scope: { siteOrigin: "https://pause.replica.test" },
      prompt: "In your own words (no generic AI), why Pause Co?",
      input: "text",
      options: [],
    });

    const baseNow = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(baseNow);
    cleanups.push(() => clock.mockRestore());

    // Change representMe while paused BEFORE service starts.
    preferences.settings.patch({
      fields: { "aiBehavior.applying.representMe": true },
    });
    clock.mockReturnValue(baseNow + 20_000);

    let paused = true;
    const reviewCalls: number[] = [];
    const executeApplicationFlow = vi.fn(
      (_source: string, input: ExecuteApplicationFlowInput) =>
        Promise.resolve(
          ApplyExecutionResultSchema.parse({
            state: "ready",
            outcome: "ready_for_review",
            submittedAt: null,
            nextActionLabel: "Review and send",
            summary: `Prepared ${input.job.company}`,
            detail: "Prepared after resume.",
            questions: [],
            blocker: null,
            replay: {
              lastUrl: input.job.applicationUrl ?? input.job.canonicalUrl,
            },
            stepReceipts: [],
          }),
        ),
    );

    const service = createApplicationService({
      jobs: store,
      applications,
      browser: {
        executeApplicationFlow,
        releaseApplicationPageBinding: vi.fn(() => Promise.resolve()),
        transferApplicationPageBinding: vi.fn(() => Promise.resolve(true)),
        handApplicationPageToPerson: vi.fn(() => Promise.resolve({ ok: true })),
      } as unknown as BrowserSessionRuntime,
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        chatWithTools: (messages) => {
          const payload = JSON.parse(String(messages[1]!.content)) as {
            waitingApplications: Array<{
              applicationId: number;
              openQuestions: Array<{ questionId: number }>;
            }>;
          };
          reviewCalls.push(payload.waitingApplications.length);
          return Promise.resolve({
            content: JSON.stringify({
              reopen: payload.waitingApplications.map((app) => ({
                applicationId: app.applicationId,
                questionIds: app.openQuestions.map((q) => q.questionId),
                why: "representMe is now ON.",
              })),
            }),
          });
        },
      },
      documentManager: {
        renderResumeArtifact: vi.fn(() =>
          Promise.resolve({
            fileName: "resume.pdf",
            storagePath: pdfPath,
            format: "pdf",
            sha256: pdfSha,
          }),
        ),
      } as never,
      authorityRepository: sendGuards,
      readInputs: () =>
        Promise.resolve({
          profile: profileStore.read(),
          settings: preferences.settings.read(),
          searchPreferences: preferences.goals.read(),
        }),
      isPaused: () => Promise.resolve(paused),
      authorizeSending: () => Promise.resolve(null),
      isHoldingCurrent: () => Promise.resolve(false),
    });
    cleanups.push(() => service.stop());

    // Starting while paused must NOT call factsRecheck or claim.
    await service.start();
    service.wake();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reviewCalls).toEqual([]);
    expect(executeApplicationFlow).not.toHaveBeenCalled();

    // Resuming + waking immediately triggers one review and prepares the form.
    paused = false;
    service.wake();
    await vi.waitFor(() => {
      expect(reviewCalls).toEqual([1]);
      expect(applications.forJobs([jobId])[0]?.state).toBe("ready");
    });
    expect(executeApplicationFlow).toHaveBeenCalledOnce();
  });

  it("honors explicit Always apply when switched mid-run and clears stale eligibility confirmations on retry without resurrecting them", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "nestor-always-midrun-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const { pdfPath, pdfSha } = await seedResumePdf(dir);

    const store: JobStore = openJobStore(":memory:");
    cleanups.push(() => store.close());
    const seed = createSeed();
    seed.profile.baseResume.storagePath = pdfPath;
    seed.profile.baseResume.sha256 = pdfSha;
    seed.settings.resumeApplicationMode = "original_resume";
    seed.settings.writeResumesOnShortlist = false;
    seed.settings.aiBehavior = AiBehaviorPreferenceSchema.parse({
      applying: { representMe: false, eligibilityConflictBehavior: "ask_once" },
    });

    const profileStore = createProfileStore(store);
    profileStore.replace(seed.profile);
    const preferences = createPreferencesStore(store);
    preferences.settings.replace(seed.settings);
    preferences.goals.replace(seed.searchPreferences);
    const applications = createApplicationStore(store);
    const resumes = createResumeStore(store);
    const sendGuards = createSendGuards(store);

    const [midRunJobId, retryJobId] = store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeUkJob(501, {
          title: "Platform Engineer",
          company: "Midrun UK",
          url: "https://midrun.replica.test/jobs/501",
          applyUrl: "https://midrun.replica.test/apply/501",
        }),
        makeUkJob(502, {
          title: "Systems Engineer",
          company: "Retry UK",
          url: "https://retry.replica.test/jobs/502",
          applyUrl: "https://retry.replica.test/apply/502",
        }),
      ],
    }).added as [number, number];
    store.moveJobs({
      selection: { ids: [midRunJobId, retryJobId] },
      to: "shortlisted",
    });
    for (const id of [midRunJobId, retryJobId]) {
      resumes.startWriting(id, "original");
      resumes.finishWriting(id, null);
    }

    // Seed Retry UK as previously paused on an eligibility_conflict_confirm card under ask_once.
    applications.applyJobs({ selection: { ids: [retryJobId] } });
    const retryClaimed = applications.claimNext()!;
    const staleConfirmKey = eligibilityConflictConfirmKey(retryClaimed.id);
    applications.needsYou.request(
      {
        applicationId: retryClaimed.id,
        attempt: retryClaimed.attempt,
        fieldKey: staleConfirmKey,
        kind: "question",
        key: staleConfirmKey,
        scope: { siteOrigin: "https://retry.replica.test" },
        prompt: "Confirm applying despite UK right-to-work conflict?",
        input: "choice",
        options: [...ELIGIBILITY_CONFLICT_CONFIRM_OPTIONS],
        reusePrompt: false,
        answerScope: "employer",
      },
      { reuseAnswers: false, degradeOnConflict: true },
    );

    const observedPolicies: Array<{
      company: string;
      policy: string | undefined;
      confirmed: boolean | undefined;
    }> = [];
    let midRunAttempt = 0;

    const makeMinimalSession = (url: string): ApplyPageSession => ({
      readPage: () =>
        Promise.resolve({
          url,
          title: "Apply",
          bodyText: "Apply for Platform Engineer in London, UK.",
          controls: [
            {
              index: 0,
              tagName: "input",
              inputType: "text",
              role: "",
              id: "f0",
              name: "f0",
              label: "Full name",
              groupLabel: "",
              placeholder: "",
              autocomplete: "",
              required: false,
              invalid: false,
              validationMessage: "",
              disabled: false,
              readOnly: false,
              visible: true,
              value: seed.profile.fullName ?? "",
              checked: false,
              multiple: false,
              options: [],
              selectedOptionLabel: "",
            },
          ],
          actions: [
            {
              index: 0,
              label: "Submit application",
              visible: true,
              disabled: false,
            },
          ],
          links: [],
          headings: [],
          clickables: [],
          openedTabs: [],
          loading: false,
          validationErrors: [],
          stepLabel: null,
        }),
      navigate: () => Promise.resolve({ ok: true, url }),
      clickElement: () => Promise.resolve({ ok: true, observedValue: "clicked" }),
      pressKey: (_ref, key) => Promise.resolve({ ok: true, observedValue: key }),
      scroll: () => Promise.resolve({ ok: true, observedValue: "down" }),
      wait: () => Promise.resolve(),
      goBack: () => Promise.resolve({ ok: true, url }),
      readText: () => Promise.resolve("Apply for Platform Engineer in London, UK."),
      fillText: (_ref, value) => Promise.resolve({ ok: true, observedValue: value }),
      chooseOption: (_ref, option) =>
        Promise.resolve({ ok: true, observedValue: option }),
      setToggle: () => Promise.resolve({ ok: true, observedValue: "checked" }),
      uploadFile: (_ref, file) =>
        Promise.resolve({ ok: true, observedValue: file.name }),
      clickAction: () => Promise.resolve({ ok: true, observedValue: "clicked" }),
      followLink: () => Promise.resolve({ ok: true, url }),
      installPrepareOnlyGuard: () => Promise.resolve(),
      readBlockedAttempt: () => Promise.resolve(null),
      registerPreparedValue: () => Promise.resolve(),
      openIntermediateWriteWindow: () => Promise.resolve(),
      closeIntermediateWriteWindow: () => Promise.resolve(),
      closeUploadWindow: () => Promise.resolve(),
      clickAuthorizedFormAction: () =>
        Promise.resolve({ ok: true, observedValue: "clicked" }),
      readIntermediateWriteCount: () => 0,
      checkServiceWorker: () => Promise.resolve(null),
    });

    const browser = {
      executeApplicationFlow: vi.fn(
        async (_source: string, input: ExecuteApplicationFlowInput) => {
          observedPolicies.push({
            company: input.job.company,
            policy: input.eligibilityConflictPolicy,
            confirmed: input.eligibilityConflictConfirmed,
          });
          if (input.job.company === "Midrun UK") {
            midRunAttempt += 1;
            const pageUrl = input.job.applicationUrl ?? input.job.canonicalUrl;
            if (midRunAttempt === 1) {
              return input.prepareApplicationForm({
                session: makeMinimalSession(pageUrl),
                currentUrl: pageUrl,
                startedAt: new Date().toISOString(),
                signal: new AbortController().signal,
                onProgress: () => undefined,
              });
            }
            return ApplyExecutionResultSchema.parse({
              state: "ready",
              outcome: "ready_for_review",
              submittedAt: null,
              nextActionLabel: "Review and send",
              summary: "Prepared Midrun UK with honest No",
              detail: "Filled honestly under always_apply.",
              questions: [],
              blocker: null,
              replay: { lastUrl: pageUrl },
              stepReceipts: [],
            });
          }
          // Retry UK pauses on a separate missing personal fact (never on eligibility confirmation).
          return ApplyExecutionResultSchema.parse({
            state: "paused",
            outcome: null,
            submittedAt: null,
            nextActionLabel: "Answer in Needs you",
            summary: "Waiting for interview availability",
            detail: "Needs interview dates.",
            questions: [
              {
                id: "interview-dates",
                prompt: "When can you interview?",
                answerControlType: "text",
                detectedAt: new Date().toISOString(),
              },
            ],
            blocker: null,
            replay: {
              lastUrl: input.job.applicationUrl ?? input.job.canonicalUrl,
            },
            stepReceipts: [],
          });
        },
      ),
      releaseApplicationPageBinding: vi.fn(() => Promise.resolve()),
      transferApplicationPageBinding: vi.fn(() => Promise.resolve(true)),
      handApplicationPageToPerson: vi.fn(() => Promise.resolve({ ok: true })),
    } as unknown as BrowserSessionRuntime;

    const service = createApplicationService({
      jobs: store,
      applications,
      browser,
      aiClient: {
        ...createDeterministicJobFinderAiClient(),
        chatWithTools: () => {
          // User flips Settings to always_apply while Midrun UK Attempt 1 is in flight under ask_once.
          preferences.settings.patch({
            fields: {
              "aiBehavior.applying.eligibilityConflictBehavior": "always_apply",
            },
          });
          return Promise.resolve({
            toolCalls: [
              {
                id: "call_finish_conflict",
                type: "function" as const,
                function: {
                  name: "finish",
                  arguments: JSON.stringify({
                    reason: "Posting requires UK work permit.",
                    eligibilityConflictConfirmation: {
                      kind: "work_authorization",
                      requirement: "UK right to work required.",
                      applicantFact: "You do not hold a UK work permit.",
                    },
                  }),
                },
              },
            ],
          });
        },
      },
      documentManager: {
        renderResumeArtifact: vi.fn(() =>
          Promise.resolve({
            fileName: "resume.pdf",
            storagePath: pdfPath,
            format: "pdf",
            sha256: pdfSha,
          }),
        ),
      } as never,
      authorityRepository: sendGuards,
      readInputs: () =>
        Promise.resolve({
          profile: profileStore.read(),
          settings: preferences.settings.read(),
          searchPreferences: preferences.goals.read(),
        }),
      isPaused: () => Promise.resolve(false),
      authorizeSending: () => Promise.resolve(null),
      isHoldingCurrent: () => Promise.resolve(false),
    });
    cleanups.push(() => service.stop());

    // 1) Queue Midrun UK under ask_once; mid-run switch to always_apply must NOT create a Needs-you card or fail — it re-runs once under always_apply and finishes ready!
    applications.applyJobs({ selection: { ids: [midRunJobId] } });
    await service.start();
    await vi.waitFor(
      () => {
        expect(applications.forJobs([midRunJobId])[0]?.state).toBe("ready");
      },
      { timeout: 10_000 },
    );
    expect(
      observedPolicies.filter((entry) => entry.company === "Midrun UK"),
    ).toEqual([
      { company: "Midrun UK", policy: "ask_once", confirmed: false },
      { company: "Midrun UK", policy: "always_apply", confirmed: true },
    ]);
    const midRunApp = applications.forJobs([midRunJobId])[0]!;
    expect(
      store
        .sql(
          `SELECT COUNT(*) AS n FROM application_needs_you n JOIN needs_you t ON t.id = n.task_id
           WHERE n.application_id = ? AND t.answer_key = ? AND t.resolved_at IS NULL`,
        )
        .get(midRunApp.id, eligibilityConflictConfirmKey(midRunApp.id)),
    ).toEqual({ n: 0 });

    // 2) Explicitly retry Retry UK (now that Settings is always_apply); stale confirmation card is cleared and never resurrected on pause!
    expect(
      applications.retryPreparation(retryClaimed.id, retryClaimed.attempt),
    ).toBe(true);
    await vi.waitFor(() => {
      expect(applications.forJobs([retryJobId])[0]?.attempt).toBe(2);
      expect(applications.forJobs([retryJobId])[0]?.state).toBe("needs_you");
    });

    expect(
      observedPolicies.find((entry) => entry.company === "Retry UK"),
    ).toMatchObject({ policy: "always_apply" });
    expect(
      applications.needsYou
        .openFactQuestions(retryClaimed.id)
        .map((q) => q.task.prompt),
    ).toEqual(["When can you interview?"]);
    const remainingConfirm = store
      .sql(
        `SELECT COUNT(*) AS n FROM application_needs_you n JOIN needs_you t ON t.id = n.task_id
         WHERE n.application_id = ? AND t.answer_key = ? AND t.resolved_at IS NULL`,
      )
      .get(retryClaimed.id, staleConfirmKey) as { n: number };
    expect(remainingConfirm.n).toBe(0);

    // 3) Verify FACTS_RECHECK_INSTRUCTION allows partial reopens, supplies full currentFacts, and distinguishes personal declarations.
    expect(FACTS_RECHECK_INSTRUCTION).toContain("at least one open question");
    expect(FACTS_RECHECK_INSTRUCTION).toContain("currentFacts");
    expect(FACTS_RECHECK_INSTRUCTION).not.toContain(
      "settle EVERY remaining open question",
    );
    expect(FACTS_RECHECK_INSTRUCTION).not.toContain(
      "leave the entire application waiting",
    );
    expect(FACTS_RECHECK_INSTRUCTION).toContain(
      "Distinguish drafting tasks from questions only the person can answer",
    );
    expect(FACTS_RECHECK_INSTRUCTION).toContain(
      "Use previousReason, askCheck, and roleSpecific",
    );
  });
});
