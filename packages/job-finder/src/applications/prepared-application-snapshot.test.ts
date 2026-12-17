import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeterministicJobFinderAiClient } from "@nestor/ai-providers";
import type { FormReplay } from "@nestor/browser-agent";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  ApplicationAuthorityEnvelopeSchema,
  ApplicationResumeArtifactSchema,
  ApplicationReviewCardSchema,
  ApplyExecutionResultSchema,
  CandidateProfileSchema,
  serializeApplicationAuthorityDecisionPolicyForDigest,
  type FoundJob,
  type RawApplyPage,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  createResumeStore,
  createSendGuards,
  openJobStore,
} from "@nestor/db/job-store";
import type * as ApplicationPreparation from "../internal/agent-application-preparation";
import { createSeed } from "../test-fixtures";
import {
  createApplicationService,
  PERSON_SEND_INSTRUCTION,
  type ApplicationServiceDeps,
} from "./application-service";
import {
  PREPARED_APPLICATION_SNAPSHOT_CHECKPOINT_ID,
  buildPreparedApplicationSnapshot,
  buildPreparedSnapshotSendInstruction,
  embedPreparedApplicationSnapshotCheckpoint,
  probePreparedTabLiveness,
  readPreparedApplicationSnapshot,
  replayWithApprovedLetter,
  verifyPreparedResumeArtifact,
} from "./prepared-application-snapshot";

const harnessState = vi.hoisted(() => ({
  replays: [] as Array<FormReplay | undefined>,
  blocker: null as {
    code: "application_closed";
    summary: string;
  } | null,
  newRequiredQuestion: null as string | null,
  readyToSendOnSend: true,
  throwOnSecondExecute: false,
}));

vi.mock("../internal/agent-application-preparation", async (importOriginal) => {
  const actual = await importOriginal<typeof ApplicationPreparation>();
  return {
    ...actual,
    createApplyFormPreparer: (
      input: ApplicationPreparation.AgentApplicationPreparationInput,
    ) => {
      harnessState.replays.push(input.replay);
      const isSendMode =
        input.executionInput.applyAutomationMode === "autonomous_submit";
      input.onPrepared?.({
        result: {
          outcome: harnessState.blocker
            ? "closed"
            : harnessState.newRequiredQuestion
              ? "awaiting_your_review"
              : "ready_to_send",
          reason: harnessState.blocker
            ? harnessState.blocker.summary
            : harnessState.newRequiredQuestion
              ? "The employer added a new required question."
              : isSendMode
                ? "Replayed and ready to send"
                : "Prepared form ready",
          steps: 1,
          finalUrl: "https://jobs.replica.test/roles/42/apply",
          filled: [],
          attachments: [],
          pauses: harnessState.blocker
            ? [
                {
                  code: "page_blocked",
                  question: null,
                  summary: harnessState.blocker.summary,
                  blocker: {
                    code: harnessState.blocker.code,
                    summary: harnessState.blocker.summary,
                    detail: harnessState.blocker.summary,
                    nextActionLabel: "",
                  },
                },
              ]
            : [],
          notes: [],
          timeline: [],
          modelTurns: 1,
          readyToSend:
            !isSendMode ||
            Boolean(harnessState.blocker) ||
            Boolean(harnessState.newRequiredQuestion) ||
            !harnessState.readyToSendOnSend
              ? null
              : {
                  actionRef: "final-control-0",
                  actionLabel: "Submit application",
                },
        },
        reviewCard: ApplicationReviewCardSchema.parse({
          siteLabel: "Replica Co",
          pageUrl: "https://jobs.replica.test/roles/42/apply",
          preparedAt: "2026-12-09T09:00:00.000Z",
          answers: [
            {
              fieldKey: "full_name",
              question: "Full name",
              answer: "Alex Synthetic",
              source: "Profile",
              written: true,
              groundedIn: ["profile.fullName"],
            },
            {
              fieldKey: "work_location",
              question: "Preferred location",
              answer: "Berlin, Germany",
              source: "Profile",
              written: true,
              groundedIn: ["profile.location"],
            },
          ],
          attachments: [
            {
              field: "Resume",
              fieldKey: "resume_upload",
              fileName: input.executionInput.resumeArtifact.fileName,
              label: "Tailored resume",
              savedSha256: input.executionInput.resumeArtifact.sha256,
            },
          ],
        }),
        handoff: {
          status: "awaiting_your_review",
          reason: "Ready",
          finalAction: {
            actionRef: "final-control-0",
            actionLabel: "Submit application",
          },
        },
      });
      return vi.fn();
    },
  };
});

const tempDirs: string[] = [];

afterEach(async () => {
  harnessState.replays.length = 0;
  harnessState.blocker = null;
  harnessState.newRequiredQuestion = null;
  harnessState.readyToSendOnSend = true;
  harnessState.throwOnSecondExecute = false;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function makeControl(
  overrides: Partial<RawApplyPage["controls"][number]> = {},
): RawApplyPage["controls"][number] {
  return {
    index: 0,
    tagName: "input",
    inputType: "text",
    role: "textbox",
    id: "field",
    name: "field",
    label: "Full name",
    groupLabel: "",
    placeholder: "",
    autocomplete: "",
    required: true,
    invalid: false,
    validationMessage: "",
    disabled: false,
    readOnly: false,
    visible: true,
    value: "",
    checked: false,
    multiple: false,
    options: [],
    selectedOptionLabel: "",
    ...overrides,
  };
}

function makePage(overrides: Partial<RawApplyPage> = {}): RawApplyPage {
  return {
    url: "https://jobs.replica.test/roles/42/apply",
    title: "Apply — Staff Engineer",
    bodyText: "Complete your application below.",
    headings: [{ level: 1, text: "Apply for Staff Engineer" }],
    controls: [
      makeControl({
        ref: "c1",
        index: 0,
        id: "full_name",
        name: "full_name",
        label: "Full name",
        value: "Alex Synthetic",
      }),
      makeControl({
        ref: "c2",
        index: 1,
        id: "work_location",
        name: "work_location",
        label: "Preferred location",
        value: "Berlin, Germany",
      }),
    ],
    actions: [
      {
        ref: "a1",
        index: 0,
        label: "Submit application",
        visible: true,
        disabled: false,
      },
    ],
    links: [],
    clickables: [],
    openedTabs: [],
    validationErrors: [],
    stepLabel: null,
    loading: false,
    ...overrides,
  };
}

describe("Prepared Application Snapshot & Stale-Session Replay", () => {
  it("builds a clean snapshot without secrets, persists inside execution_json checkpoints, and verifies PDF SHA-256", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "nestor-snapshot-"));
    tempDirs.push(dir);
    const pdfPath = path.join(dir, "Alex-Synthetic.pdf");
    const pdfBytes = Buffer.from("%PDF-1.4\nsynthetic resume bytes\n");
    await writeFile(pdfPath, pdfBytes);
    const sha256 = createHash("sha256").update(pdfBytes).digest("hex");

    const artifact = ApplicationResumeArtifactSchema.parse({
      id: `resume_1_${sha256}`,
      jobId: "1",
      source: "tailored_export",
      sourceDocumentId: null,
      exportArtifactId: "exp_1",
      fileName: "Alex-Synthetic.pdf",
      filePath: pdfPath,
      sha256,
      approvedAt: "2026-12-09T09:00:00.000Z",
      level: "tailored",
    });
    const reviewCard = ApplicationReviewCardSchema.parse({
      siteLabel: "Replica Co",
      pageUrl: "https://jobs.replica.test/roles/42/apply?token=secret123",
      answers: [
        {
          fieldKey: "full_name",
          question: "Full name",
          answer: "Alex Synthetic",
          source: "Profile",
          written: true,
          groundedIn: [],
        },
        {
          fieldKey: "pw",
          question: "Account password",
          answer: "should-never-be-saved",
          source: "Vault",
          written: true,
          groundedIn: [],
        },
      ],
      attachments: [
        {
          field: "Resume",
          fileName: "Alex-Synthetic.pdf",
          documentId: `document_resume_${artifact.id}`,
          label: "Tailored resume",
        },
      ],
      letter: null,
      intermediateSaved: false,
      preparedAt: "2026-12-09T09:00:00.000Z",
    });
    const execution = ApplyExecutionResultSchema.parse({
      state: "ready",
      summary: "Prepared",
      detail: "Ready to review",
      submittedAt: null,
      outcome: null,
      nextActionLabel: "Open form",
      replay: {
        lastUrl: "https://jobs.replica.test/roles/42/apply",
        completedStepCount: 1,
        restorable: true,
      },
    });

    const snapshot = buildPreparedApplicationSnapshot({
      job: {
        url: "https://jobs.replica.test/roles/42",
        applyUrl: "https://jobs.replica.test/roles/42/apply",
      },
      reviewCard,
      resumeArtifact: artifact,
      execution,
      preparedAt: "2026-12-09T09:00:00.000Z",
    });

    expect(snapshot.fieldAnswersMap["full_name"]).toBe("Alex Synthetic");
    expect(snapshot.fieldAnswersMap["Full name"]).toBe("Alex Synthetic");
    expect(Object.keys(snapshot.fieldAnswersMap).join(" ")).not.toContain(
      "password",
    );
    expect(snapshot.attachmentReceipts[0]?.savedSha256).toBe(sha256);

    const checkpoints = embedPreparedApplicationSnapshotCheckpoint(
      execution.checkpoints,
      snapshot,
    );
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0]?.id).toBe(
      PREPARED_APPLICATION_SNAPSHOT_CHECKPOINT_ID,
    );

    const parsed = readPreparedApplicationSnapshot(
      {
        execution: { ...execution, checkpoints },
        reviewCard,
        resumeArtifact: artifact,
      },
      {
        url: "https://jobs.replica.test/roles/42",
        applyUrl: "https://jobs.replica.test/roles/42/apply",
      },
    );
    expect(parsed).toEqual(snapshot);

    // SHA verification succeeds while bytes match and fails if altered.
    expect(await verifyPreparedResumeArtifact(snapshot)).toEqual({
      ok: true,
      sha256,
    });
    const wordBytes = Buffer.from("PK\x03\x04Synthetic Word");
    const docx = {
      fileName: "Alex-Synthetic.docx",
      filePath: path.join(dir, "Alex-Synthetic.docx"),
      sha256: createHash("sha256").update(wordBytes).digest("hex"),
    };
    await writeFile(docx.filePath, wordBytes);
    const wordVersion = { ...artifact, docx };
    const wordCard = { ...reviewCard, attachments: [
      { field: "Resume", label: "Word", fileName: docx.fileName, documentId: `document_asset_${artifact.id}_docx` },
      { field: "Other", label: "Unknown", fileName: docx.fileName, retained: true as const },
      { field: "Other", label: "Unidentified", fileName: artifact.fileName },
    ]};
    const job = { url: "https://jobs.replica.test/roles/42", applyUrl: "https://jobs.replica.test/roles/42/apply" };
    const wordSnapshot = buildPreparedApplicationSnapshot({
      job, reviewCard: wordCard, resumeArtifact: wordVersion, execution, preparedAt: snapshot.preparedAt,
    });
    expect(wordSnapshot.resumeArtifact).toMatchObject(docx);
    expect(wordSnapshot.attachmentReceipts.map(file => file.savedSha256)).toEqual([docx.sha256,undefined,undefined]);
    const migrated = readPreparedApplicationSnapshot({
      execution: { ...execution, checkpoints }, reviewCard: wordCard, resumeArtifact: wordVersion,
    }, job);
    expect(migrated?.resumeArtifact).toMatchObject(docx);
    expect(await verifyPreparedResumeArtifact(wordSnapshot)).toEqual({ok: true, sha256: docx.sha256});
    await writeFile(docx.filePath, "other version");
    expect((await verifyPreparedResumeArtifact(wordSnapshot)).ok).toBe(false);
    expect((await verifyPreparedResumeArtifact(snapshot)).ok).toBe(true);
    await writeFile(pdfPath, Buffer.from("modified bytes"));
    expect((await verifyPreparedResumeArtifact(snapshot)).ok).toBe(false);
    // Mailbox URLs are never persisted in formUrl (no fallback bypass past sanitizeRecordedUrl).
    const mailboxSnapshot = buildPreparedApplicationSnapshot({
      job: {
        url: "https://jobs.replica.test/roles/42",
        applyUrl: "https://jobs.replica.test/roles/42/apply",
      },
      reviewCard: {
        ...reviewCard,
        pageUrl: "https://mail.google.com/mail/u/0/#inbox?code=999999",
      },
      resumeArtifact: artifact,
      execution: {
        replay: {
          ...execution.replay,
          lastUrl: "https://mail.google.com/mail/u/0/#inbox?code=999999",
        },
      },
      preparedAt: "2026-12-09T09:00:00.000Z",
    });
    expect(mailboxSnapshot.formUrl).toBeNull();
  });

  it("uses strictly mechanical tab liveness checks (ADR 0079: never discards live tabs via regex or DOM heuristics)", () => {
    expect(
      probePreparedTabLiveness({
        hasBinding: true,
        page: makePage(),
      }).status,
    ).toBe("live_unchanged");

    expect(
      probePreparedTabLiveness({
        hasBinding: false,
        page: null,
      }).status,
    ).toBe("tab_missing");

    expect(
      probePreparedTabLiveness({
        hasBinding: true,
        page: makePage({ url: "about:blank", controls: [] }),
      }).status,
    ).toBe("page_closed_or_blank");

    expect(
      probePreparedTabLiveness({
        hasBinding: true,
        page: makePage({ url: "chrome-error://chromewebdata/", controls: [] }),
      }).status,
    ).toBe("page_closed_or_blank");

    // Multi-step read-only "Review & Submit" pages (0 controls) and pages with
    // arbitrary prose stay `live_unchanged` so the in-app model observes the
    // live page directly and decides whether to submit or replay fresh.
    expect(
      probePreparedTabLiveness({
        hasBinding: true,
        page: makePage({
          bodyText: "Review your application summary before submitting.",
          controls: [],
        }),
      }).status,
    ).toBe("live_unchanged");

    expect(
      probePreparedTabLiveness({
        hasBinding: true,
        page: makePage({
          validationErrors: ["Your session has expired. Invalid CSRF token."],
        }),
      }).status,
    ).toBe("live_unchanged");
  });

  async function createServiceFixture(options: {
    hasBindingOnSend: boolean;
    livePageOnSend?: RawApplyPage | null;
  }) {
    const dir = await mkdtemp(path.join(tmpdir(), "nestor-app-snapshot-"));
    tempDirs.push(dir);
    const pdfPath = path.join(dir, "Alex-Synthetic.pdf");
    const pdfBytes = Buffer.from("%PDF-1.4\nprepared resume\n");
    await writeFile(pdfPath, pdfBytes);
    const pdfSha = createHash("sha256").update(pdfBytes).digest("hex");

    const seed = createSeed();
    const profile = CandidateProfileSchema.parse({
      ...seed.profile,
      baseResume: {
        ...seed.profile.baseResume,
        id: "base_res_1",
        fileName: "Alex-Synthetic.pdf",
        storagePath: pdfPath,
        sha256: pdfSha,
      },
    });
    const jobs = openJobStore(":memory:");
    const resumes = createResumeStore(jobs);
    const applications = createApplicationStore(jobs);
    const foundJob: FoundJob = {
      title: "Staff Platform Engineer",
      company: "Replica Co",
      location: "Remote",
      workModes: ["remote"],
      url: "https://jobs.replica.test/roles/42",
      applyUrl: "https://jobs.replica.test/roles/42/apply",
      sourceId: "replica",
      sourceLabel: "Replica",
      sourceJobId: "42",
      postedAt: null,
      salaryText: null,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      seniority: null,
      employmentType: null,
      summary: null,
      description: "Build resilient distributed systems.",
    };
    const [jobId] = jobs.saveFoundJobs({ searchId: null, jobs: [foundJob] }).added;
    jobs.setStage([jobId!], "shortlisted");
    resumes.startWriting(jobId!, "original");
    resumes.finishWriting(jobId!, null);
    resumes.approve(jobId!, null);

    const guards = createSendGuards(jobs);
    const observation = {
      identity: { id: "form", revision: 1, digest: "a".repeat(64) },
      page: { origin: "https://jobs.replica.test", safePath: "/roles/42/apply" },
      complete: true,
      controls: [
        {
          identity: { ref: "final-control-0", signature: "c".repeat(64) },
          ordinal: 0,
          kind: "button" as const,
          label: "Submit application",
          formIndex: -1,
          action: {
            origin: "https://jobs.replica.test",
            safePath: "/roles/42/apply",
          },
        },
      ],
    };

    let executeCount = 0;
    const executeInputs: Array<
      Parameters<BrowserSessionRuntime["executeApplicationFlow"]>[1]
    > = [];
    const releasedBindings: string[] = [];
    const releasedBeforeExecute: string[][] = [];
    const executeAction = vi.fn<
      NonNullable<BrowserSessionRuntime["executeExactlyOneFinalAction"]>
    >(async (_source, input) => {
      await input.veto({ observation, control: observation.controls[0]! });
      return {
        outcome: "submitted",
        reason: "employer_confirmation",
        observation,
        control: observation.controls[0]!,
        facts: {
          actionAttempted: true,
          actionIssued: true,
          actionCompleted: true,
          pageBefore: observation.page,
          pageAfter: {
            origin: "https://jobs.replica.test",
            safePath: "/roles/42/thanks",
          },
          urlChanged: true,
          requestsObservedDuringAction: 1,
          requestsAfterClick: [],
        },
        confirmation: {
          observedAt: new Date().toISOString(),
          destination: {
            origin: "https://jobs.replica.test",
            safePath: "/roles/42/thanks",
          },
          summary: "Application received.",
        },
      };
    });

    const browser = {
      executeApplicationFlow: vi.fn(
        (
          _source: string,
          input: Parameters<BrowserSessionRuntime["executeApplicationFlow"]>[1],
        ) => {
          executeCount += 1;
          executeInputs.push(input);
          releasedBeforeExecute.push([...releasedBindings]);
          if (harnessState.throwOnSecondExecute && executeCount === 2) {
            return Promise.reject(
              new Error("Simulated transient browser disconnect mid-send"),
            );
          }
          if (harnessState.blocker) {
            return Promise.resolve(
              ApplyExecutionResultSchema.parse({
                state: "failed",
                summary: harnessState.blocker.summary,
                detail: harnessState.blocker.summary,
                submittedAt: null,
                outcome: null,
                nextActionLabel: null,
                blocker: {
                  code: harnessState.blocker.code,
                  summary: harnessState.blocker.summary,
                  detail: harnessState.blocker.summary,
                },
                replay: {
                  lastUrl: input.startingUrl ?? input.job.canonicalUrl,
                  completedStepCount: 1,
                  restorable: false,
                },
              }),
            );
          }
          if (harnessState.newRequiredQuestion) {
            return Promise.resolve(
              ApplyExecutionResultSchema.parse({
                state: "paused",
                summary: "New required question",
                detail: "The employer added a new required question.",
                submittedAt: null,
                outcome: null,
                nextActionLabel: "Answer question",
                questions: [
                  {
                    id: "q_new_req_1",
                    prompt: harnessState.newRequiredQuestion,
                    kind: "clearance",
                    required: true,
                    status: "detected",
                    detectedAt: "2026-12-09T18:00:00.000Z",
                    answerOptions: [],
                    askReason: {
                      kind: "no_source",
                      detail: "Employer added a new required screening question.",
                    },
                  },
                ],
                replay: {
                  lastUrl: input.startingUrl ?? input.job.canonicalUrl,
                  completedStepCount: 1,
                  restorable: true,
                },
              }),
            );
          }
          return Promise.resolve(
            ApplyExecutionResultSchema.parse({
              state: "ready",
              summary: "Ready",
              detail: "Prepared form ready",
              submittedAt: null,
              outcome: null,
              nextActionLabel: "Open form",
              replay: {
                lastUrl: "https://jobs.replica.test/roles/42/apply",
                completedStepCount: 1,
                restorable: true,
              },
            }),
          );
        },
      ),
      hasApplicationPageBinding: vi.fn(() =>
        Promise.resolve(executeCount >= 1 ? options.hasBindingOnSend : false),
      ),
      transferApplicationPageBinding: vi.fn(() =>
        Promise.resolve(options.hasBindingOnSend),
      ),
      readApplicationPageBinding: vi.fn(() =>
        Promise.resolve(options.livePageOnSend ?? makePage()),
      ),
      releaseApplicationPageBinding: vi.fn((_source: string, key: string) => {
        releasedBindings.push(key);
        return Promise.resolve();
      }),
      handApplicationPageToPerson: vi.fn(() => Promise.resolve()),
      observeApplicationForm: vi.fn(() => Promise.resolve(observation)),
      executeExactlyOneFinalAction: executeAction,
    } as unknown as BrowserSessionRuntime;

    const renderResumeSpy = vi.fn();
    const deps: ApplicationServiceDeps = {
      jobs,
      applications,
      browser,
      aiClient: createDeterministicJobFinderAiClient(),
      documentManager: {
        renderResumeArtifact: renderResumeSpy,
      } as unknown as ApplicationServiceDeps["documentManager"],
      authorityRepository: guards,
      readInputs: () =>
        Promise.resolve({
          profile,
          settings: seed.settings,
          searchPreferences: seed.searchPreferences,
        }),
      isPaused: () => Promise.resolve(false),
      isHoldingCurrent: () => Promise.resolve(false),
      authorizeSending: async ({ application, artifact }) => {
        const policyContent = {
          version: 1 as const,
          answerPolicy: {
            approvedAnswerSnapshot: { revision: 1, digest: "b".repeat(64) },
            preApprovedAttestationKinds: [],
            salaryDisclosure: "pause_for_user" as const,
          },
        };
        const envelope = ApplicationAuthorityEnvelopeSchema.parse({
          id: `env_${application.id}_${application.attempt}`,
          mode: "autonomous_submit",
          status: "active",
          revision: 1,
          scope: { campaignId: null, jobIds: [String(application.jobId)] },
          maxApplicationsPerRun: 1,
          intermediateMutationsAuthorized: true,
          revokedAt: null,
          allowedResumeSha256: [artifact.sha256],
          allowedOrigins: ["https://jobs.replica.test"],
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          decisionPolicy: {
            ...policyContent,
            revision: 1,
            digest: createHash("sha256")
              .update(
                serializeApplicationAuthorityDecisionPolicyForDigest(
                  policyContent,
                ),
              )
              .digest("hex"),
          },
        });
        await guards.commitApplicationAuthorityEnvelope({
          envelope,
          expectedRevision: null,
        });
        return envelope;
      },
    };

    const service = createApplicationService(deps);
    const queued = applications.applyJobs(
      { selection: { ids: [jobId!] } },
      "confirm_before_submit",
    );
    expect(queued.skipped).toEqual([]);
    expect(queued.queued).toBe(1);
    await service.start();
    await vi.waitFor(() =>
      expect(applications.listApplications().rows[0]?.state).toBe("ready"),
    );
    const row = applications.listApplications().rows[0]!;
    return {
      jobs,
      applications,
      service,
      row,
      executeInputs,
      releasedBindings,
      releasedBeforeExecute,
      executeAction,
      renderResumeSpy,
      pdfPath,
      pdfSha,
    };
  }

  it("persists Prepared Application Snapshot on Fill in for me ready and transparently replays when the tab is gone at 6 PM without re-tailoring", async () => {
    const f = await createServiceFixture({ hasBindingOnSend: false });
    try {
      const storedWork = f.applications.getWork(f.row.id);
      const snapshot = readPreparedApplicationSnapshot(
        storedWork,
        f.jobs.getJob(f.row.jobId)!,
      );
      expect(snapshot).not.toBeNull();
      expect(snapshot?.jobUrl).toBe("https://jobs.replica.test/roles/42/apply");
      expect(snapshot?.fieldAnswersMap["Full name"]).toBe("Alex Synthetic");
      expect(snapshot?.resumeArtifact.sha256).toBe(f.pdfSha);

      // Hours later the tab is gone: Send replays on a fresh page without re-tailoring.
      const sent = await f.service.sendPrepared(f.row.id);
      expect(f.applications.getApplication(f.row.id)).toMatchObject({
        state: "submitted",
      });
      expect(sent).toBe(true);
      expect(f.renderResumeSpy).not.toHaveBeenCalled();

      const sendInput = f.executeInputs[1]!;
      expect(sendInput.startingUrl).toBe(
        "https://jobs.replica.test/roles/42/apply",
      );
      expect(sendInput.instructions).toContain(PERSON_SEND_INSTRUCTION);
      expect(
        sendInput.instructions?.some((line) => line.includes("tab_missing")),
      ).toBe(true);
      expect(sendInput.instructions?.join("\n")).toContain(
        "call finish with applicationClosed: true",
      );
      const sendReplay = harnessState.replays[1];
      expect(sendReplay?.preparedSnapshot).toMatchObject({
        liveness: "tab_missing",
        jobUrl: "https://jobs.replica.test/roles/42/apply",
        fieldAnswersMap: {
          full_name: "Alex Synthetic",
          "Full name": "Alex Synthetic",
        },
        resumeArtifact: {
          fileName: "Alex-Synthetic.pdf",
          sha256: f.pdfSha,
        },
      });
    } finally {
      f.service.stop();
      f.jobs.close();
    }
  });

  it("releases a blank/error retained tab, opens a fresh page, and replays saved answers without trapping on session expired", async () => {
    const f = await createServiceFixture({
      hasBindingOnSend: true,
      livePageOnSend: makePage({
        url: "about:blank",
        controls: [],
      }),
    });
    try {
      const sent = await f.service.sendPrepared(f.row.id);
      expect(sent).toBe(true);
      expect(f.applications.getApplication(f.row.id)?.state).toBe("submitted");
      // The dead blank binding was released BEFORE opening a fresh page.
      expect(f.releasedBeforeExecute[1]).toContain(
        `application_${f.row.id}_attempt_${f.row.attempt + 1}`,
      );
      expect(harnessState.replays[1]?.preparedSnapshot?.liveness).toBe(
        "page_closed_or_blank",
      );
      expect(f.executeInputs[1]?.startingUrl).toBe(
        "https://jobs.replica.test/roles/42/apply",
      );
    } finally {
      f.service.stop();
      f.jobs.close();
    }
  });

  it("keeps a live multi-step review tab bound so the model decides directly without destroying the tab", async () => {
    const f = await createServiceFixture({
      hasBindingOnSend: true,
      livePageOnSend: makePage({
        bodyText: "Review & submit your application.",
        controls: [],
      }),
    });
    try {
      const sent = await f.service.sendPrepared(f.row.id);
      expect(sent).toBe(true);
      expect(f.applications.getApplication(f.row.id)?.state).toBe("submitted");
      expect(f.executeInputs[1]!.instructions?.join("\n")).toContain(
        "call finish with applicationClosed: true",
      );
      // Live multi-step review tab stays bound into executeApplicationFlow (keptPage = true).
      expect(f.releasedBeforeExecute[1]).toEqual([]);
      expect(harnessState.replays[1]?.attachments).toEqual([]);
      expect(harnessState.replays[1]?.preparedSnapshot?.liveness).toBe(
        "live_unchanged",
      );
    } finally {
      f.service.stop();
      f.jobs.close();
    }
  });

  it("preserves the durable Prepared Application Snapshot in SQLite even if a send attempt throws mid-flight", async () => {
    const f = await createServiceFixture({ hasBindingOnSend: false });
    try {
      harnessState.throwOnSecondExecute = true;
      const sent = await f.service.sendPrepared(f.row.id);
      expect(sent).toBe(false);
      expect(f.applications.getApplication(f.row.id)?.state).toBe("failed");

      // Snapshot and review card must survive setResumeArtifact even after mid-flight error.
      const workAfterFailure = f.applications.getWork(f.row.id);
      expect(workAfterFailure).not.toBeNull();
      expect(workAfterFailure?.reviewCard?.answers.length).toBeGreaterThan(0);
      const preserved = readPreparedApplicationSnapshot(
        workAfterFailure,
        f.jobs.getJob(f.row.jobId)!,
      );
      expect(preserved).not.toBeNull();
      expect(preserved?.fieldAnswersMap["Full name"]).toBe("Alex Synthetic");
      expect(preserved?.resumeArtifact.sha256).toBe(f.pdfSha);
    } finally {
      f.service.stop();
      f.jobs.close();
    }
  });

  it("pauses with needs_you only if the employer added a new required question during stale-session replay", async () => {
    const f = await createServiceFixture({ hasBindingOnSend: false });
    try {
      harnessState.newRequiredQuestion =
        "Provide your security clearance level";
      const sent = await f.service.sendPrepared(f.row.id);
      expect(sent).toBe(false);
      expect(f.applications.getApplication(f.row.id)?.state).toBe("needs_you");
      const tasks = f.applications.needsYou.list().rows;
      expect(
        tasks.some((task) =>
          task.prompt.includes("Provide your security clearance level"),
        ),
      ).toBe(true);
    } finally {
      f.service.stop();
      f.jobs.close();
    }
  });

  it("cleanly marks the application closed when the posting expired before Send", async () => {
    const f = await createServiceFixture({ hasBindingOnSend: false });
    try {
      harnessState.blocker = {
        code: "application_closed",
        summary: "This role is no longer accepting applications.",
      };
      const sent = await f.service.sendPrepared(f.row.id);
      expect(sent).toBe(false);
      expect(f.applications.getApplication(f.row.id)?.state).toBe("closed");
    } finally {
      f.service.stop();
      f.jobs.close();
    }
  });

  it("replayWithApprovedLetter replaces earlier letter copies in answers and preparedSnapshot without touching other fields", () => {
    const earlier = "Dear Acme,\n\nEarlier draft.\n\nAlex";
    const edited = "Dear Acme,\n\nMy edited cover letter.\n\nAlex";
    const replay: FormReplay = {
      answers: [
        {
          question: "Full name",
          answer: "Alex Synthetic",
          source: "profile",
          written: false,
          groundedIn: [],
        },
        {
          question: "Cover letter",
          answer: `${earlier}\n`,
          source: "letter",
          written: true,
          groundedIn: [],
        },
      ],
      attachments: [],
      path: [],
      preparedSnapshot: {
        liveness: "tab_missing",
        livenessReason: "Tab was closed before Send.",
        preparedAt: "2026-12-16T10:00:00.000Z",
        jobUrl: "https://jobs.replica.test/roles/42/apply",
        formUrl: "https://jobs.replica.test/roles/42/apply",
        fieldAnswersMap: {
          "Full name": "Alex Synthetic",
          cover_letter: earlier,
          "Cover letter": earlier,
        },
        attachmentReceipts: [],
        letterText: earlier,
        preparedQuestions: ["Full name", "Cover letter"],
        resumeArtifact: {
          id: "resume_1",
          fileName: "Alex.pdf",
          sha256: "a".repeat(64),
          level: "tailored",
          approvedAt: "2026-12-16T09:55:00.000Z",
        },
      },
    };

    const updated = replayWithApprovedLetter(replay, edited, earlier);
    expect(updated?.answers).toEqual([
      {
        question: "Full name",
        answer: "Alex Synthetic",
        source: "profile",
        written: false,
        groundedIn: [],
      },
      {
        question: "Cover letter",
        answer: edited,
        source: "letter",
        written: true,
        groundedIn: [],
      },
    ]);
    expect(updated?.preparedSnapshot?.letterText).toBe(edited);
    expect(updated?.preparedSnapshot?.fieldAnswersMap).toEqual({
      "Full name": "Alex Synthetic",
      cover_letter: edited,
      "Cover letter": edited,
    });

    // Absent, blank, or already-matching approved text leaves replay untouched.
    expect(replayWithApprovedLetter(replay, undefined, earlier)).toBe(replay);
    expect(replayWithApprovedLetter(replay, "   ", earlier)).toBe(replay);
    expect(replayWithApprovedLetter(replay, earlier, earlier)).toBe(replay);
    expect(replayWithApprovedLetter(undefined, edited, earlier)).toBeUndefined();
  });

  it("gives the person's Approved application letter precedence in both live and stale prepared-snapshot Send instructions", () => {
    const snapshot = buildPreparedApplicationSnapshot({
      job: {
        url: "https://jobs.replica.test/roles/42",
        applyUrl: "https://jobs.replica.test/roles/42/apply",
      },
      reviewCard: ApplicationReviewCardSchema.parse({
        siteLabel: "Replica Co",
        pageUrl: "https://jobs.replica.test/roles/42/apply",
        answers: [],
        attachments: [],
        letter: null,
        intermediateSaved: false,
        preparedAt: "2026-12-16T10:00:00.000Z",
      }),
      resumeArtifact: ApplicationResumeArtifactSchema.parse({
        id: "resume_1",
        jobId: "42",
        source: "tailored_export",
        sourceDocumentId: null,
        exportArtifactId: "exp_1",
        fileName: "Alex.pdf",
        filePath: "/tmp/alex.pdf",
        sha256: "a".repeat(64),
        approvedAt: "2026-12-16T09:55:00.000Z",
        level: "tailored",
      }),
      execution: ApplyExecutionResultSchema.parse({
        state: "ready",
        summary: "Prepared",
        detail: "Ready to review",
        submittedAt: null,
        outcome: null,
        nextActionLabel: "Open form",
        replay: {
          lastUrl: "https://jobs.replica.test/roles/42/apply",
          completedStepCount: 1,
          restorable: true,
        },
      }),
      preparedAt: "2026-12-16T10:00:00.000Z",
    });
    for (const probe of [
      { status: "live_unchanged" as const, reason: "Live tab intact." },
      { status: "tab_missing" as const, reason: "Tab closed." },
    ]) {
      const instruction = buildPreparedSnapshotSendInstruction(snapshot, probe);
      expect(instruction).toContain(
        "If this run has an Approved application letter, it is the person's latest edit",
      );
      expect(instruction).toContain('documentId "letter"');
    }
  });
});
