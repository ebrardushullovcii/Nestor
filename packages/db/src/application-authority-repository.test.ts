import type { ApplicationAttestationKind } from "@nestor/contracts";
import {
  ApplicationAuthorityEnvelopeSchema,
  serializeApplicationAuthorityDecisionPolicyForDigest,
  SubmissionArmedMarkerSchema,
  SubmissionExecutionGrantSchema,
  SubmissionIdempotencyRecordSchema,
  SubmissionOutcomeRecordSchema,
  SubmissionPreflightRecordSchema,
} from "@nestor/contracts";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { StatementSync } from "node:sqlite";

import { resetJobStore } from "./job-store/job-store";
import {
  createSendGuards,
  type SendGuards,
} from "./job-store/applications/send-guards/send-guards";
import {
  createApplicationStore,
  readSameUrlSendLedgerMatches,
} from "./job-store/applications/application-store";

import { sentJobIdsForUrl, sentPages } from "./job-store/sends/ledger/sent-postings";
import { createTrackerStore } from "./job-store/tracker/tracker";
import type { JobStore } from "./job-store/shared/store";
import { normalizeUrl } from "./job-store/postings/urls";
import { openJobStore } from "./job-store/open-job-store";

/** The guards over a store that lives for one test. */
function memoryGuards(): SendGuards {
  return createSendGuards(openJobStore(":memory:"));
}

/** A store file that can be closed and opened again, as across a restart. */
function storeFile(directories: string[], prefix: string) {
  const directory = mkdtempSync(path.join(tmpdir(), prefix));
  directories.push(directory);
  const filePath = path.join(directory, "job-finder.sqlite");
  let store: JobStore | null = null;
  return {
    filePath,
    open(): SendGuards {
      store?.close();
      store = openJobStore(filePath);
      return createSendGuards(store);
    },
    get store(): JobStore {
      if (!store) throw new Error("The store is not open.");
      return store;
    },
    close() {
      store?.close();
      store = null;
    },
  };
}

const at = "2026-08-27T10:00:00.000Z";
const later = "2026-08-27T10:05:00.000Z";
const verifiedAt = "2026-08-27T10:10:00.000Z";
const expiry = "2026-08-27T11:00:00.000Z";
const digest = "a".repeat(64);
const decisionPolicyRules = {
  version: 1 as const,
  answerPolicy: {
    approvedAnswerSnapshot: { revision: 1, digest },
    preApprovedAttestationKinds: [] as ApplicationAttestationKind[],
    salaryDisclosure: "pause_for_user" as const,
  },
} as const;
const decisionPolicy = {
  ...decisionPolicyRules,
  revision: 1,
  digest: createHash("sha256")
    .update(
      serializeApplicationAuthorityDecisionPolicyForDigest(decisionPolicyRules),
      "utf8",
    )
    .digest("hex"),
} as const;

function createEnvelope() {
  return ApplicationAuthorityEnvelopeSchema.parse({
    id: "authority_1",
    mode: "confirm_before_submit",
    status: "active",
    revision: 1,
    scope: { campaignId: null, jobIds: ["job_1"] },
    maxApplicationsPerRun: 1,
    intermediateMutationsAuthorized: false,
    allowedResumeSha256: [digest],
    allowedOrigins: ["https://jobs.example.com"],
    createdAt: at,
    expiresAt: expiry,
    revokedAt: null,
    decisionPolicy,
  });
}

function createPreflight() {
  return SubmissionPreflightRecordSchema.parse({
    id: "preflight_1",
    idempotencyKey: "submit_once_1",
    runId: "run_1",
    jobId: "job_1",
    resultId: "result_1",
    applicationRecordId: "application_1",
    campaignId: null,
    origin: "https://jobs.example.com",
    authorityEnvelopeId: "authority_1",
    authorityRevision: 1,
    decisionPolicy: {
      version: decisionPolicy.version,
      revision: decisionPolicy.revision,
      digest: decisionPolicy.digest,
    },
    formObservation: { id: "observation_1", revision: 1, digest },
    resumeSha256: digest,
    answers: { revision: 1, digest },
    finalControl: { signature: digest, ref: "final_control_1" },
    remainingRunCapacityBefore: 1,
    createdAt: at,
  });
}

function createGrant() {
  return SubmissionExecutionGrantSchema.parse({
    id: "grant_1",
    preflightId: "preflight_1",
    idempotencyKey: "submit_once_1",
    runId: "run_1",
    jobId: "job_1",
    resultId: "result_1",
    applicationRecordId: "application_1",
    authorityEnvelopeId: "authority_1",
    authorityRevision: 1,
    mode: "confirm_before_submit",
    status: "active",
    grantedBy: "user",
    grantedAt: at,
    expiresAt: expiry,
    revokedAt: null,
    consumedAt: null,
  });
}

function createOutcome(
  preflight: ReturnType<typeof createPreflight>,
  outcome: "not_submitted" | "outcome_uncertain" = "not_submitted",
) {
  return SubmissionOutcomeRecordSchema.parse({
    id: `${outcome}_${preflight.id}`,
    preflightId: preflight.id,
    idempotencyKey: preflight.idempotencyKey,
    authorityEnvelopeId: preflight.authorityEnvelopeId,
    authorityRevision: preflight.authorityRevision,
    runId: preflight.runId,
    jobId: preflight.jobId,
    resultId: preflight.resultId,
    applicationRecordId: preflight.applicationRecordId,
    outcome,
    attemptedAt: later,
    verifiedAt: outcome === "not_submitted" ? later : null,
    evidence: [],
    retry:
      outcome === "not_submitted"
        ? { eligible: true, blockReason: null }
        : { eligible: false, blockReason: "outcome_uncertain" },
  });
}

function createOperatorResolution(
  preflight: ReturnType<typeof createPreflight>,
  outcome: "submitted" | "not_submitted",
) {
  return SubmissionOutcomeRecordSchema.parse({
    id: `operator_${outcome}_${preflight.id}`,
    preflightId: preflight.id,
    idempotencyKey: preflight.idempotencyKey,
    authorityEnvelopeId: preflight.authorityEnvelopeId,
    authorityRevision: preflight.authorityRevision,
    runId: preflight.runId,
    jobId: preflight.jobId,
    resultId: preflight.resultId,
    applicationRecordId: preflight.applicationRecordId,
    outcome,
    attemptedAt: later,
    verifiedAt,
    evidence: [
      {
        id: `evidence_${outcome}_${preflight.id}`,
        kind: "operator_confirmation",
        observedAt: verifiedAt,
        destination: {
          origin: "https://jobs.example.com",
          safePath: "/apply",
        },
        artifactRefId: null,
        summary:
          outcome === "submitted"
            ? "Operator confirmed the employer-site confirmation state."
            : "Operator confirmed the employer site showed no completed submission.",
      },
    ],
    retry:
      outcome === "submitted"
        ? { eligible: false, blockReason: "submission_confirmed" }
        : { eligible: false, blockReason: "policy_decision" },
  });
}

function createMarker(
  preflight: ReturnType<typeof createPreflight>,
  id: string,
  armedAt = later,
) {
  return SubmissionArmedMarkerSchema.parse({
    id,
    idempotencyKey: preflight.idempotencyKey,
    preflightId: preflight.id,
    authorityEnvelopeId: preflight.authorityEnvelopeId,
    authorityRevision: preflight.authorityRevision,
    runId: preflight.runId,
    jobId: preflight.jobId,
    resultId: preflight.resultId,
    applicationRecordId: preflight.applicationRecordId,
    armedAt,
  });
}

test("revises sent projections atomically and retains a separate confirmation when superseding a duplicate", async () => {
  const store = openJobStore(":memory:");
  const repository = createSendGuards(store);
  const applications = createApplicationStore(store);
  const tracker = createTrackerStore(store);
  try {
    const { added: ids } = store.saveFoundJobs({
      searchId: null,
      jobs: [1, 2].map((n) => ({
        title: `Engineer ${n}`,
        company: "Replica",
        location: "Remote",
        workModes: ["remote"],
        url: `https://jobs.example.com/${n}`,
        applyUrl: null,
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: String(n),
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Synthetic listing",
      })),
    });
    const seedApplication = (jobId: number) =>
      Number(
        store
          .sql(
            `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at)
       VALUES (?, 'confirm_before_submit', 'submitting', 1, ?, ?)`,
          )
          .run(jobId, Date.parse(at), Date.parse(at)).lastInsertRowid,
      );
    const saveConfirmation = (
      jobId: number,
      applicationId: number,
      suffix: string,
    ) => {
      const preflight = {
        ...createPreflight(),
        id: `preflight_${suffix}`,
        idempotencyKey: `send_${suffix}`,
        jobId: String(jobId),
        applicationRecordId: `application_${applicationId}`,
        runId: `application_run_${applicationId}`,
        resultId: `application_${applicationId}_attempt_1`,
      };
      const receipt = createOperatorResolution(preflight, "submitted");
      const key = SubmissionIdempotencyRecordSchema.parse({
        ...createMarker(preflight, `key_${suffix}`),
        status: "resolved",
        revision: 3,
        createdAt: at,
        updatedAt: verifiedAt,
        outcomeId: receipt.id,
        outcome: "submitted",
        revokedAt: null,
      });
      store
        .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
        .run(receipt.id, receipt.jobId, JSON.stringify(receipt));
      store
        .sql(
          "INSERT INTO send_keys (id, idempotency_key, preflight_id, value) VALUES (?, ?, ?, ?)",
        )
        .run(key.id, key.idempotencyKey, key.preflightId, JSON.stringify(key));
      return { preflight, receipt };
    };
    const [firstJob, secondJob] = ids as [number, number];
    const firstId = seedApplication(firstJob);
    const secondId = seedApplication(secondJob);
    const first = saveConfirmation(firstJob, firstId, "first");
    const duplicate = saveConfirmation(secondJob, secondId, "duplicate");
    const valid = saveConfirmation(secondJob, secondId, "valid");
    expect(applications.recordSubmission(firstId, 1, first.receipt)).toBe(true);
    expect(applications.recordSubmission(secondId, 1, duplicate.receipt)).toBe(
      true,
    );
    expect(store.stageCounts().applied).toBe(2);
    expect(tracker.counts().applied).toBe(2);

    const revisedAt = "2026-08-27T10:20:00.000Z";
    const uncertain = createOutcome(first.preflight, "outcome_uncertain");
    const revision = {
      expectedOutcomeId: first.receipt.id,
      expectedIdempotencyRevision: 3,
      revisedAt,
      outcome: uncertain,
    };
    store
      .sql(
        `CREATE TRIGGER fail_ledger_update BEFORE UPDATE ON send_keys
      BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END`,
      )
      .run();
    await expect(repository.resolveSubmissionOutcome(revision)).rejects.toThrow(
      "simulated write failure",
    );
    expect(applications.getApplication(firstId)?.state).toBe("submitted");
    expect(store.stageCounts().applied).toBe(2);
    expect(tracker.counts().applied).toBe(2);
    expect(
      await repository.getSubmissionOutcomeRecord(uncertain.id),
    ).toBeNull();
    store.sql("DROP TRIGGER fail_ledger_update").run();

    const result = await repository.resolveSubmissionOutcome(revision);
    expect(result.status).toBe("recorded");
    expect(
      SubmissionIdempotencyRecordSchema.parse(result.idempotency),
    ).toMatchObject({
      status: "outcome_uncertain",
      outcome: "outcome_uncertain",
      updatedAt: revisedAt,
    });
    expect(
      await repository.listSubmissionOutcomeRecords({
        jobId: String(firstJob),
      }),
    ).toEqual(expect.arrayContaining([first.receipt, uncertain]));
    expect(applications.getApplication(firstId)).toMatchObject({
      state: "uncertain",
      submittedAt: null,
      updatedAt: revisedAt,
    });
    expect(store.stageCounts().applied).toBe(1);
    expect(tracker.counts().applied).toBe(1);
    expect(
      store
        .sql(
          "SELECT status, applied_at, status_at FROM tracker WHERE job_id = ?",
        )
        .get(firstJob),
    ).toEqual({
      status: "applying",
      applied_at: null,
      status_at: Date.parse(revisedAt),
    });
    expect(
      store.sql("SELECT stage FROM jobs WHERE id = ?").get(firstJob),
    ).toEqual({ stage: "shortlisted" });

    const superseded = createOperatorResolution(
      duplicate.preflight,
      "not_submitted",
    );
    await expect(
      repository.resolveSubmissionOutcome({
        expectedOutcomeId: duplicate.receipt.id,
        expectedIdempotencyRevision: 3,
        revisedAt,
        outcome: superseded,
      }),
    ).resolves.toMatchObject({
      status: "recorded",
      idempotency: { status: "resolved", outcome: "not_submitted" },
    });
    expect(applications.getSubmissionReceipt(secondId)).toEqual(valid.receipt);
    expect(applications.getApplication(secondId)?.state).toBe("submitted");
    expect(store.stageCounts().applied).toBe(1);
    expect(tracker.counts().applied).toBe(1);
    expect(
      await repository.listSubmissionOutcomeRecords({
        jobId: String(secondJob),
      }),
    ).toEqual(
      expect.arrayContaining([duplicate.receipt, valid.receipt, superseded]),
    );
  } finally {
    store.close();
  }
});

function createAuthorityFixture(
  suffix: string,
  mode: "confirm_before_submit" | "autonomous_submit",
  options: {
    envelope?: Partial<ReturnType<typeof createEnvelope>>;
    preflight?: Partial<ReturnType<typeof createPreflight>>;
  } = {},
) {
  const envelope = ApplicationAuthorityEnvelopeSchema.parse({
    ...createEnvelope(),
    id: `authority_${suffix}`,
    mode,
    scope: { campaignId: null, jobIds: [`job_${suffix}`] },
    ...options.envelope,
  });
  const preflight = SubmissionPreflightRecordSchema.parse({
    ...createPreflight(),
    id: `preflight_${suffix}`,
    idempotencyKey: `submit_once_${suffix}`,
    runId: `run_${suffix}`,
    jobId: `job_${suffix}`,
    resultId: `result_${suffix}`,
    applicationRecordId: `application_${suffix}`,
    authorityEnvelopeId: envelope.id,
    ...options.preflight,
  });
  const grant =
    mode === "confirm_before_submit"
      ? SubmissionExecutionGrantSchema.parse({
          ...createGrant(),
          id: `grant_${suffix}`,
          preflightId: preflight.id,
          idempotencyKey: preflight.idempotencyKey,
          runId: preflight.runId,
          jobId: preflight.jobId,
          resultId: preflight.resultId,
          applicationRecordId: preflight.applicationRecordId,
          authorityEnvelopeId: envelope.id,
        })
      : null;
  return {
    envelope,
    preflight,
    grant,
    marker: createMarker(preflight, `armed_${suffix}`),
  };
}

function createReplacementEnvelope(id: string, jobId: string) {
  return ApplicationAuthorityEnvelopeSchema.parse({
    ...createEnvelope(),
    id,
    mode: "prepare_only",
    scope: { campaignId: null, jobIds: [jobId] },
  });
}

async function persistAuthorityFixture(
  repository: SendGuards,
  fixture: ReturnType<typeof createAuthorityFixture>,
) {
  expect(
    await repository.commitApplicationAuthorityEnvelope({
      envelope: fixture.envelope,
      expectedRevision: null,
    }),
  ).toMatchObject({ status: "applied" });
  expect(
    await repository.commitSubmissionPreflight(fixture.preflight),
  ).toMatchObject({ status: "created" });
  if (fixture.grant) {
    expect(
      await repository.commitSubmissionExecutionGrant(fixture.grant),
    ).toMatchObject({ status: "created" });
  }
}

async function exerciseAuthorityLifecycle(repository: SendGuards) {
  const envelope = createEnvelope();
  expect(
    await repository.commitApplicationAuthorityEnvelope({
      envelope,
      expectedRevision: null,
    }),
  ).toMatchObject({ status: "applied", envelope });
  expect(
    await repository.commitApplicationAuthorityEnvelope({
      envelope,
      expectedRevision: null,
    }),
  ).toMatchObject({ status: "stale" });

  const preflight = createPreflight();
  const preflightCommit = await repository.commitSubmissionPreflight(preflight);
  expect(preflightCommit).toMatchObject({
    status: "created",
    preflight,
    idempotency: { status: "available", revision: 1 },
  });
  expect(await repository.commitSubmissionPreflight(preflight)).toMatchObject({
    status: "duplicate",
  });

  const grant = createGrant();
  expect(await repository.commitSubmissionExecutionGrant(grant)).toMatchObject({
    status: "created",
  });
  const marker = SubmissionArmedMarkerSchema.parse({
    id: "armed_1",
    idempotencyKey: preflight.idempotencyKey,
    preflightId: preflight.id,
    authorityEnvelopeId: preflight.authorityEnvelopeId,
    authorityRevision: preflight.authorityRevision,
    runId: preflight.runId,
    jobId: preflight.jobId,
    resultId: preflight.resultId,
    applicationRecordId: preflight.applicationRecordId,
    armedAt: later,
  });
  expect(
    await repository.authorizeAndArmSubmissionAttempt({
      preflight,
      expectedIdempotencyRevision: 1,
      mode: "confirm_before_submit",
      marker,
      executionGrantId: grant.id,
      now: later,
    }),
  ).toMatchObject({
    status: "armed",
    idempotency: { revision: 2 },
    executionGrant: null,
  });

  const recovered = await repository.recoverArmedSubmissionAttempts({
    now: "2026-08-27T10:06:00.000Z",
  });
  expect(recovered).toHaveLength(1);
  expect(recovered[0]).toMatchObject({
    outcome: "outcome_uncertain",
    retry: { eligible: false, blockReason: "outcome_uncertain" },
  });
  expect(
    await repository.recoverArmedSubmissionAttempts({
      now: "2026-08-27T10:07:00.000Z",
    }),
  ).toEqual([]);
  expect(
    await repository.getSubmissionIdempotencyRecord(preflight.idempotencyKey),
  ).toMatchObject({
    status: "outcome_uncertain",
    revision: 3,
    outcome: "outcome_uncertain",
  });

  // Authority is workspace-global. Rotate the first envelope out before
  // creating the second fixture used to exercise child revocation.
  expect(
    await repository.revokeApplicationAuthorityEnvelope({
      id: envelope.id,
      expectedRevision: envelope.revision,
      revokedAt: later,
    }),
  ).toMatchObject({ status: "applied", envelope: { status: "revoked" } });

  const revocableEnvelope = ApplicationAuthorityEnvelopeSchema.parse({
    ...envelope,
    id: "authority_2",
    scope: { campaignId: null, jobIds: ["job_2"] },
  });
  const revocablePreflight = SubmissionPreflightRecordSchema.parse({
    ...preflight,
    id: "preflight_2",
    idempotencyKey: "submit_once_2",
    jobId: "job_2",
    resultId: "result_2",
    applicationRecordId: "application_2",
    authorityEnvelopeId: revocableEnvelope.id,
  });
  const revocableGrant = SubmissionExecutionGrantSchema.parse({
    ...grant,
    id: "grant_2",
    preflightId: revocablePreflight.id,
    idempotencyKey: revocablePreflight.idempotencyKey,
    jobId: revocablePreflight.jobId,
    resultId: revocablePreflight.resultId,
    applicationRecordId: revocablePreflight.applicationRecordId,
    authorityEnvelopeId: revocableEnvelope.id,
  });
  await repository.commitApplicationAuthorityEnvelope({
    envelope: revocableEnvelope,
    expectedRevision: null,
  });
  await repository.commitSubmissionPreflight(revocablePreflight);
  await repository.commitSubmissionExecutionGrant(revocableGrant);

  expect(
    await repository.revokeApplicationAuthorityEnvelope({
      id: revocableEnvelope.id,
      expectedRevision: 1,
      revokedAt: later,
    }),
  ).toMatchObject({
    status: "applied",
    envelope: { status: "revoked", revision: 2 },
  });
  expect(
    await repository.getSubmissionExecutionGrant(revocableGrant.id),
  ).toMatchObject({ status: "revoked", revokedAt: later });
  expect(
    await repository.getSubmissionIdempotencyRecord(
      revocablePreflight.idempotencyKey,
    ),
  ).toMatchObject({ status: "revoked", revision: 2, revokedAt: later });
}

describe("transaction-current authority decision-policy gate", () => {
  test.each([
    {
      label: "submitted",
      outcome: "submitted" as const,
    },
    {
      label: "not_submitted",
      outcome: "not_submitted" as const,
    },
  ])(
    "atomically resolves an uncertain outcome through explicit operator verification ($label)",
    async ({ outcome }) => {
      const repository = memoryGuards();
      const fixture = createAuthorityFixture(
        `operator_${outcome}`,
        "confirm_before_submit",
      );
      await persistAuthorityFixture(repository, fixture);
      await repository.authorizeAndArmSubmissionAttempt({
        preflight: fixture.preflight,
        expectedIdempotencyRevision: 1,
        mode: "confirm_before_submit",
        marker: fixture.marker,
        executionGrantId: fixture.grant?.id ?? null,
        now: later,
      });
      const uncertain = createOutcome(fixture.preflight, "outcome_uncertain");
      expect(
        await repository.commitSubmissionOutcome({
          outcome: uncertain,
          expectedIdempotencyRevision: 2,
        }),
      ).toMatchObject({ status: "recorded", idempotency: { revision: 3 } });

      const operatorOutcome = createOperatorResolution(
        fixture.preflight,
        outcome,
      );
      const resolved = await repository.resolveSubmissionOutcome({
        expectedOutcomeId: uncertain.id,
        expectedIdempotencyRevision: 3,
        outcome: operatorOutcome,
      });
      expect(resolved).toMatchObject({
        status: "recorded",
        previousOutcome: uncertain,
        outcome: operatorOutcome,
        idempotency: {
          status: "resolved",
          revision: 4,
          outcomeId: operatorOutcome.id,
          outcome,
        },
      });

      const outcomes = await repository.listSubmissionOutcomeRecords({
        idempotencyKey: fixture.preflight.idempotencyKey,
      });
      expect(outcomes).toHaveLength(2);
      expect(outcomes).toEqual(
        expect.arrayContaining([uncertain, operatorOutcome]),
      );

      expect(
        await repository.resolveSubmissionOutcome({
          expectedOutcomeId: uncertain.id,
          expectedIdempotencyRevision: 3,
          outcome: operatorOutcome,
        }),
      ).toMatchObject({
        status: "duplicate",
        previousOutcome: uncertain,
        outcome: operatorOutcome,
        idempotency: { revision: 4 },
      });
    },
  );

  test("does not project final-submit authorization before an exact attempt is armed", async () => {
    const repository = memoryGuards();
    const fixture = createAuthorityFixture(
      "receipt_without_arm",
      "confirm_before_submit",
    );
    await persistAuthorityFixture(repository, fixture);
    const outcome = createOutcome(fixture.preflight, "not_submitted");

    expect(
      await repository.commitSubmissionOutcome({
        outcome,
        expectedIdempotencyRevision: 1,
      }),
    ).toMatchObject({ status: "blocked" });
  });

  test("blocks stale or cross-lineage operator resolution without mutation", async () => {
    const repository = memoryGuards();
    const fixture = createAuthorityFixture(
      "operator_rejected",
      "confirm_before_submit",
    );
    await persistAuthorityFixture(repository, fixture);
    await repository.authorizeAndArmSubmissionAttempt({
      preflight: fixture.preflight,
      expectedIdempotencyRevision: 1,
      mode: "confirm_before_submit",
      marker: fixture.marker,
      executionGrantId: fixture.grant?.id ?? null,
      now: later,
    });
    const uncertain = createOutcome(fixture.preflight, "outcome_uncertain");
    await repository.commitSubmissionOutcome({
      outcome: uncertain,
      expectedIdempotencyRevision: 2,
    });
    const operatorOutcome = createOperatorResolution(
      fixture.preflight,
      "submitted",
    );
    expect(
      await repository.resolveSubmissionOutcome({
        expectedOutcomeId: uncertain.id,
        expectedIdempotencyRevision: 2,
        outcome: operatorOutcome,
      }),
    ).toMatchObject({ status: "stale", idempotency: { revision: 3 } });
    expect(
      await repository.resolveSubmissionOutcome({
        expectedOutcomeId: uncertain.id,
        expectedIdempotencyRevision: 3,
        outcome: { ...operatorOutcome, resultId: "result_other" },
      }),
    ).toMatchObject({ status: "blocked", idempotency: { revision: 3 } });
    expect(await repository.listSubmissionOutcomeRecords()).toEqual([
      uncertain,
    ]);
    expect(
      await repository.getSubmissionIdempotencyRecord(
        fixture.preflight.idempotencyKey,
      ),
    ).toMatchObject({ status: "outcome_uncertain", revision: 3 });
  });

  test("treats newly added preflight bindings as exact input identity", async () => {
    const repository = memoryGuards();
    const fixture = createAuthorityFixture(
      "validation_exact_preflight",
      "confirm_before_submit",
    );
    await persistAuthorityFixture(repository, fixture);

    const changedPreflight = SubmissionPreflightRecordSchema.parse({
      ...fixture.preflight,
      campaignId: "campaign_changed",
    });
    const result = await repository.authorizeAndArmSubmissionAttempt({
      preflight: changedPreflight,
      expectedIdempotencyRevision: 1,
      mode: "confirm_before_submit",
      marker: fixture.marker,
      executionGrantId: fixture.grant?.id ?? null,
      now: later,
    });
    expect(result).toMatchObject({
      status: "blocked",
      reason: "preflight_mismatch",
    });
    expect(
      await repository.getSubmissionIdempotencyRecord(
        fixture.preflight.idempotencyKey,
      ),
    ).toMatchObject({ status: "available", revision: 1 });
    expect(
      await repository.getSubmissionExecutionGrant(fixture.grant?.id ?? ""),
    ).toMatchObject({ status: "active", consumedAt: null });
  });
});

async function exerciseAuthorityReplacement(
  repository: SendGuards,
): Promise<string> {
  const initial = createAuthorityFixture("replace", "confirm_before_submit");
  await persistAuthorityFixture(repository, initial);

  expect(
    await repository.getSubmissionExecutionGrant(initial.grant?.id ?? ""),
  ).toMatchObject({ status: "active" });
  expect(
    await repository.getSubmissionIdempotencyRecord(
      initial.preflight.idempotencyKey,
    ),
  ).toMatchObject({ status: "available", revision: 1 });

  const replacement = createReplacementEnvelope(
    "authority_replace_new",
    "job_replace_new",
  );
  expect(
    await repository.replaceApplicationAuthorityEnvelope({
      currentId: initial.envelope.id,
      expectedRevision: initial.envelope.revision,
      replacement,
      revokedAt: later,
    }),
  ).toMatchObject({
    status: "applied",
    previous: {
      id: initial.envelope.id,
      status: "revoked",
      revision: 2,
      revokedAt: later,
    },
    envelope: replacement,
  });
  expect(
    await repository.listApplicationAuthorityEnvelopes({ status: "active" }),
  ).toEqual([replacement]);
  expect(
    await repository.getApplicationAuthorityEnvelope(initial.envelope.id),
  ).toMatchObject({ status: "revoked", revision: 2, revokedAt: later });
  expect(
    await repository.getSubmissionExecutionGrant(initial.grant?.id ?? ""),
  ).toMatchObject({ status: "revoked", revokedAt: later });
  expect(
    await repository.getSubmissionIdempotencyRecord(
      initial.preflight.idempotencyKey,
    ),
  ).toMatchObject({
    status: "revoked",
    revision: 2,
    revokedAt: later,
  });

  // Leave the replacement active only long enough to verify the atomic
  // result; the next fixture must obey the same workspace-global invariant.
  expect(
    await repository.revokeApplicationAuthorityEnvelope({
      id: replacement.id,
      expectedRevision: replacement.revision,
      revokedAt: later,
    }),
  ).toMatchObject({ status: "applied", envelope: { status: "revoked" } });

  const staleReplacement = createReplacementEnvelope(
    "authority_replace_stale",
    "job_replace_stale",
  );
  const staleResult = await repository.replaceApplicationAuthorityEnvelope({
    currentId: initial.envelope.id,
    expectedRevision: initial.envelope.revision,
    replacement: staleReplacement,
    revokedAt: later,
  });
  expect(staleResult).toMatchObject({
    status: "stale",
    current: { id: initial.envelope.id, status: "revoked", revision: 2 },
  });
  expect(
    await repository.getApplicationAuthorityEnvelope(staleReplacement.id),
  ).toBeNull();

  const missingReplacement = createReplacementEnvelope(
    "authority_replace_missing",
    "job_replace_missing",
  );
  expect(
    await repository.replaceApplicationAuthorityEnvelope({
      currentId: "authority_does_not_exist",
      expectedRevision: 1,
      replacement: missingReplacement,
      revokedAt: later,
    }),
  ).toEqual({ status: "missing", current: null });
  expect(
    await repository.getApplicationAuthorityEnvelope(missingReplacement.id),
  ).toBeNull();

  const concurrentInitial = createAuthorityFixture(
    "replace_concurrent",
    "confirm_before_submit",
  );
  await persistAuthorityFixture(repository, concurrentInitial);
  const concurrentReplacements = [
    createReplacementEnvelope(
      "authority_replace_concurrent_a",
      "job_replace_concurrent_a",
    ),
    createReplacementEnvelope(
      "authority_replace_concurrent_b",
      "job_replace_concurrent_b",
    ),
  ];
  const concurrentResults = await Promise.all(
    concurrentReplacements.map((replacementValue) =>
      repository.replaceApplicationAuthorityEnvelope({
        currentId: concurrentInitial.envelope.id,
        expectedRevision: concurrentInitial.envelope.revision,
        replacement: replacementValue,
        revokedAt: later,
      }),
    ),
  );
  expect(concurrentResults.map((result) => result.status).sort()).toEqual([
    "applied",
    "stale",
  ]);
  const activeAfterConcurrent =
    await repository.listApplicationAuthorityEnvelopes({ status: "active" });
  expect(activeAfterConcurrent).toHaveLength(1);
  expect(
    await repository.getApplicationAuthorityEnvelope(
      concurrentInitial.envelope.id,
    ),
  ).toMatchObject({ status: "revoked", revision: 2, revokedAt: later });
  expect(
    await repository.getSubmissionExecutionGrant(
      concurrentInitial.grant?.id ?? "",
    ),
  ).toMatchObject({ status: "revoked", revokedAt: later });
  expect(
    await repository.getSubmissionIdempotencyRecord(
      concurrentInitial.preflight.idempotencyKey,
    ),
  ).toMatchObject({ status: "revoked", revision: 2, revokedAt: later });
  return activeAfterConcurrent[0]?.id ?? "";
}

describe("send guards in the job store", () => {
  const directories: string[] = [];
  afterEach(() => {
    for (const directory of directories.splice(0))
      rmSync(directory, { recursive: true, force: true });
  });

  test("enforces one-shot lifecycle and crash recovery", async () => {
    await exerciseAuthorityLifecycle(memoryGuards());
  });

  test("keeps the lifecycle across a restart", async () => {
    const file = storeFile(directories, "nestor-authority-");
    await exerciseAuthorityLifecycle(file.open());
    const repository = file.open();
    expect(await repository.listApplicationAuthorityEnvelopes()).toHaveLength(
      2,
    );
    expect(await repository.listSubmissionPreflightRecords()).toHaveLength(2);
    expect(await repository.listSubmissionExecutionGrants()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "grant_1", status: "revoked" }),
        expect.objectContaining({ id: "grant_2", status: "revoked" }),
      ]),
    );
    expect(await repository.listSubmissionOutcomeRecords()).toEqual([
      expect.objectContaining({ outcome: "outcome_uncertain" }),
    ]);
    file.close();
  });

  test("validates only matching send history rows for indexed lookups and sees later revisions", async () => {
    const store = openJobStore(":memory:");
    const repository = createSendGuards(store);
    const fixtures = Array.from({ length: 12 }, (_, i) => {
      const { preflight, marker } = createAuthorityFixture(
        String(i),
        "autonomous_submit",
      );
      const receipt = createOperatorResolution(preflight, "submitted");
      const key = SubmissionIdempotencyRecordSchema.parse({
        ...marker,
        status: "resolved",
        revision: 3,
        createdAt: at,
        updatedAt: verifiedAt,
        outcomeId: receipt.id,
        outcome: "submitted",
        revokedAt: null,
      });
      store
        .sql("INSERT INTO send_preflights VALUES (?,?,?)")
        .run(preflight.id, preflight.idempotencyKey, JSON.stringify(preflight));
      store
        .sql("INSERT INTO send_keys VALUES (?,?,?,?)")
        .run(key.id, key.idempotencyKey, key.preflightId, JSON.stringify(key));
      store
        .sql("INSERT INTO send_outcomes VALUES (?,?,?)")
        .run(receipt.id, receipt.jobId, JSON.stringify(receipt));
      return { preflight, key, receipt };
    });
    const preflights = vi.spyOn(SubmissionPreflightRecordSchema, "parse");
    const keys = vi.spyOn(SubmissionIdempotencyRecordSchema, "parse");
    const outcomes = vi.spyOn(SubmissionOutcomeRecordSchema, "parse");
    try {
      for (const { preflight, key, receipt } of fixtures) {
        expect(
          await repository.getSubmissionPreflightRecord(preflight.id),
        ).toEqual(preflight);
        expect(
          await repository.getSubmissionIdempotencyRecord(key.idempotencyKey),
        ).toEqual(key);
        expect(
          await repository.listSubmissionIdempotencyRecords({
            preflightId: key.preflightId,
          }),
        ).toEqual([key]);
        expect(
          await repository.listSubmissionOutcomeRecords({
            jobId: receipt.jobId,
          }),
        ).toEqual([receipt]);
        expect(await repository.getSubmissionOutcomeRecord(receipt.id)).toEqual(
          receipt,
        );
      }
      expect(
        [preflights, keys, outcomes].map((spy) => spy.mock.calls.length),
      ).toEqual([12, 12, 12]);
      const { preflight, key, receipt } = fixtures[0]!;
      const revised = createOutcome(preflight, "outcome_uncertain");
      expect(
        await repository.resolveSubmissionOutcome({
          expectedOutcomeId: receipt.id,
          expectedIdempotencyRevision: 3,
          outcome: revised,
          revisedAt: verifiedAt,
        }),
      ).toMatchObject({ status: "recorded" });
      expect(
        await repository.getSubmissionIdempotencyRecord(key.idempotencyKey),
      ).toMatchObject({ revision: 4, outcomeId: revised.id });
      expect(
        await repository.listSubmissionOutcomeRecords({ jobId: receipt.jobId }),
      ).toEqual([receipt, revised]);
      store
        .sql("UPDATE send_preflights SET value='{}' WHERE id=?")
        .run(preflight.id);
      await expect(
        repository.getSubmissionPreflightRecord(preflight.id),
      ).rejects.toThrow();
    } finally {
      preflights.mockRestore();
      keys.mockRestore();
      outcomes.mockRestore();
      store.close();
    }
  });

  test("isolates cached outcomes, deep-freezes cached values, and revalidates live SQL edits and rollbacks", async () => {
    const store = openJobStore(":memory:");
    const parseSpy = vi.spyOn(SubmissionOutcomeRecordSchema, "parse");
    try {
      const guards = createSendGuards(store);
      const { preflight } = createAuthorityFixture(
        "cache",
        "autonomous_submit",
      );
      const receipt = createOperatorResolution(preflight, "submitted");
      const raw = JSON.stringify(receipt);
      store
        .sql("INSERT INTO send_outcomes VALUES (?,?,?)")
        .run(receipt.id, receipt.jobId, raw);
      parseSpy.mockClear();

      const [first] = await guards.listSubmissionOutcomeRecords();
      expect(parseSpy).toHaveBeenCalledTimes(1);
      // The internally cached value is deeply frozen on cache miss so an
      // accidental plain-read mutation fails loudly.
      const cachedValue = parseSpy.mock.results[0]?.value as typeof receipt;
      expect(Object.isFrozen(cachedValue)).toBe(true);
      expect(Object.isFrozen(cachedValue.evidence)).toBe(true);
      expect(Object.isFrozen(cachedValue.evidence[0])).toBe(true);
      expect(() => {
        (cachedValue as { jobId: string }).jobId = "corrupted";
      }).toThrow(TypeError);
      expect(() => {
        cachedValue.evidence.length = 0;
      }).toThrow(TypeError);

      // Both listSubmissionOutcomeRecords() and getSubmissionOutcomeRecord()
      // return isolated mutable clones that cannot corrupt the cache.
      expect(Object.isFrozen(first)).toBe(false);
      first!.evidence.length = 0;
      expect(receipt.evidence.length).toBeGreaterThan(0);

      const get = () => guards.getSubmissionOutcomeRecord(receipt.id);
      const fromGet = await get();
      expect(fromGet).toEqual(receipt);
      expect(parseSpy).toHaveBeenCalledTimes(1);
      expect(Object.isFrozen(fromGet)).toBe(false);
      fromGet!.jobId = "mutated_by_get_caller";
      fromGet!.evidence[0]!.summary = "mutated_summary";
      fromGet!.evidence.length = 0;
      expect(await get()).toEqual(receipt);
      expect(await guards.listSubmissionOutcomeRecords()).toEqual([receipt]);
      expect(parseSpy).toHaveBeenCalledTimes(1);

      const update = store.sql("UPDATE send_outcomes SET value=? WHERE id=?");
      const changed = { ...receipt, jobId: "different" };
      store.db.exec("BEGIN");
      update.run(JSON.stringify(changed), receipt.id);
      expect(await get()).toEqual(changed);
      store.db.exec("ROLLBACK");
      expect(await get()).toEqual(receipt);
      for (const bad of [
        "{",
        JSON.stringify({ ...receipt, outcome: "invalid" }),
        JSON.stringify({ ...receipt, id: "other" }),
      ]) {
        update.run(bad, receipt.id);
        await expect(get()).rejects.toThrow();
        update.run(raw, receipt.id);
        expect(await get()).toEqual(receipt);
      }
      store.sql("DELETE FROM send_outcomes").run();
      expect(await guards.listSubmissionOutcomeRecords()).toEqual([]);
    } finally {
      parseSpy.mockRestore();
      store.close();
    }
  });

  test("bounds validated cache by entry cap and byte budget and revalidates evicted records", async () => {
    const store = openJobStore(":memory:");
    const parseSpy = vi.spyOn(SubmissionOutcomeRecordSchema, "parse");
    try {
      const insertOutcome = (suffix: string, summaryExtra = "") => {
        const { preflight } = createAuthorityFixture(
          suffix,
          "autonomous_submit",
        );
        const receipt = createOperatorResolution(preflight, "submitted");
        if (summaryExtra) {
          receipt.evidence[0]!.summary += summaryExtra;
        }
        const raw = JSON.stringify(receipt);
        store
          .sql("INSERT INTO send_outcomes VALUES (?,?,?)")
          .run(receipt.id, receipt.jobId, raw);
        return { preflight, receipt, raw };
      };

      // 1) Entry-cap LRU eviction + refresh on cache hit + post-eviction raw-SQL detection.
      const entryGuards = createSendGuards(store, {
        maxEntriesPerCollection: 3,
      });
      const batch = Array.from({ length: 5 }, (_, index) =>
        insertOutcome(`lru_${index}`),
      );
      parseSpy.mockClear();

      expect(
        await entryGuards.getSubmissionOutcomeRecord(batch[0]!.receipt.id),
      ).toEqual(batch[0]!.receipt);
      expect(
        await entryGuards.getSubmissionOutcomeRecord(batch[1]!.receipt.id),
      ).toEqual(batch[1]!.receipt);
      expect(
        await entryGuards.getSubmissionOutcomeRecord(batch[2]!.receipt.id),
      ).toEqual(batch[2]!.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(3);

      // Refresh batch[0] on cache hit so batch[1] becomes the LRU entry.
      expect(
        await entryGuards.getSubmissionOutcomeRecord(batch[0]!.receipt.id),
      ).toEqual(batch[0]!.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(3);

      // Reading batch[3] exceeds maxEntriesPerCollection=3 and evicts batch[1].
      expect(
        await entryGuards.getSubmissionOutcomeRecord(batch[3]!.receipt.id),
      ).toEqual(batch[3]!.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(4);

      // batch[0] stayed warm because the hit refreshed its recency.
      expect(
        await entryGuards.getSubmissionOutcomeRecord(batch[0]!.receipt.id),
      ).toEqual(batch[0]!.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(4);

      // batch[1] was evicted and must revalidate on subsequent read (evicting batch[2]).
      expect(
        await entryGuards.getSubmissionOutcomeRecord(batch[1]!.receipt.id),
      ).toEqual(batch[1]!.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(5);

      // Raw-SQL edits to evicted record batch[2] are detected on revalidation.
      const edited = { ...batch[2]!.receipt, jobId: "raw_sql_edited_job" };
      store
        .sql("UPDATE send_outcomes SET value = ? WHERE id = ?")
        .run(JSON.stringify(edited), batch[2]!.receipt.id);
      expect(
        await entryGuards.getSubmissionOutcomeRecord(batch[2]!.receipt.id),
      ).toEqual(edited);
      expect(parseSpy).toHaveBeenCalledTimes(6);

      // Raw-SQL corruption of an evicted record fails closed on revalidation.
      store
        .sql("UPDATE send_outcomes SET value = ? WHERE id = ?")
        .run(
          JSON.stringify({ ...batch[3]!.receipt, outcome: "bogus" }),
          batch[3]!.receipt.id,
        );
      await expect(
        entryGuards.getSubmissionOutcomeRecord(batch[3]!.receipt.id),
      ).rejects.toThrow();

      // Repeated insert/read/delete cycles stay bounded and never pin deleted rows.
      store.sql("DELETE FROM send_outcomes").run();
      expect(await entryGuards.listSubmissionOutcomeRecords()).toEqual([]);
      parseSpy.mockClear();
      for (let cycle = 0; cycle < 15; cycle += 1) {
        const cycled = insertOutcome(`cycle_${cycle}`);
        parseSpy.mockClear();
        expect(
          await entryGuards.getSubmissionOutcomeRecord(cycled.receipt.id),
        ).toEqual(cycled.receipt);
        expect(parseSpy).toHaveBeenCalledTimes(1);
        store
          .sql("DELETE FROM send_outcomes WHERE id = ?")
          .run(cycled.receipt.id);
        expect(
          await entryGuards.getSubmissionOutcomeRecord(cycled.receipt.id),
        ).toBeNull();
      }
      // Re-inserting an earlier deleted record with identical raw JSON must
      // re-parse because deletion/pruning removed it from the cache.
      const replayed = insertOutcome("cycle_0");
      parseSpy.mockClear();
      expect(
        await entryGuards.getSubmissionOutcomeRecord(replayed.receipt.id),
      ).toEqual(replayed.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(1);

      // 2) Byte-budget LRU eviction independent of entry count, plus oversized entry handling.
      store.sql("DELETE FROM send_outcomes").run();
      const b0 = insertOutcome("bytes_0");
      const b1 = insertOutcome("bytes_1");
      const b2 = insertOutcome("bytes_2");
      const singleBytes = (b0.receipt.id.length + b0.raw.length) * 2;
      const byteBudget = singleBytes * 2 + 16;
      const byteGuards = createSendGuards(store, {
        maxEntriesPerCollection: 100,
        maxBytesPerCollection: byteBudget,
      });
      parseSpy.mockClear();

      expect(
        await byteGuards.getSubmissionOutcomeRecord(b0.receipt.id),
      ).toEqual(b0.receipt);
      expect(
        await byteGuards.getSubmissionOutcomeRecord(b1.receipt.id),
      ).toEqual(b1.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(2);

      // Refresh b0 so b1 is LRU, then load b2 to push past byteBudget.
      expect(
        await byteGuards.getSubmissionOutcomeRecord(b0.receipt.id),
      ).toEqual(b0.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(2);
      expect(
        await byteGuards.getSubmissionOutcomeRecord(b2.receipt.id),
      ).toEqual(b2.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(3);

      // b0 remained cached; b1 was evicted by byte budget.
      expect(
        await byteGuards.getSubmissionOutcomeRecord(b0.receipt.id),
      ).toEqual(b0.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(3);
      expect(
        await byteGuards.getSubmissionOutcomeRecord(b1.receipt.id),
      ).toEqual(b1.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(4);

      // A single record exceeding maxBytesPerCollection is still read and
      // validated safely without being cached over budget.
      const huge = insertOutcome("bytes_huge", "x".repeat(byteBudget));
      parseSpy.mockClear();
      expect(
        await byteGuards.getSubmissionOutcomeRecord(huge.receipt.id),
      ).toEqual(huge.receipt);
      expect(
        await byteGuards.getSubmissionOutcomeRecord(huge.receipt.id),
      ).toEqual(huge.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(2);
    } finally {
      parseSpy.mockRestore();
      store.close();
    }
  });

  test("keeps validated cache byte accounting exact when ensureCanonical overflows maxBytes", async () => {
    const store = openJobStore(":memory:");
    const parseSpy = vi.spyOn(SubmissionOutcomeRecordSchema, "parse");
    try {
      const insertRawOutcome = (suffix: string, pretty: boolean) => {
        const { preflight } = createAuthorityFixture(
          suffix,
          "autonomous_submit",
        );
        const receipt = createOperatorResolution(preflight, "submitted");
        const canonical = JSON.stringify(receipt);
        const raw = pretty ? JSON.stringify(receipt, null, 2) : canonical;
        store
          .sql("INSERT INTO send_outcomes VALUES (?,?,?)")
          .run(receipt.id, receipt.jobId, raw);
        return { receipt, raw, canonical };
      };

      const pretty = insertRawOutcome("canon_overflow_pretty", true);
      const compactA = insertRawOutcome("canon_overflow_a", false);
      const compactB = insertRawOutcome("canon_overflow_b", false);

      const rawBytes = (pretty.receipt.id.length + pretty.raw.length) * 2;
      const canonicalBytes = rawBytes + pretty.canonical.length * 2;
      const compactBytes =
        (compactA.receipt.id.length + compactA.raw.length) * 2;
      const maxBytes = rawBytes;

      expect(pretty.raw).not.toBe(pretty.canonical);
      expect(rawBytes).toBeLessThanOrEqual(maxBytes);
      expect(canonicalBytes).toBeGreaterThan(maxBytes);
      expect(compactBytes).toBeLessThanOrEqual(maxBytes);
      expect(compactBytes * 2).toBeGreaterThan(maxBytes);

      const guards = createSendGuards(store, {
        maxEntriesPerCollection: 100,
        maxBytesPerCollection: maxBytes,
      });

      // Plain read caches the non-canonical row because entryBytes(id, raw) <= maxBytes.
      parseSpy.mockClear();
      expect(
        await guards.getSubmissionOutcomeRecord(pretty.receipt.id),
      ).toEqual(pretty.receipt);
      expect(
        await guards.getSubmissionOutcomeRecord(pretty.receipt.id),
      ).toEqual(pretty.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(1);

      // mutate() loads the cached row and calls ensureCanonical(), which pushes
      // nextBytes past maxBytes and must evict it using its previously charged bytes.
      expect(
        await guards.commitSubmissionOutcome({
          outcome: pretty.receipt,
          expectedIdempotencyRevision: 1,
        }),
      ).toMatchObject({ status: "missing" });

      // Subsequent entries must still respect maxBytes (no negative cache.bytes underflow):
      // compactA + compactB > maxBytes, so reading compactB must evict compactA.
      parseSpy.mockClear();
      expect(
        await guards.getSubmissionOutcomeRecord(compactA.receipt.id),
      ).toEqual(compactA.receipt);
      expect(
        await guards.getSubmissionOutcomeRecord(compactB.receipt.id),
      ).toEqual(compactB.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(2);
      expect(
        await guards.getSubmissionOutcomeRecord(compactB.receipt.id),
      ).toEqual(compactB.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(2);
      expect(
        await guards.getSubmissionOutcomeRecord(compactA.receipt.id),
      ).toEqual(compactA.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(3);

      // Confirm ensureCanonical() itself evicted the oversized canonical entry.
      parseSpy.mockClear();
      expect(
        await guards.getSubmissionOutcomeRecord(pretty.receipt.id),
      ).toEqual(pretty.receipt);
      expect(
        await guards.getSubmissionOutcomeRecord(pretty.receipt.id),
      ).toEqual(pretty.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(1);
      expect(
        await guards.commitSubmissionOutcome({
          outcome: pretty.receipt,
          expectedIdempotencyRevision: 1,
        }),
      ).toMatchObject({ status: "missing" });
      parseSpy.mockClear();
      expect(
        await guards.getSubmissionOutcomeRecord(pretty.receipt.id),
      ).toEqual(pretty.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(1);
    } finally {
      parseSpy.mockRestore();
      store.close();
    }
  });

  test("prunes deleted, rolled-back, and reset records from the validated cache", async () => {
    const store = openJobStore(":memory:");
    const parseSpy = vi.spyOn(SubmissionOutcomeRecordSchema, "parse");
    try {
      const guards = createSendGuards(store);
      const makeOutcome = (suffix: string) => {
        const { preflight } = createAuthorityFixture(
          suffix,
          "autonomous_submit",
        );
        const receipt = createOperatorResolution(preflight, "submitted");
        return { preflight, receipt, raw: JSON.stringify(receipt) };
      };
      const insertRaw = (
        receipt: ReturnType<typeof makeOutcome>["receipt"],
        raw: string,
      ) => {
        store
          .sql("INSERT INTO send_outcomes VALUES (?,?,?)")
          .run(receipt.id, receipt.jobId, raw);
      };

      // 1) Full-collection read prunes deleted IDs.
      const fullRec = makeOutcome("prune_full");
      insertRaw(fullRec.receipt, fullRec.raw);
      parseSpy.mockClear();
      expect(
        await guards.getSubmissionOutcomeRecord(fullRec.receipt.id),
      ).toEqual(fullRec.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(1);
      store
        .sql("DELETE FROM send_outcomes WHERE id = ?")
        .run(fullRec.receipt.id);
      expect(await guards.listSubmissionOutcomeRecords()).toEqual([]);
      insertRaw(fullRec.receipt, fullRec.raw);
      expect(
        await guards.getSubmissionOutcomeRecord(fullRec.receipt.id),
      ).toEqual(fullRec.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(2);

      // 2) Point lookup prunes a missing/deleted ID.
      const pointRec = makeOutcome("prune_point");
      insertRaw(pointRec.receipt, pointRec.raw);
      parseSpy.mockClear();
      expect(
        await guards.getSubmissionOutcomeRecord(pointRec.receipt.id),
      ).toEqual(pointRec.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(1);
      store
        .sql("DELETE FROM send_outcomes WHERE id = ?")
        .run(pointRec.receipt.id);
      expect(
        await guards.getSubmissionOutcomeRecord(pointRec.receipt.id),
      ).toBeNull();
      insertRaw(pointRec.receipt, pointRec.raw);
      expect(
        await guards.getSubmissionOutcomeRecord(pointRec.receipt.id),
      ).toEqual(pointRec.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(2);

      // 3) External SQL transaction rollback never pins uncommitted records.
      const rollbackRec = makeOutcome("prune_rollback");
      parseSpy.mockClear();
      store.db.exec("BEGIN");
      insertRaw(rollbackRec.receipt, rollbackRec.raw);
      expect(
        await guards.getSubmissionOutcomeRecord(rollbackRec.receipt.id),
      ).toEqual(rollbackRec.receipt);
      store.db.exec("ROLLBACK");
      expect(parseSpy).toHaveBeenCalledTimes(1);
      insertRaw(rollbackRec.receipt, rollbackRec.raw);
      expect(
        await guards.getSubmissionOutcomeRecord(rollbackRec.receipt.id),
      ).toEqual(rollbackRec.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(2);

      // 4) Failed mutate() rollback does not leave newly loaded or written rows pinned.
      const mutateFixture = createAuthorityFixture(
        "prune_mutate_rb",
        "confirm_before_submit",
      );
      const mutateReceipt = createOperatorResolution(
        mutateFixture.preflight,
        "submitted",
      );
      const mutateKey = SubmissionIdempotencyRecordSchema.parse({
        ...mutateFixture.marker,
        status: "resolved",
        revision: 3,
        createdAt: at,
        updatedAt: verifiedAt,
        outcomeId: mutateReceipt.id,
        outcome: "submitted",
        revokedAt: null,
      });
      // Store non-canonical whitespace JSON to also verify canonical baseline
      // handling with frozen cached objects.
      const prettyReceiptRaw = JSON.stringify(mutateReceipt, null, 2);
      insertRaw(mutateReceipt, prettyReceiptRaw);
      store
        .sql("INSERT INTO send_keys VALUES (?,?,?,?)")
        .run(
          mutateKey.id,
          mutateKey.idempotencyKey,
          mutateKey.preflightId,
          JSON.stringify(mutateKey),
        );
      store
        .sql(
          `CREATE TRIGGER fail_send_key_update BEFORE UPDATE ON send_keys
           BEGIN SELECT RAISE(ABORT, 'simulated rollback'); END`,
        )
        .run();
      parseSpy.mockClear();
      const revised = createOutcome(
        mutateFixture.preflight,
        "outcome_uncertain",
      );
      await expect(
        guards.resolveSubmissionOutcome({
          expectedOutcomeId: mutateReceipt.id,
          expectedIdempotencyRevision: 3,
          revisedAt: verifiedAt,
          outcome: revised,
        }),
      ).rejects.toThrow("simulated rollback");
      store.sql("DROP TRIGGER fail_send_key_update").run();
      expect(await guards.getSubmissionOutcomeRecord(revised.id)).toBeNull();
      // mutateReceipt was only loaded inside the failed transaction, so it was
      // pruned on rollback and revalidates cleanly on the next read.
      const callsBeforeReread = parseSpy.mock.calls.length;
      expect(await guards.getSubmissionOutcomeRecord(mutateReceipt.id)).toEqual(
        mutateReceipt,
      );
      expect(parseSpy.mock.calls.length).toBe(callsBeforeReread + 1);

      // 5) resetJobStore() clears all cached send records immediately, even
      // without an intervening full-collection read.
      const resetRec = makeOutcome("prune_reset");
      insertRaw(resetRec.receipt, resetRec.raw);
      parseSpy.mockClear();
      expect(
        await guards.getSubmissionOutcomeRecord(resetRec.receipt.id),
      ).toEqual(resetRec.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(1);
      resetJobStore(store);
      insertRaw(resetRec.receipt, resetRec.raw);
      expect(
        await guards.getSubmissionOutcomeRecord(resetRec.receipt.id),
      ).toEqual(resetRec.receipt);
      expect(parseSpy).toHaveBeenCalledTimes(2);
    } finally {
      parseSpy.mockRestore();
      store.close();
    }
  });

  test("rewrites only the rows a change touched", async () => {
    const file = storeFile(directories, "nestor-authority-row-diff-");
    const fixture = createAuthorityFixture("row_diff", "confirm_before_submit");
    await persistAuthorityFixture(file.open(), fixture);

    // The key columns are written only with their row, from its value.
    // Poisoning them on rows the change must not touch shows any rewrite.
    file.store.db
      .prepare("UPDATE send_preflights SET idempotency_key = ? WHERE id = ?")
      .run("poisoned", fixture.preflight.id);
    file.store.db
      .prepare("UPDATE send_authorities SET status = ? WHERE id = ?")
      .run("poisoned", fixture.envelope.id);

    const repository = file.open();
    expect(await repository.expireSubmissionExecutionGrants(verifiedAt)).toBe(
      0,
    );
    expect(await repository.expireSubmissionExecutionGrants(expiry)).toBe(1);
    const column = (sql: string, id: string) =>
      Object.values(file.store.db.prepare(sql).get(id) ?? {})[0];
    expect(
      column(
        "SELECT idempotency_key FROM send_preflights WHERE id = ?",
        fixture.preflight.id,
      ),
    ).toBe("poisoned");
    expect(
      column(
        "SELECT status FROM send_authorities WHERE id = ?",
        fixture.envelope.id,
      ),
    ).toBe("poisoned");
    expect(await repository.listSubmissionExecutionGrants()).toEqual([
      expect.objectContaining({ id: fixture.grant?.id, status: "expired" }),
    ]);
    file.close();
  });

  test("stops on a damaged record instead of reading past it", async () => {
    const file = storeFile(directories, "nestor-authority-damaged-");
    const fixture = createAuthorityFixture("damaged", "confirm_before_submit");
    await persistAuthorityFixture(file.open(), fixture);
    file.store.db
      .prepare("UPDATE send_authorities SET value = ? WHERE id = ?")
      .run(
        JSON.stringify({ ...fixture.envelope, allowedOrigins: "everywhere" }),
        fixture.envelope.id,
      );
    await expect(
      file.open().listApplicationAuthorityEnvelopes(),
    ).rejects.toThrow();
    file.close();
  });

  test("a reset clears every send record", async () => {
    const file = storeFile(directories, "nestor-authority-reset-");
    const repository = file.open();
    await persistAuthorityFixture(
      repository,
      createAuthorityFixture("reset_lifecycle", "confirm_before_submit"),
    );
    resetJobStore(file.store);
    expect(await repository.listApplicationAuthorityEnvelopes()).toEqual([]);
    expect(await repository.listSubmissionPreflightRecords()).toEqual([]);
    expect(await repository.listSubmissionExecutionGrants()).toEqual([]);
    expect(await repository.listSubmissionIdempotencyRecords()).toEqual([]);
    file.close();
  });

  test("atomically rotates authority and revokes available children", async () => {
    await exerciseAuthorityReplacement(memoryGuards());
  });

  test("keeps one active authority after a rotation across a restart", async () => {
    const file = storeFile(directories, "nestor-authority-replace-");
    const activeId = await exerciseAuthorityReplacement(file.open());
    const repository = file.open();
    const active = await repository.listApplicationAuthorityEnvelopes({
      status: "active",
    });
    expect(active).toHaveLength(1);
    expect(active[0]?.id).toBe(activeId);
    expect(
      await repository.getApplicationAuthorityEnvelope("authority_replace"),
    ).toMatchObject({ status: "revoked", revision: 2, revokedAt: later });
    expect(
      await repository.getSubmissionExecutionGrant("grant_replace"),
    ).toMatchObject({ status: "revoked", revokedAt: later });
    expect(
      await repository.getSubmissionIdempotencyRecord("submit_once_replace"),
    ).toMatchObject({ status: "revoked", revision: 2, revokedAt: later });
    expect(
      await repository.getApplicationAuthorityEnvelope(
        "authority_replace_concurrent_b",
      ),
    ).toBeNull();
    file.close();
  });

  test("closes an armed attempt as uncertain on the next start", async () => {
    const file = storeFile(directories, "nestor-authority-recovery-");
    const fixture = createAuthorityFixture(
      "recovery_missing_result",
      "confirm_before_submit",
    );
    await persistAuthorityFixture(file.open(), fixture);
    await file.open().authorizeAndArmSubmissionAttempt({
      preflight: fixture.preflight,
      expectedIdempotencyRevision: 1,
      mode: "confirm_before_submit",
      marker: fixture.marker,
      executionGrantId: fixture.grant?.id ?? null,
      now: later,
    });

    // The app closed mid-send: the next start can't know what the site got.
    const repository = file.open();
    await expect(
      repository.recoverArmedSubmissionAttempts({ now: later }),
    ).resolves.toHaveLength(1);
    expect(
      await repository.getSubmissionIdempotencyRecord(
        fixture.preflight.idempotencyKey,
      ),
    ).toMatchObject({ status: "outcome_uncertain", revision: 3 });
    expect(await repository.listSubmissionOutcomeRecords()).toMatchObject([
      { outcome: "outcome_uncertain" },
    ]);
    await expect(
      repository.recoverArmedSubmissionAttempts({ now: verifiedAt }),
    ).resolves.toEqual([]);
    file.close();
  });

  test("commits a guarded outcome once", async () => {
    const repository = memoryGuards();
    const fixture = createAuthorityFixture(
      "store_owned",
      "confirm_before_submit",
    );
    await persistAuthorityFixture(repository, fixture);
    await repository.authorizeAndArmSubmissionAttempt({
      preflight: fixture.preflight,
      expectedIdempotencyRevision: 1,
      mode: "confirm_before_submit",
      marker: fixture.marker,
      executionGrantId: fixture.grant!.id,
      now: later,
    });
    const outcome = createOperatorResolution(fixture.preflight, "submitted");
    expect(
      await repository.commitSubmissionOutcome({
        outcome: { ...outcome, resultId: "another_attempt" },
        expectedIdempotencyRevision: 2,
      }),
    ).toMatchObject({ status: "blocked" });
    expect(
      await repository.commitSubmissionOutcome({
        outcome,
        expectedIdempotencyRevision: 1,
      }),
    ).toMatchObject({ status: "stale" });
    expect(
      await repository.commitSubmissionOutcome({
        outcome,
        expectedIdempotencyRevision: 2,
      }),
    ).toMatchObject({
      status: "recorded",
      idempotency: { status: "resolved", outcome: "submitted" },
    });
    expect(
      await repository.commitSubmissionOutcome({
        outcome,
        expectedIdempotencyRevision: 2,
      }),
    ).toMatchObject({ status: "duplicate" });
    expect(await repository.getSubmissionOutcomeRecord(outcome.id)).toEqual(
      outcome,
    );
  });

  test("refreshes both warm posting indexes when a guard records and revises a send", async () => {
    const store = openJobStore(":memory:");
    try {
      // No application row or tracker write can mask a stale ledger cache.
      store
        .sql(
          `INSERT INTO jobs (id, stage, stage_at, title, company, location, found_at, seen_at, source_label, url)
         VALUES (42, 'shortlisted', 100, 'Engineer', 'Replica', 'Remote', 1, 1, 'Board', 'https://board.test/jobs/42')`,
        )
        .run();
      const repository = createSendGuards(store);
      const fixture = createAuthorityFixture(
        "ledger",
        "confirm_before_submit",
        {
          envelope: { scope: { campaignId: null, jobIds: ["42"] } },
          preflight: { jobId: "42" },
        },
      );
      await persistAuthorityFixture(repository, fixture);
      expect(
        await repository.authorizeAndArmSubmissionAttempt({
          preflight: fixture.preflight,
          expectedIdempotencyRevision: 1,
          mode: "confirm_before_submit",
          marker: fixture.marker,
          executionGrantId: fixture.grant!.id,
          now: later,
        }),
      ).toMatchObject({ status: "armed" });

      const outcome = createOperatorResolution(fixture.preflight, "submitted");
      const destination = outcome.evidence[0]!.destination;
      destination.safePath = "/acme/jobs/4200";
      const url = destination.origin + destination.safePath;
      const key = normalizeUrl(url);
      const checkPosting = (sent: boolean) => {
        expect(sentPages(store.sql, 42).has(key)).toBe(sent);
        expect([...(sentJobIdsForUrl(store.sql, key) ?? [])]).toEqual(
          sent ? [42] : [],
        );
        expect(
          readSameUrlSendLedgerMatches(store, { urls: [url] }).map(
            ({ jobId, state }) => ({ jobId, state }),
          ),
        ).toEqual(sent ? [{ jobId: 42, state: "submitted" }] : []);
      };
      checkPosting(false);
      expect(
        await repository.commitSubmissionOutcome({
          outcome,
          expectedIdempotencyRevision: 2,
        }),
      ).toMatchObject({ status: "recorded" });
      checkPosting(true);
      expect(
        await repository.resolveSubmissionOutcome({
          expectedOutcomeId: outcome.id,
          expectedIdempotencyRevision: 3,
          outcome: createOperatorResolution(fixture.preflight, "not_submitted"),
          revisedAt: "2026-08-27T10:20:00.000Z",
        }),
      ).toMatchObject({ status: "recorded" });
      checkPosting(false);
    } finally {
      store.close();
    }
  });

  test("rejects duplicate send scope keys on writes and finds legacy duplicates outside the requested scope", async () => {
    const file = storeFile(directories, "nestor-guard-duplicates-");
    try {
      const guards = file.open();
      const fixture = createAuthorityFixture(
        "duplicate",
        "confirm_before_submit",
      );
      await persistAuthorityFixture(guards, fixture);
      const { preflight, marker } = fixture;
      const armed = await guards.authorizeAndArmSubmissionAttempt({
        preflight,
        expectedIdempotencyRevision: 1,
        mode: "confirm_before_submit",
        marker,
        executionGrantId: fixture.grant!.id,
        now: later,
      });
      expect(armed.status).toBe("armed");
      const { db, sql } = file.store;
      const key = String(sql("SELECT value FROM send_keys").get()!.value);
      const duplicateStatus = key.replace(
        '"status":"armed"',
        '"status":"available","status":"armed"',
      );
      const receipt = createOperatorResolution(preflight, "submitted");
      const duplicateKey = JSON.stringify(receipt).replace(
        '"idempotencyKey":',
        '"idempotencyKey":"other","idempotencyKey":',
      );
      const update = () =>
        sql("UPDATE send_keys SET value=?").run(duplicateStatus);
      const insert = () =>
        sql("INSERT INTO send_outcomes VALUES (?,?,?)").run(
          receipt.id,
          receipt.jobId,
          duplicateKey,
        );
      expect(update).toThrow(/Duplicate send scope key/);
      expect(insert).toThrow(/Duplicate send scope key/);

      // Simulate a database from before the new triggers and exception indexes.
      db.exec(`
        DROP TRIGGER send_keys_scope_update;
        DROP TRIGGER send_outcomes_scope_insert;
        DROP INDEX send_keys_malformed_v2;
        DROP INDEX send_outcomes_malformed_v2;
        CREATE INDEX send_keys_malformed ON send_keys(id) WHERE NOT json_valid(value);
      `);
      update();
      insert();
      const reopened = file.open();
      await expect(
        reopened.recoverArmedSubmissionAttempts({ now: later }),
      ).rejects.toThrow(/ambiguous scope/);
      await expect(
        reopened.getSubmissionIdempotencyRecord("unrelated"),
      ).rejects.toThrow(/ambiguous scope/);
      await expect(
        reopened.listSubmissionOutcomeRecords({
          idempotencyKey: receipt.idempotencyKey,
        }),
      ).rejects.toThrow(/ambiguous scope/);
      await expect(reopened.listSubmissionOutcomeRecords()).rejects.toThrow(
        /ambiguous scope/,
      );
    } finally {
      file.close();
    }
  });

  test.each(["{", "null"])(
    "fails closed on unscopable guard records (%s) after upgrade",
    async (value) => {
      const file = storeFile(directories, "nestor-guard-upgrade-");
      try {
        file.open();
        const { db, sql } = file.store;
        db.exec(`
          DROP INDEX send_grants_active;
          DROP INDEX send_keys_armed;
          DROP INDEX send_outcomes_by_idem;
          DROP INDEX send_grants_malformed_v2;
          DROP INDEX send_keys_malformed_v2;
          DROP INDEX send_outcomes_malformed_v2;
        `);
        sql("INSERT INTO send_grants VALUES ('bad','pf','key',?)").run(value);
        sql("INSERT INTO send_keys VALUES ('bad','key','pf',?)").run(value);
        sql("INSERT INTO send_outcomes VALUES ('bad','42',?)").run(value);

        const guards = file.open();
        await expect(
          guards.expireSubmissionExecutionGrants(expiry),
        ).rejects.toThrow();
        await expect(
          guards.recoverArmedSubmissionAttempts({ now: later }),
        ).rejects.toThrow();
        await expect(
          guards.listSubmissionOutcomeRecords({ idempotencyKey: "other" }),
        ).rejects.toThrow();
        await expect(
          guards.getSubmissionIdempotencyRecord("other"),
        ).rejects.toThrow();
      } finally {
        file.close();
      }
    },
  );

  test("validates only matching rows for scoped reads, mutations, expiry, and recovery at scale", async () => {
    const store = openJobStore(":memory:");
    const repository = createSendGuards(store);
    const total = 400;
    const fixtures = Array.from({ length: total }, (_, i) => {
      const fixture = createAuthorityFixture(
        `scale_${i}`,
        "confirm_before_submit",
      );
      const receipt = createOperatorResolution(fixture.preflight, "submitted");
      const grant = SubmissionExecutionGrantSchema.parse({
        ...fixture.grant!,
        status: "revoked",
        revokedAt: verifiedAt,
      });
      const key = SubmissionIdempotencyRecordSchema.parse({
        ...fixture.marker,
        status: "resolved",
        revision: 3,
        createdAt: at,
        updatedAt: verifiedAt,
        outcomeId: receipt.id,
        outcome: "submitted",
        revokedAt: null,
      });
      return { fixture, grant, key, receipt };
    });
    store.transaction(() => {
      for (const { fixture, grant, key, receipt } of fixtures) {
        store
          .sql("INSERT INTO send_preflights VALUES (?,?,?)")
          .run(
            fixture.preflight.id,
            fixture.preflight.idempotencyKey,
            JSON.stringify(fixture.preflight),
          );
        store
          .sql("INSERT INTO send_grants VALUES (?,?,?,?)")
          .run(
            grant.id,
            grant.preflightId,
            grant.idempotencyKey,
            JSON.stringify(grant),
          );
        store
          .sql("INSERT INTO send_keys VALUES (?,?,?,?)")
          .run(
            key.id,
            key.idempotencyKey,
            key.preflightId,
            JSON.stringify(key),
          );
        store
          .sql("INSERT INTO send_markers VALUES (?,?,?,?)")
          .run(
            fixture.marker.id,
            fixture.marker.idempotencyKey,
            fixture.marker.preflightId,
            JSON.stringify(fixture.marker),
          );
        store
          .sql("INSERT INTO send_outcomes VALUES (?,?,?)")
          .run(receipt.id, receipt.jobId, JSON.stringify(receipt));
      }
    });

    const fresh = createAuthorityFixture("scale_new", "confirm_before_submit");
    const freshOutcome = createOperatorResolution(fresh.preflight, "submitted");

    const reads = vi.spyOn(StatementSync.prototype, "all");
    const preflightSpy = vi.spyOn(SubmissionPreflightRecordSchema, "parse");
    const grantSpy = vi.spyOn(SubmissionExecutionGrantSchema, "parse");
    const keySpy = vi.spyOn(SubmissionIdempotencyRecordSchema, "parse");
    const markerSpy = vi.spyOn(SubmissionArmedMarkerSchema, "parse");
    const outcomeSpy = vi.spyOn(SubmissionOutcomeRecordSchema, "parse");
    try {
      // Indexed reads touch only the matching row (1 parse each, not 400).
      expect(
        await repository.getSubmissionExecutionGrant(fixtures[123]!.grant.id),
      ).toEqual(fixtures[123]!.grant);
      expect(
        await repository.listSubmissionExecutionGrants({
          preflightId: fixtures[123]!.grant.preflightId,
        }),
      ).toEqual([fixtures[123]!.grant]);
      expect(
        await repository.listSubmissionArmedMarkers({
          idempotencyKey: fixtures[123]!.fixture.marker.idempotencyKey,
        }),
      ).toEqual([fixtures[123]!.fixture.marker]);
      expect(
        await repository.listSubmissionOutcomeRecords({
          idempotencyKey: fixtures[123]!.receipt.idempotencyKey,
        }),
      ).toEqual([fixtures[123]!.receipt]);

      expect(grantSpy).toHaveBeenCalledTimes(1);
      expect(markerSpy).toHaveBeenCalledTimes(1);
      expect(outcomeSpy).toHaveBeenCalledTimes(1);
      expect(
        await repository.getSubmissionPreflightRecord(
          fixtures[123]!.fixture.preflight.id,
        ),
      ).toEqual(fixtures[123]!.fixture.preflight);
      expect(
        await repository.getSubmissionIdempotencyRecord(
          fixtures[123]!.key.idempotencyKey,
        ),
      ).toEqual(fixtures[123]!.key);
      expect(preflightSpy).toHaveBeenCalledTimes(1);
      expect(keySpy).toHaveBeenCalledTimes(1);

      // Startup recovery & grant expiry with zero armed/active rows load 0 rows.
      expect(
        await repository.recoverArmedSubmissionAttempts({ now: verifiedAt }),
      ).toEqual([]);
      expect(await repository.expireSubmissionExecutionGrants(expiry)).toBe(0);

      // Full hot-path submission lifecycle touches O(1) rows, not O(total).
      expect(
        await repository.commitSubmissionPreflight(fresh.preflight),
      ).toMatchObject({ status: "created" });
      expect(
        await repository.commitSubmissionExecutionGrant(fresh.grant!),
      ).toMatchObject({ status: "created" });
      expect(
        await repository.authorizeAndArmSubmissionAttempt({
          preflight: fresh.preflight,
          expectedIdempotencyRevision: 1,
          mode: "confirm_before_submit",
          marker: fresh.marker,
          executionGrantId: fresh.grant!.id,
          now: later,
        }),
      ).toMatchObject({ status: "armed" });
      expect(
        await repository.commitSubmissionOutcome({
          outcome: freshOutcome,
          expectedIdempotencyRevision: 2,
        }),
      ).toMatchObject({ status: "recorded" });
      expect(
        await repository.revokeSubmissionExecutionGrant({
          id: fresh.grant!.id,
          revokedAt: verifiedAt,
        }),
      ).toMatchObject({ status: "revoked" });

      // Every schema parse count must be tiny O(1), far below 400.
      expect(preflightSpy.mock.calls.length).toBeLessThan(15);
      expect(grantSpy.mock.calls.length).toBeLessThan(15);
      expect(keySpy.mock.calls.length).toBeLessThan(15);
      expect(markerSpy.mock.calls.length).toBeLessThan(15);
      expect(outcomeSpy.mock.calls.length).toBeLessThan(15);

      // Explain the actual scoped queries, including their exception indexes.
      const queries = reads.mock.contexts.map(
        (stmt) => (stmt as StatementSync).sourceSQL,
      );
      for (const [table, predicate, index] of [
        ["send_grants", "= 'active'", "send_grants_active"],
        ["send_keys", "= 'armed'", "send_keys_armed"],
        [
          "send_outcomes",
          "json_extract(value, '$.idempotencyKey') END = ?",
          "send_outcomes_by_idem",
        ],
      ] as const) {
        const query = queries.find(
          (text) =>
            text.includes(`FROM ${table} WHERE`) && text.includes(predicate),
        );
        expect(query).toBeDefined();
        const plan = store
          .sql(`EXPLAIN QUERY PLAN ${query}`)
          .all()
          .map((row) => row.detail)
          .join(" | ");
        expect(plan).toContain(`USING INDEX ${index}`);
        expect(plan).toContain(`USING INDEX ${table}_malformed_v2`);
      }
    } finally {
      reads.mockRestore();
      preflightSpy.mockRestore();
      grantSpy.mockRestore();
      keySpy.mockRestore();
      markerSpy.mockRestore();
      outcomeSpy.mockRestore();
      store.close();
    }
  });
});
