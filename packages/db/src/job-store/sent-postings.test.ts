import { createHash } from "node:crypto";
import {
  ApplicationAuthorityEnvelopeSchema,
  SubmissionArmedMarkerSchema,
  SubmissionExecutionGrantSchema,
  SubmissionOutcomeRecordSchema,
  SubmissionPreflightRecordSchema,
  serializeApplicationAuthorityDecisionPolicyForDigest,
  type ApplicationAttestationKind,
  type FoundJob,
} from "@nestor/contracts";
import { afterEach, expect, it } from "vitest";

import { createApplicationStore } from "./applications";
import { findSentJobsByRecordedUrl } from "./found-jobs";
import {
  approveOriginalResumesForTests,
  openJobStore,
  type JobStore,
} from "./job-store";
import { mergeSamePostings } from "./same-postings";
import { createSendGuards } from "./send-guards";
import {
  effectiveLedgerOutcomes,
  effectiveSubmittedLedgerOutcomes,
  sentPages,
} from "./sent-postings";

function posting(overrides: Partial<FoundJob>): FoundJob {
  return {
    title: "Senior Product Engineer (TS/NodeJS/Vue)",
    company: "n8n",
    location: "Europe",
    workModes: ["remote"],
    url: "https://www.nomads.test/jobs/senior-product-engineer-n8n-1950011",
    applyUrl: null,
    sourceId: "nomads",
    sourceLabel: "Nomads",
    sourceJobId: null,
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: "Build the workflow editor.",
    facts: { fullListingRead: true },
    ...overrides,
  };
}

const stores: JobStore[] = [];
function open(): JobStore {
  const store = openJobStore(":memory:");
  stores.push(store);
  return store;
}
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

/** Applies to a saved job and records the send the way a real one is stored. */
function sent(store: JobStore, id: number, form: string): number {
  approveOriginalResumesForTests(store, [id]);
  const applications = createApplicationStore(store);
  applications.applyJobs({ selection: { ids: [id] } });
  const application = applications.forJobs([id])[0]!;
  const url = new URL(form);
  store
    .sql(
      `UPDATE applications SET state='submitted', submitted_at=1, submission_outcome_json=? WHERE id=?`,
    )
    .run(
      JSON.stringify({
        outcome: "submitted",
        evidence: [
          {
            kind: "employer_site_state",
            destination: { origin: url.origin, safePath: url.pathname },
          },
        ],
      }),
      application.id,
    );
  store
    .sql(
      `INSERT INTO application_details (application_id, attempt, resume_artifact_json, execution_json, profile_digest)
       VALUES (?, 1, '{}', ?, 'digest')
       ON CONFLICT (application_id) DO UPDATE SET execution_json = excluded.execution_json`,
    )
    .run(
      application.id,
      JSON.stringify({ stepReceipts: [{ kind: "final", url: form }] }),
    );
  return application.id;
}

it("joins a board's second listing to the applied posting once its redirect is followed to the employer", () => {
  const store = open();
  // The listing that was applied to stored no apply link; the model went from
  // it to the employer's posting and sent the form there.
  const [applied] = store.saveFoundJobs({
    searchId: "s1",
    jobs: [posting({})],
  }).added;
  sent(
    store,
    applied!,
    "https://jobs.ashby.test/n8n/896c58a8-0388/application",
  );
  // The board relisted the posting; its only apply link is its own redirect.
  const relisted = posting({
    url: "https://www.nomads.test/jobs/senior-product-engineer-n8n-2033454",
    location: "Germany; Spain",
    applyUrl: "https://www.nomads.test/job/go/2033454/",
  });
  const [second] = store.saveFoundJobs({
    searchId: "s2",
    jobs: [relisted],
  }).added;
  expect(second).not.toBe(applied);

  // The next read followed the redirect to the employer's posting.
  const read = store.saveFoundJobs({
    searchId: "s3",
    jobs: [
      {
        ...relisted,
        applyUrl: "https://jobs.ashby.test/n8n/896c58a8-0388",
        facts: {
          fullListingRead: true,
          applyLinkFollowedUrl: relisted.applyUrl,
        },
      },
    ],
  });
  expect(read.ids).toEqual([applied]);
  expect(store.getJob(second!)).toBeNull();
  const job = store.getJob(applied!)!;
  expect(job.sightings.map((sighting) => sighting.url).sort()).toEqual(
    [posting({}).url, relisted.url].sort(),
  );
  // The applied job keeps what it was applied to, and now links the
  // employer's posting rather than the board's redirect.
  expect(job).toMatchObject({
    stage: "applied",
    location: "Europe",
    applyUrl: "https://jobs.ashby.test/n8n/896c58a8-0388",
  });
  // A later listing that leads to the same employer posting joins it directly.
  expect(
    store.saveFoundJobs({
      searchId: "s4",
      jobs: [
        posting({
          url: "https://remote.test/jobs/n8n-senior-product-engineer",
          sourceId: "remote",
          applyUrl: "https://jobs.ashby.test/n8n/896c58a8-0388?src=remote",
        }),
      ],
    }).ids,
  ).toEqual([applied]);
});

it("keeps another employer's posting apart even when its form sits under the same board", () => {
  const store = open();
  const [applied] = store.saveFoundJobs({
    searchId: "s1",
    jobs: [posting({})],
  }).added;
  sent(
    store,
    applied!,
    "https://jobs.ashby.test/n8n/896c58a8-0388/application",
  );
  const other = store.saveFoundJobs({
    searchId: "s2",
    jobs: [
      posting({
        title: "Staff Engineer",
        url: "https://www.nomads.test/jobs/staff-engineer-n8n-2040000",
        applyUrl: "https://jobs.ashby.test/n8n/1111-2222",
      }),
    ],
  });
  expect(other.added).toHaveLength(1);
});

it("keeps an applied job's employer and role when another listing joined to it is read, and takes them from its own listing", () => {
  const store = open();
  const own = posting({
    title: "Software Engineer, Operations Research",
    company: "CircuitHub",
    location: "Remote",
    url: "https://www.arbeit.test/jobs/companies/circuithub/remote-software-engineer-operations-research-57308",
    sourceId: "arbeit",
    applyUrl: "https://jobs.ashby.test/circuithub/05338831",
  });
  const [applied] = store.saveFoundJobs({
    searchId: "s1",
    jobs: [own],
  }).added;
  sent(
    store,
    applied!,
    "https://jobs.ashby.test/circuithub/05338831/application",
  );

  // Another listing that leads to the same employer form is read in full.
  const elsewhere = posting({
    title: "Software Engineer (Operations Research)",
    company: "Circuithub Ltd",
    location: "Cambridge, UK",
    url: "https://jobs.elsewhere.test/circuithub-operations-research",
    sourceId: "elsewhere",
    applyUrl: "https://jobs.ashby.test/circuithub/05338831",
    description: "Another board's copy.",
  });
  expect(
    store.saveFoundJobs({ searchId: "s2", jobs: [elsewhere] }).ids,
  ).toEqual([applied]);
  expect(store.getJob(applied!)).toMatchObject({
    title: own.title,
    company: own.company,
    location: own.location,
  });
  expect(store.getJob(applied!)?.description).toBe(own.description);

  // Facts a mistaken join once wrote over it come back from its own listing.
  store
    .sql(
      "UPDATE jobs SET title='Tech Lead (m/f/d)', company='Superchat' WHERE id=?",
    )
    .run(applied!);
  store.saveFoundJobs({ searchId: "s3", jobs: [own] });
  expect(store.getJob(applied!)).toMatchObject({
    title: own.title,
    company: own.company,
  });
});

async function commitGuardedSubmittedAndRevise(input: {
  store: JobStore;
  jobId: number;
  allowedJobIds?: number[];
  applicationId: number;
  keySuffix: string;
  destinationUrl: string;
  reviseTo?: "not_submitted" | "outcome_uncertain";
}) {
  const guards = createSendGuards(input.store);
  const at = "2026-12-01T10:00:00.000Z";
  const armedAt = "2026-12-01T10:01:00.000Z";
  const revisedAt = "2026-12-01T10:05:00.000Z";
  const expiry = "2026-12-01T12:00:00.000Z";
  const digest = "a".repeat(64);
  const url = new URL(input.destinationUrl);
  const rules = {
    version: 1 as const,
    answerPolicy: {
      approvedAnswerSnapshot: { revision: 1, digest },
      unknownRequiredQuestion: "pause_for_user" as const,
      unknownEligibility: "pause_for_user" as const,
      unknownLegalRequirement: "pause_for_user" as const,
      preApprovedAttestationKinds: [] as ApplicationAttestationKind[],
      salaryDisclosure: "pause_for_user" as const,
    },
    stopConditions: {
      unavailableCredentials: "pause_for_user" as const,
      loginRequired: "pause_for_user" as const,
      mfaRequired: "pause_for_user" as const,
      captcha: "pause_for_user" as const,
      antiBot: "pause_for_user" as const,
      accountCreation: "pause_for_user" as const,
      staleObservation: "pause_for_user" as const,
      ambiguousFinalControl: "pause_for_user" as const,
      originDrift: "pause_for_user" as const,
      outcomeUncertain: "stop_no_retry" as const,
    },
  } as const;
  const decisionPolicy = {
    ...rules,
    revision: 1,
    digest: createHash("sha256")
      .update(
        serializeApplicationAuthorityDecisionPolicyForDigest(rules),
        "utf8",
      )
      .digest("hex"),
  };

  let envelope = (
    await guards.listApplicationAuthorityEnvelopes({ status: "active" })
  )[0];
  if (!envelope) {
    const committed = await guards.commitApplicationAuthorityEnvelope({
      expectedRevision: null,
      envelope: ApplicationAuthorityEnvelopeSchema.parse({
        id: "authority_sent_postings",
        mode: "confirm_before_submit",
        status: "active",
        revision: 1,
        scope: {
          campaignId: null,
          jobIds: (input.allowedJobIds ?? [input.jobId]).map(String),
        },
        maxApplicationsPerRun: 5,
        intermediateMutationsAuthorized: false,
        accountCreationAuthorized: false,
        allowedResumeSha256: [digest],
        allowedOrigins: [url.origin],
        createdAt: at,
        expiresAt: expiry,
        revokedAt: null,
        decisionPolicy,
      }),
    });
    if (committed.status !== "applied") {
      throw new Error(`Expected applied envelope, got ${committed.status}`);
    }
    envelope = committed.envelope;
  }

  const preflight = SubmissionPreflightRecordSchema.parse({
    id: `pf_${input.keySuffix}`,
    idempotencyKey: `idem_${input.keySuffix}`,
    runId: `run_${input.keySuffix}`,
    jobId: String(input.jobId),
    resultId: `application_${input.applicationId}_attempt_1`,
    applicationRecordId: `application_${input.applicationId}`,
    campaignId: null,
    origin: url.origin,
    authorityEnvelopeId: envelope.id,
    authorityRevision: envelope.revision,
    decisionPolicy: {
      version: decisionPolicy.version,
      revision: decisionPolicy.revision,
      digest: decisionPolicy.digest,
    },
    formObservation: { id: `obs_${input.keySuffix}`, revision: 1, digest },
    resumeSha256: digest,
    answers: { revision: 1, digest },
    finalControl: { signature: digest, ref: `btn_${input.keySuffix}` },
    remainingRunCapacityBefore: 5,
    createdAt: at,
  });

  const committedPreflight = await guards.commitSubmissionPreflight(preflight);
  expect(committedPreflight.status).toBe("created");

  const grant = SubmissionExecutionGrantSchema.parse({
    id: `grant_${input.keySuffix}`,
    preflightId: preflight.id,
    idempotencyKey: preflight.idempotencyKey,
    authorityEnvelopeId: preflight.authorityEnvelopeId,
    authorityRevision: preflight.authorityRevision,
    runId: preflight.runId,
    jobId: preflight.jobId,
    resultId: preflight.resultId,
    applicationRecordId: preflight.applicationRecordId,
    mode: "confirm_before_submit",
    status: "active",
    grantedBy: "user",
    grantedAt: at,
    expiresAt: expiry,
    consumedAt: null,
    revokedAt: null,
  });
  const committedGrant = await guards.commitSubmissionExecutionGrant(grant);
  expect(committedGrant.status).toBe("created");

  const armed = await guards.authorizeAndArmSubmissionAttempt({
    preflight,
    expectedIdempotencyRevision: 1,
    mode: "confirm_before_submit",
    executionGrantId: grant.id,
    now: armedAt,
    marker: SubmissionArmedMarkerSchema.parse({
      id: `marker_${input.keySuffix}`,
      idempotencyKey: preflight.idempotencyKey,
      preflightId: preflight.id,
      authorityEnvelopeId: preflight.authorityEnvelopeId,
      authorityRevision: preflight.authorityRevision,
      runId: preflight.runId,
      jobId: preflight.jobId,
      resultId: preflight.resultId,
      applicationRecordId: preflight.applicationRecordId,
      armedAt,
    }),
  });
  expect(armed.status).toBe("armed");

  const submitted = SubmissionOutcomeRecordSchema.parse({
    id: `out_submitted_${input.keySuffix}`,
    preflightId: preflight.id,
    idempotencyKey: preflight.idempotencyKey,
    authorityEnvelopeId: preflight.authorityEnvelopeId,
    authorityRevision: preflight.authorityRevision,
    runId: preflight.runId,
    jobId: preflight.jobId,
    resultId: preflight.resultId,
    applicationRecordId: preflight.applicationRecordId,
    outcome: "submitted",
    attemptedAt: armedAt,
    verifiedAt: armedAt,
    evidence: [
      {
        id: `ev_submitted_${input.keySuffix}`,
        kind: "employer_site_state",
        observedAt: armedAt,
        destination: { origin: url.origin, safePath: url.pathname },
        artifactRefId: null,
        summary: "Application submitted.",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
  const committedOutcome = await guards.commitSubmissionOutcome({
    expectedIdempotencyRevision: 2,
    outcome: submitted,
  });
  expect(committedOutcome.status).toBe("recorded");

  if (!input.reviseTo) {
    return { submittedId: submitted.id, revisedId: null };
  }

  const revised = SubmissionOutcomeRecordSchema.parse({
    ...submitted,
    id: `out_${input.reviseTo}_${input.keySuffix}`,
    outcome: input.reviseTo,
    verifiedAt: input.reviseTo === "not_submitted" ? revisedAt : null,
    evidence: [
      {
        id: `ev_${input.reviseTo}_${input.keySuffix}`,
        kind: "operator_confirmation",
        observedAt: revisedAt,
        destination: { origin: url.origin, safePath: url.pathname },
        artifactRefId: null,
        summary:
          input.reviseTo === "not_submitted"
            ? "Confirmed not submitted."
            : "Outcome revised back to uncertain.",
      },
    ],
    retry:
      input.reviseTo === "not_submitted"
        ? { eligible: false, blockReason: "policy_decision" }
        : { eligible: false, blockReason: "outcome_uncertain" },
  });
  const resolution = await guards.resolveSubmissionOutcome({
    expectedOutcomeId: submitted.id,
    expectedIdempotencyRevision: 3,
    revisedAt,
    outcome: revised,
  });
  expect(resolution.status).toBe("recorded");
  return { submittedId: submitted.id, revisedId: revised.id };
}

it("sentPages and effectiveSubmittedLedgerOutcomes exclude submitted->not_submitted and submitted->outcome_uncertain revisions while preserving distinct confirmed keys", async () => {
  const store = open();
  const [jobNotSubmitted, jobUncertain, jobMixed] = store.saveFoundJobs({
    searchId: "s1",
    jobs: [
      posting({
        url: "https://www.nomads.test/jobs/rev-not-submitted",
        title: "Staff Backend Engineer",
        company: "RevCo",
      }),
      posting({
        url: "https://www.nomads.test/jobs/rev-uncertain",
        title: "Staff Frontend Engineer",
        company: "UncertainCo",
      }),
      posting({
        url: "https://www.nomads.test/jobs/rev-mixed",
        title: "Staff Platform Engineer",
        company: "MixedCo",
      }),
    ],
  }).added as [number, number, number];

  // 1. submitted -> not_submitted via resolveSubmissionOutcome
  await commitGuardedSubmittedAndRevise({
    store,
    jobId: jobNotSubmitted,
    allowedJobIds: [jobNotSubmitted, jobUncertain, jobMixed],
    applicationId: 101,
    keySuffix: "ns1",
    destinationUrl: "https://jobs.ashby.test/revco/role-ns1/application",
    reviseTo: "not_submitted",
  });
  expect(effectiveSubmittedLedgerOutcomes(store.sql, jobNotSubmitted)).toEqual(
    [],
  );
  expect(sentPages(store.sql, jobNotSubmitted).size).toBe(0);
  expect(effectiveLedgerOutcomes(store.sql, jobNotSubmitted)).toMatchObject([
    { id: "out_not_submitted_ns1", outcome: "not_submitted" },
  ]);

  // 2. submitted -> outcome_uncertain via resolveSubmissionOutcome
  await commitGuardedSubmittedAndRevise({
    store,
    jobId: jobUncertain,
    applicationId: 102,
    keySuffix: "unc1",
    destinationUrl: "https://jobs.ashby.test/uncertainco/role-unc1/application",
    reviseTo: "outcome_uncertain",
  });
  expect(effectiveSubmittedLedgerOutcomes(store.sql, jobUncertain)).toEqual([]);
  expect(sentPages(store.sql, jobUncertain).size).toBe(0);
  expect(effectiveLedgerOutcomes(store.sql, jobUncertain)).toMatchObject([
    { id: "out_outcome_uncertain_unc1", outcome: "outcome_uncertain" },
  ]);

  // 3. Same job has one revised-away key AND one distinct confirmed submitted key
  await commitGuardedSubmittedAndRevise({
    store,
    jobId: jobMixed,
    applicationId: 103,
    keySuffix: "mix_rev",
    destinationUrl: "https://jobs.ashby.test/mixedco/revised-away/application",
    reviseTo: "not_submitted",
  });
  await commitGuardedSubmittedAndRevise({
    store,
    jobId: jobMixed,
    applicationId: 103,
    keySuffix: "mix_ok",
    destinationUrl:
      "https://jobs.ashby.test/mixedco/confirmed-role/application",
  });
  expect(
    effectiveSubmittedLedgerOutcomes(store.sql, jobMixed).map((row) => row.id),
  ).toEqual(["out_submitted_mix_ok"]);
  expect([...sentPages(store.sql, jobMixed)]).toEqual([
    "jobs.ashby.test/mixedco/confirmed-role/application",
  ]);
});

it("effectiveLedgerOutcomes handles legacy direct-SQL send_outcomes rows without send_keys by latest appended row per key", () => {
  const store = open();
  const [jobId] = store.saveFoundJobs({
    searchId: "s1",
    jobs: [
      posting({
        url: "https://www.nomads.test/jobs/legacy-direct",
        company: "LegacyCo",
      }),
    ],
  }).added as [number];

  store
    .sql(`INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)`)
    .run(
      "legacy_sub_1",
      String(jobId),
      JSON.stringify({
        outcome: "submitted",
        idempotencyKey: "legacy_k1",
        preflightId: "legacy_p1",
        verifiedAt: "2026-12-01T10:00:00.000Z",
        evidence: [
          {
            destination: {
              origin: "https://jobs.ashby.test",
              safePath: "/legacyco/rev-to-uncertain/application",
            },
          },
        ],
      }),
    );
  store
    .sql(`INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)`)
    .run(
      "legacy_unc_1",
      String(jobId),
      JSON.stringify({
        outcome: "outcome_uncertain",
        idempotencyKey: "legacy_k1",
        preflightId: "legacy_p1",
        verifiedAt: null,
        evidence: [
          {
            destination: {
              origin: "https://jobs.ashby.test",
              safePath: "/legacyco/rev-to-uncertain/application",
            },
          },
        ],
      }),
    );
  store
    .sql(`INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)`)
    .run(
      "legacy_sub_2",
      String(jobId),
      JSON.stringify({
        outcome: "submitted",
        idempotencyKey: "legacy_k2",
        preflightId: "legacy_p2",
        verifiedAt: "2026-12-01T10:02:00.000Z",
        evidence: [
          {
            destination: {
              origin: "https://jobs.ashby.test",
              safePath: "/legacyco/still-confirmed/application",
            },
          },
        ],
      }),
    );

  expect(
    effectiveSubmittedLedgerOutcomes(store.sql, jobId).map((row) => row.id),
  ).toEqual(["legacy_sub_2"]);
  expect([...sentPages(store.sql, jobId)]).toEqual([
    "jobs.ashby.test/legacyco/still-confirmed/application",
  ]);
});

it("mergeSamePostings ignores revised-away send_outcomes while still linking distinct confirmed submitted keys", async () => {
  const store = open();
  const [revisedJob, unrelatedDup, mixedJob, mixedDup] = store.saveFoundJobs({
    searchId: "s1",
    jobs: [
      posting({
        url: "https://www.nomads.test/jobs/same-post-revised-1",
        company: "MergeCo",
        title: "Backend Engineer I",
      }),
      posting({
        url: "https://remote.test/jobs/same-post-revised-2",
        sourceId: "remote",
        company: "MergeCo",
        title: "Backend Engineer II",
        applyUrl: "https://jobs.ashby.test/mergeco/revised-role/application",
      }),
      posting({
        url: "https://www.nomads.test/jobs/same-post-mixed-1",
        company: "KeepCo",
        title: "Platform Engineer I",
      }),
      posting({
        url: "https://remote.test/jobs/same-post-mixed-2",
        sourceId: "remote",
        company: "KeepCo",
        title: "Platform Engineer II",
        applyUrl: "https://jobs.ashby.test/keepco/confirmed-role/application",
      }),
    ],
  }).added as [number, number, number, number];

  await commitGuardedSubmittedAndRevise({
    store,
    jobId: revisedJob,
    allowedJobIds: [revisedJob, mixedJob],
    applicationId: 201,
    keySuffix: "sp_rev",
    destinationUrl: "https://jobs.ashby.test/mergeco/revised-role/application",
    reviseTo: "not_submitted",
  });
  await commitGuardedSubmittedAndRevise({
    store,
    jobId: mixedJob,
    applicationId: 202,
    keySuffix: "sp_mix_rev",
    destinationUrl: "https://jobs.ashby.test/keepco/revised-other/application",
    reviseTo: "outcome_uncertain",
  });
  await commitGuardedSubmittedAndRevise({
    store,
    jobId: mixedJob,
    applicationId: 202,
    keySuffix: "sp_mix_ok",
    destinationUrl: "https://jobs.ashby.test/keepco/confirmed-role/application",
  });

  const report = mergeSamePostings(store.sql);

  // Revised-away job must NOT backfill apply_url or merge with unrelatedDup.
  expect(store.getJob(revisedJob)?.applyUrl).toBeNull();
  expect(store.getJob(unrelatedDup)).not.toBeNull();
  expect(
    report.merged.some(
      (entry) =>
        (entry.kept === revisedJob && entry.merged === unrelatedDup) ||
        (entry.kept === unrelatedDup && entry.merged === revisedJob),
    ),
  ).toBe(false);

  // Mixed job's distinct confirmed key MUST still merge with mixedDup!
  expect(
    report.merged.some(
      (entry) =>
        (entry.kept === mixedJob && entry.merged === mixedDup) ||
        (entry.kept === mixedDup && entry.merged === mixedJob),
    ),
  ).toBe(true);
});

it("handles absent/dangling send_keys.outcomeId, namespaced fallback keys, and canonical job_id matching consistently", () => {
  const store = open();
  const [jobId] = store.saveFoundJobs({
    searchId: null,
    jobs: [
      posting({
        url: "https://www.nomads.test/jobs/edge-case",
        title: "Staff Engineer",
        company: "EdgeCo",
      }),
    ],
  }).added as [number];

  // 1. Matched send_keys row with dangling outcomeId must fall back to latest outcome rather than hiding it.
  store
    .sql(
      `INSERT INTO send_keys (id, idempotency_key, preflight_id, value)
       VALUES (?, ?, ?, ?)`,
    )
    .run(
      "sk_dangling",
      "idem_dangling",
      "pf_dangling",
      JSON.stringify({
        id: "sk_dangling",
        idempotencyKey: "idem_dangling",
        preflightId: "pf_dangling",
        outcomeId: "missing_outcome_id",
        outcome: "submitted",
      }),
    );
  store
    .sql(`INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)`)
    .run(
      "out_dangling_real",
      String(jobId),
      JSON.stringify({
        id: "out_dangling_real",
        idempotencyKey: "idem_dangling",
        preflightId: "pf_dangling",
        outcome: "submitted",
        evidence: [
          {
            destination: {
              origin: "https://jobs.ashby.test",
              safePath: "/edgeco/dangling/application",
            },
          },
        ],
      }),
    );

  // 2. Outcome with preflightId = 'shared_token' must not collide with a separate keyless outcome whose id = 'shared_token'.
  store
    .sql(
      `INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?), (?, ?, ?)`,
    )
    .run(
      "out_with_pf",
      String(jobId),
      JSON.stringify({
        id: "out_with_pf",
        preflightId: "shared_token",
        outcome: "submitted",
        evidence: [
          {
            destination: {
              origin: "https://jobs.ashby.test",
              safePath: "/edgeco/pf-role/application",
            },
          },
        ],
      }),
      "shared_token",
      String(jobId),
      JSON.stringify({
        id: "shared_token",
        outcome: "submitted",
        evidence: [
          {
            destination: {
              origin: "https://jobs.ashby.test",
              safePath: "/edgeco/id-role/application",
            },
          },
        ],
      }),
    );

  // 3. Non-canonical leading-zero job_id ('01' for jobId 1) must not attach via global readers either.
  store
    .sql(`INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)`)
    .run(
      "out_leading_zero",
      `0${jobId}`,
      JSON.stringify({
        id: "out_leading_zero",
        outcome: "submitted",
        evidence: [
          {
            destination: {
              origin: "https://jobs.ashby.test",
              safePath: "/edgeco/leading-zero/application",
            },
          },
        ],
      }),
    );

  const pages = sentPages(store.sql, jobId);
  expect(pages.has("jobs.ashby.test/edgeco/dangling/application")).toBe(true);
  expect(pages.has("jobs.ashby.test/edgeco/pf-role/application")).toBe(true);
  expect(pages.has("jobs.ashby.test/edgeco/id-role/application")).toBe(true);
  expect(pages.has("jobs.ashby.test/edgeco/leading-zero/application")).toBe(
    false,
  );
  expect(
    findSentJobsByRecordedUrl(
      store.sql,
      "jobs.ashby.test/edgeco/leading-zero/application",
      "EdgeCo",
    ),
  ).toEqual([]);
});

it("falls back by latest timestamp (then rowid) on missing/dangling pointers identically across Fit and Apply", () => {
  const store = open();
  const [jobId] = store.saveFoundJobs({
    searchId: null,
    jobs: [
      posting({
        url: "https://www.nomads.test/jobs/timestamp-fallback",
        title: "Staff Engineer",
        company: "TimeCo",
      }),
    ],
  }).added as [number];

  // Dangling send_keys pointer: an earlier-inserted row has a NEWER verifiedAt
  // than a later-inserted row. Both Fit (effectiveLedgerOutcomes) and Apply
  // (selectEffectiveSendOutcomes) must pick the latest-timestamp outcome.
  store
    .sql(
      `INSERT INTO send_keys (id, idempotency_key, preflight_id, value)
       VALUES (?, ?, ?, ?)`,
    )
    .run(
      "sk_ts_dangling",
      "idem_ts",
      "pf_ts",
      JSON.stringify({
        id: "sk_ts_dangling",
        idempotencyKey: "idem_ts",
        preflightId: "pf_ts",
        outcomeId: "missing_id",
        outcome: "submitted",
      }),
    );
  store
    .sql(
      `INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?), (?, ?, ?)`,
    )
    .run(
      "out_a_newer_ts",
      String(jobId),
      JSON.stringify({
        id: "out_a_newer_ts",
        idempotencyKey: "idem_ts",
        preflightId: "pf_ts",
        outcome: "not_submitted",
        attemptedAt: "2026-12-01T10:00:00.000Z",
        verifiedAt: "2026-12-01T10:05:00.000Z",
        evidence: [],
      }),
      "out_z_older_ts",
      String(jobId),
      JSON.stringify({
        id: "out_z_older_ts",
        idempotencyKey: "idem_ts",
        preflightId: "pf_ts",
        outcome: "submitted",
        attemptedAt: "2026-12-01T10:00:00.000Z",
        verifiedAt: "2026-12-01T10:01:00.000Z",
        evidence: [
          {
            destination: {
              origin: "https://jobs.ashby.test",
              safePath: "/timeco/older/application",
            },
          },
        ],
      }),
    );

  const effective = effectiveLedgerOutcomes(store.sql, jobId);
  expect(
    effective.map((row) => ({ id: row.id, outcome: row.outcome })),
  ).toEqual([{ id: "out_a_newer_ts", outcome: "not_submitted" }]);
  expect(effectiveSubmittedLedgerOutcomes(store.sql, jobId)).toEqual([]);
});

it("excludes shared /jobs/applications pages from sentPages and cross-job matching while still matching genuine same-posting duplicates", () => {
  const store = open();
  const [firstId] = store.saveFoundJobs({
    searchId: "wf-1",
    jobs: [
      posting({
        title: "Senior Frontend Engineer",
        company: "AlphaWF",
        url: "https://wellfound.com/jobs/5133312-senior-frontend-engineer",
        applyUrl: "https://wellfound.com/jobs/5133312-senior-frontend-engineer",
        sourceId: "wellfound",
        sourceLabel: "Wellfound",
      }),
    ],
  }).added as [number];
  sent(store, firstId, "https://wellfound.com/jobs/applications");

  // Shared /jobs/applications must not enter sentPages or match another Wellfound posting.
  expect(sentPages(store.sql, firstId).size).toBe(0);
  expect(
    findSentJobsByRecordedUrl(
      store.sql,
      "wellfound.com/jobs/applications",
      "AlphaWF",
    ),
  ).toEqual([]);

  const [secondId] = store.saveFoundJobs({
    searchId: "wf-2",
    jobs: [
      posting({
        title: "Staff Backend Engineer",
        company: "BetaWF",
        url: "https://wellfound.com/jobs/4173928-staff-backend-engineer",
        applyUrl: "https://wellfound.com/jobs/4173928-staff-backend-engineer",
        sourceId: "wellfound",
        sourceLabel: "Wellfound",
      }),
    ],
  }).added as [number];
  sent(store, secondId, "https://wellfound.com/jobs/applications");
  expect(secondId).not.toBe(firstId);
  expect(mergeSamePostings(store.sql).merged).toEqual([]);

  // Genuine same-posting record still matches the original job.
  sent(
    store,
    firstId,
    "https://wellfound.com/jobs/5133312-senior-frontend-engineer/apply",
  );
  expect(sentPages(store.sql, firstId)).toEqual(
    new Set(["wellfound.com/jobs/5133312-senior-frontend-engineer"]),
  );
  expect(
    findSentJobsByRecordedUrl(
      store.sql,
      "wellfound.com/jobs/5133312-senior-frontend-engineer",
      "AlphaWF",
    ),
  ).toEqual([firstId]);
});
