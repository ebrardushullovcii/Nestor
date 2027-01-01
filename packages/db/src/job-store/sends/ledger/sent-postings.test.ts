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
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { createApplicationStore } from "../../applications/application-store";
import { findSentJobsByRecordedUrl } from "../../jobs/found/found-job-identity";
import { approveOriginalResumesForTests, resetJobStore } from "../../job-store";
import { createSendGuards } from "../../applications/send-guards/send-guards";
import { createStatements } from "../../shared/statements";
import { sentPages } from "./sent-postings";
import type { JobStore } from "../../shared/store";
import { openJobStore } from "../../open-job-store";
import {
  effectiveLedgerOutcomes,
  effectiveSubmittedLedgerOutcomes,
} from "./effective-ledger-outcomes";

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

it.each([false, true])(
  "keeps roles using one form separate across reads, sends and restart (reverse=%s)",
  (reverse) => {
    const folder = mkdtempSync(join(tmpdir(), "nestor-shared-form-"));
    const file = join(folder, "jobs.sqlite");
    const form = "https://forms.test/intake/ab23XY";
    const roles = ["Control Systems Engineer", "Junior Engineer"].map(
      (title, i) => {
        const url = `https://board.test/jobs/${501 + i}`;
        return posting({
          title,
          url,
          sourceId: "board",
          sourceJobId: String(501 + i),
          applyUrl: form,
          description: `Details for ${title}`,
          listingCardEvidence: {
            url,
            sourceId: "board",
            fingerprint: `v3:${i}`,
          },
        });
      },
    );
    if (reverse) roles.reverse();
    const [first, second] = roles as [FoundJob, FoundJob];
    let store = openJobStore(file);
    try {
      const saved = store.saveFoundJobs({ searchId: "first", jobs: roles });
      expect(saved.added).toHaveLength(2);
      expect(saved.merged).toEqual([]);
      const [a, b] = saved.ids as [number, number];
      const app = sent(store, a, form);
      store.sql("INSERT INTO send_outcomes VALUES (?,?,?)").run(
        "receipt",
        String(a),
        JSON.stringify({
          outcome: "submitted",
          evidence: [
            {
              destination: {
                origin: "https://forms.test",
                safePath: "/intake/ab23XY",
              },
            },
          ],
        }),
      );
      const repeat = () => {
        const copy = (job: FoundJob) => ({
          ...job,
          url: `https://feed.test/jobs/${job.sourceJobId}`,
          sourceId: "feed",
          listingCardEvidence: {
            url: `https://feed.test/jobs/${job.sourceJobId}`,
            sourceId: "feed",
            fingerprint: `v3:${job.sourceJobId}`,
          },
          applyUrl: `${form}?utm_source=feed`,
        });
        const result = store.saveFoundJobs({
          searchId: "again",
          jobs: [second, first, copy(second), copy(first)],
        });
        expect(result.ids).toEqual([b, a, b, a]);
        expect(result.added).toEqual([]);
        expect(result.alreadySaved).toEqual([b, a]);
        for (const [id, job] of [
          [a, first],
          [b, second],
        ] as const) {
          const row = store.getJob(id)!;
          expect(row).toMatchObject({
            url: job.url,
            title: job.title,
            description: job.description,
            applyUrl: form,
            stage: id === a ? "applied" : "found",
            sourceCount: 2,
          });
          expect(row.sightings.map((s) => s.url).sort()).toEqual(
            [job.url, copy(job).url].sort(),
          );
          expect(
            store
              .sql("SELECT job_id FROM listing_card_evidence WHERE url=?")
              .get(new URL(job.url).host + new URL(job.url).pathname),
          ).toEqual({ job_id: id });
        }
        expect(
          store.sql("SELECT id,job_id,state FROM applications").all(),
        ).toEqual([{ id: app, job_id: a, state: "submitted" }]);
        expect(store.sql("SELECT job_id FROM send_outcomes").all()).toEqual([
          { job_id: String(a) },
        ]);
        expect(store.findKnownUrls([form])).toEqual([]);
      };
      repeat();
      store.close();
      store = openJobStore(file);
      expect(store.mergeSamePostings()).toEqual({
        merged: [],
        keptApart: [],
        untangled: [],
      });
      repeat();
    } finally {
      store.close();
      rmSync(folder, { recursive: true, force: true });
    }
  },
);

it("keeps each listing when different feeds resolve redirects to the same employer form after a send", () => {
  const store = open();
  const form = "https://careers.n8n.test/forms/shared-42";
  const first = posting({ title: "Designer", applyUrl: form });
  const second = posting({
    title: "Developer",
    url: "https://other.test/jobs/60",
    sourceId: "other",
    sourceJobId: "60",
    applyUrl: "https://other.test/go/60",
  });
  const {
    ids: [a, b],
  } = store.saveFoundJobs({ searchId: "initial", jobs: [first, second] });
  sent(store, a!, form);
  const resolved = {
    ...second,
    applyUrl: form,
    facts: { fullListingRead: true, applyLinkFollowedUrl: second.applyUrl },
  };
  const copy = {
    ...resolved,
    sourceId: "feed",
    url: "https://feed.test/jobs/70",
  };
  expect(
    store.saveFoundJobs({ searchId: "again", jobs: [resolved, copy] }).ids,
  ).toEqual([b, b]);
  expect(store.mergeSamePostings().merged).toEqual([]);
  expect(store.getJob(a!)?.sightings).toHaveLength(1);
  expect(store.getJob(b!)?.sightings).toHaveLength(2);
  expect(store.getJob(b!)?.stage).toBe("found");
});

it("reads submitted details and the send ledger once across targets and discovery batches", () => {
  const store = open();
  const [id] = store.saveFoundJobs({
    searchId: null,
    jobs: [posting({})],
  }).added;
  sent(store, id!, "https://ats.test/company/role-1000");
  store
    .sql("INSERT INTO send_outcomes VALUES (?,?,?)")
    .run(
      "receipt",
      String(id),
      JSON.stringify({ outcome: "submitted", evidence: [] }),
    );
  const reads = vi.spyOn(StatementSync.prototype, "all");
  try {
    const jobs = Array.from({ length: 12 }, (_, i) =>
      posting({
        title: `Engineer ${i}`,
        url: `https://board.test/engineering/role-${1000 + i}`,
        applyUrl: `https://ats.test/company/role-${2000 + i}`,
      }),
    );
    for (const batch of [
      jobs.slice(0, 6),
      ...jobs.slice(6).map((job) => [job]),
    ]) {
      store.saveFoundJobs({ searchId: null, jobs: batch });
    }
    const queries = reads.mock.contexts.map(
      (statement) => (statement as StatementSync).sourceSQL,
    );
    expect([
      // Which applications were sent, then the records of those not read yet.
      queries.filter(
        (query) =>
          query.includes("journal_revision") &&
          query.includes("a.state = 'submitted' OR a.submitted_at IS NOT NULL"),
      ).length,
      queries.filter(
        (query) =>
          query.includes("d.execution_json AS execution") &&
          query.includes("json_each"),
      ).length,
      queries.filter(
        (query) =>
          query.includes("FROM send_outcomes") && !query.includes("job_id = ?"),
      ).length,
      queries.filter((query) => query.includes("FROM send_keys")).length,
    ]).toEqual([1, 1, 1, 1]);
  } finally {
    reads.mockRestore();
  }
});

it("refreshes authoritative targets and role pages across nested writes, rollback and another connection", () => {
  const directory = mkdtempSync(join(tmpdir(), "nestor-send-index-"));
  const file = join(directory, "store.sqlite");
  const store = openJobStore(file);
  const other = new DatabaseSync(file);
  try {
    const [id] = store.saveFoundJobs({ searchId: null, jobs: [posting({})] })
      .added as [number];
    const target = (n: number) => `ats.test/company/role-${n}`;
    const matches = (n: number) =>
      findSentJobsByRecordedUrl(store.sql, target(n), "n8n");
    expect(matches(1001)).toEqual([]);
    const app = sent(store, id, `https://${target(1001)}`);
    const uncached = sentPages(store.sql, id);
    expect(matches(1001)).toEqual([id]);
    expect(sentPages(store.sql, id)).toEqual(uncached);
    const setReview = (n: number) =>
      store
        .sql(
          "UPDATE application_details SET execution_json=NULL, review_json=? WHERE application_id=?",
        )
        .run(JSON.stringify({ pageUrl: `https://${target(n)}` }), app);
    store.transaction(() => {
      store
        .sql("UPDATE applications SET submission_outcome_json=NULL WHERE id=?")
        .run(app);
      setReview(1002);
      expect(matches(1001)).toEqual([]);
      expect(matches(1002)).toEqual([id]);
      expect(sentPages(store.sql, id)).toEqual(new Set([target(1002)]));
      store.sql("UPDATE jobs SET company='Other' WHERE id=?").run(id);
      expect(matches(1002)).toEqual([]);
      store.sql("UPDATE jobs SET company='n8n' WHERE id=?").run(id);
      expect(matches(1002)).toEqual([id]);
    });
    expect(() =>
      store.transaction(() => {
        setReview(1003);
        expect(matches(1003)).toEqual([id]);
        throw new Error("abandon");
      }),
    ).toThrow("abandon");
    // Write again before reading so reusing a rolled-back counter would fail.
    setReview(1004);
    expect(matches(1003)).toEqual([]);
    expect(matches(1004)).toEqual([id]);
    other
      .prepare(
        "UPDATE applications SET state='failed', submitted_at=NULL WHERE id=?",
      )
      .run(app);
    expect(matches(1004)).toEqual([]);
    expect(sentPages(store.sql, id)).toEqual(new Set());
  } finally {
    other.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it.each(["rowid", "_rowid_", "oid"])(
  "refreshes both send indexes when %s changes the winning revision",
  (alias) => {
    const store = open();
    const [id] = store.saveFoundJobs({ searchId: null, jobs: [posting({})] })
      .added as [number];
    const target = "ats.test/company/role-8001";
    const matches = () => findSentJobsByRecordedUrl(store.sql, target, "n8n");
    const insert = store.sql("INSERT INTO send_outcomes VALUES (?,?,?)");
    for (const outcome of ["not_submitted", "submitted"]) {
      insert.run(
        outcome,
        String(id),
        JSON.stringify({
          outcome,
          idempotencyKey: "call",
          attemptedAt: "2026-12-01T10:00:00.000Z",
          evidence: [
            {
              destination: {
                origin: "https://ats.test",
                safePath: "/company/role-8001",
              },
            },
          ],
        }),
      );
    }
    expect(matches()).toEqual([id]);
    const move = store.sql(
      `UPDATE send_outcomes SET ${alias} = ? WHERE id = 'not_submitted'`,
    );
    move.run(3);
    expect(effectiveLedgerOutcomes(store.sql, id)[0]?.id).toBe("not_submitted");
    expect(sentPages(store.sql, id)).toEqual(new Set());
    expect(matches()).toEqual([]);
    move.run(1);
    expect(matches()).toEqual([id]);
    expect(sentPages(store.sql, id)).toEqual(new Set([target]));
  },
);

it("moves cached targets when a rowid alias changes the application details owner", () => {
  const store = open();
  const [first, second] = store.saveFoundJobs({
    searchId: null,
    jobs: [
      posting({}),
      posting({ title: "Designer", url: "https://board.test/jobs/8102" }),
    ],
  }).added as [number, number];
  const target = "ats.test/company/role-8102";
  const owner = sent(store, first, `https://${target}`);
  const next = sent(store, second, "https://ats.test/company/role-8103");
  store.sql("UPDATE applications SET submission_outcome_json=NULL").run();
  store.sql("DELETE FROM application_details WHERE application_id=?").run(next);
  const matches = () => findSentJobsByRecordedUrl(store.sql, target, "n8n");
  expect(matches()).toEqual([first]);
  store
    .sql("UPDATE application_details SET _rowid_=? WHERE application_id=?")
    .run(next, owner);
  expect(sentPages(store.sql, first)).toEqual(new Set());
  expect(matches()).toEqual([second]);
  expect(sentPages(store.sql, second)).toEqual(new Set([target]));
});

it("reads through raw connections without TEMP triggers or stale results", () => {
  const directory = mkdtempSync(join(tmpdir(), "nestor-raw-index-"));
  const file = join(directory, "store.sqlite");
  const store = openJobStore(file);
  const raw = new DatabaseSync(file);
  try {
    const [id] = store.saveFoundJobs({ searchId: null, jobs: [posting({})] })
      .added as [number];
    const target = "ats.test/company/role-8101";
    const app = sent(store, id, `https://${target}`);
    const sql = createStatements(raw);
    const matches = () => findSentJobsByRecordedUrl(sql, target, "n8n");
    expect(matches()).toEqual([id]);
    sql(
      "UPDATE applications SET state='failed', submitted_at=NULL WHERE id=?",
    ).run(app);
    expect(matches()).toEqual([]);
    expect(sentPages(sql, id)).toEqual(new Set());
    sql("UPDATE applications SET state='submitted' WHERE id=?").run(app);
    expect(matches()).toEqual([id]);
    expect(sentPages(sql, id)).toEqual(new Set([target]));
  } finally {
    raw.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("drops old send matches on reset even when the new job reuses the same ID", () => {
  const store = open();
  const save = () =>
    store.saveFoundJobs({ searchId: null, jobs: [posting({})] }).added[0]!;
  const target = "ats.test/company/role-7001";
  const matches = () => findSentJobsByRecordedUrl(store.sql, target, "n8n");
  const id = save();
  sent(store, id, `https://${target}`);
  expect(matches()).toEqual([id]);
  resetJobStore(store);
  expect(save()).toBe(id);
  expect(matches()).toEqual([]);
  sent(store, id, `https://${target}`);
  expect(matches()).toEqual([id]);
});

it("observes ledger-only sends, revised key pointers and removal before the next merge", () => {
  const store = open();
  const [id] = store.saveFoundJobs({ searchId: null, jobs: [posting({})] })
    .added as [number];
  const target = "ats.test/company/role-8899";
  const matches = () => findSentJobsByRecordedUrl(store.sql, target, "n8n");
  const outcome = (id: string, outcome: string) =>
    JSON.stringify({
      id,
      outcome,
      idempotencyKey: "key",
      preflightId: "pf",
      evidence: [
        {
          destination: {
            origin: "https://ats.test",
            safePath: "/company/role-8899",
          },
        },
      ],
    });
  expect(matches()).toEqual([]);
  const insert = store.sql("INSERT INTO send_outcomes VALUES (?,?,?)");
  insert.run("confirmed", String(id), outcome("confirmed", "submitted"));
  expect(matches()).toEqual([id]);
  insert.run("revised", String(id), outcome("revised", "not_submitted"));
  expect(matches()).toEqual([]);
  store
    .sql("INSERT INTO send_keys VALUES ('sk','key','pf',?)")
    .run(JSON.stringify({ outcomeId: "confirmed", outcome: "submitted" }));
  expect(matches()).toEqual([id]);
  expect(sentPages(store.sql, id)).toEqual(new Set([target]));
  store
    .sql("UPDATE send_keys SET value=? WHERE id='sk'")
    .run(JSON.stringify({ outcomeId: "revised", outcome: "not_submitted" }));
  expect(matches()).toEqual([]);
  expect(sentPages(store.sql, id)).toEqual(new Set());
  store.sql("DELETE FROM send_outcomes WHERE id='revised'").run();
  expect(matches()).toEqual([id]);
  store.sql("DELETE FROM send_outcomes WHERE id='confirmed'").run();
  expect(
    store.saveFoundJobs({
      searchId: null,
      jobs: [
        posting({
          title: "Another role",
          url: "https://board.test/roles/other-1234",
          applyUrl: `https://${target}`,
        }),
      ],
    }).added,
  ).toHaveLength(1);
});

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
      preApprovedAttestationKinds: [] as ApplicationAttestationKind[],
      salaryDisclosure: "pause_for_user" as const,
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
        applyUrl:
          "https://jobs.ashby.test/mergeco/11111111-1111-4111-8111-111111111111/application",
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
        applyUrl:
          "https://jobs.ashby.test/keepco/33333333-3333-4333-8333-333333333333/application",
      }),
    ],
  }).added as [number, number, number, number];

  await commitGuardedSubmittedAndRevise({
    store,
    jobId: revisedJob,
    allowedJobIds: [revisedJob, mixedJob],
    applicationId: 201,
    keySuffix: "sp_rev",
    destinationUrl:
      "https://jobs.ashby.test/mergeco/11111111-1111-4111-8111-111111111111/application",
    reviseTo: "not_submitted",
  });
  await commitGuardedSubmittedAndRevise({
    store,
    jobId: mixedJob,
    applicationId: 202,
    keySuffix: "sp_mix_rev",
    destinationUrl:
      "https://jobs.ashby.test/keepco/22222222-2222-4222-8222-222222222222/application",
    reviseTo: "outcome_uncertain",
  });
  await commitGuardedSubmittedAndRevise({
    store,
    jobId: mixedJob,
    applicationId: 202,
    keySuffix: "sp_mix_ok",
    destinationUrl:
      "https://jobs.ashby.test/keepco/33333333-3333-4333-8333-333333333333/application",
  });

  const report = store.mergeSamePostings();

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
  expect(store.mergeSamePostings().merged).toEqual([]);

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

it("caches effectiveLedgerOutcomes by sentPostingRevision with defensive copies and invalidates on ledger writes", () => {
  const store = open();
  const [jobId] = store.saveFoundJobs({
    searchId: null,
    jobs: [
      posting({
        url: "https://ledger-cache.example.test/jobs/1",
        title: "Backend Engineer",
        company: "LedgerCacheCo",
      }),
    ],
  }).added as [number];

  store
    .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
    .run(
      "out_lc_1",
      String(jobId),
      JSON.stringify({
        id: "out_lc_1",
        idempotencyKey: "idem_lc_1",
        preflightId: "pf_lc_1",
        outcome: "outcome_uncertain",
        attemptedAt: "2026-12-18T09:00:00.000Z",
        evidence: [],
      }),
    );

  const first = effectiveLedgerOutcomes(store.sql);
  expect(first).toHaveLength(1);
  expect(Object.isFrozen(first[0])).toBe(true);
  // Mutating the returned array must not affect cached reads.
  first.pop();
  expect(effectiveLedgerOutcomes(store.sql)).toHaveLength(1);
  expect(effectiveLedgerOutcomes(store.sql, jobId)).toHaveLength(1);

  // Recording a superseding submitted revision invalidates the cache immediately.
  store
    .sql("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
    .run(
      "out_lc_2",
      String(jobId),
      JSON.stringify({
        id: "out_lc_2",
        idempotencyKey: "idem_lc_1",
        preflightId: "pf_lc_1",
        outcome: "submitted",
        attemptedAt: "2026-12-18T09:00:00.000Z",
        verifiedAt: "2026-12-18T09:01:00.000Z",
        evidence: [],
      }),
    );
  const updated = effectiveLedgerOutcomes(store.sql);
  expect(updated.map((r) => ({ id: r.id, outcome: r.outcome }))).toEqual([
    { id: "out_lc_2", outcome: "submitted" },
  ]);
  expect(effectiveLedgerOutcomes(store.sql, jobId).map((r) => r.id)).toEqual([
    "out_lc_2",
  ]);
});

it("keeps effectiveLedgerOutcomes while applications save their records and reads again on every ledger write", () => {
  const directory = mkdtempSync(join(tmpdir(), "nestor-send-ledger-revision-"));
  const file = join(directory, "store.sqlite");
  const store = openJobStore(file);
  const other = new DatabaseSync(file);
  try {
    const [jobId] = store.saveFoundJobs({
      searchId: null,
      jobs: [
        posting({
          url: "https://ledger-revision.example.test/jobs/1",
          title: "Backend Engineer",
          company: "LedgerRevisionCo",
        }),
      ],
    }).added as [number];
    const outcome = (id: string, key: string, result: string) =>
      JSON.stringify({
        id,
        idempotencyKey: key,
        preflightId: `pf_${key}`,
        outcome: result,
        attemptedAt: "2026-12-18T09:00:00.000Z",
        evidence: [],
      });
    const addOutcome = store.sql(
      "INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)",
    );
    addOutcome.run(
      "out_1",
      String(jobId),
      outcome("out_1", "k1", "outcome_uncertain"),
    );
    // In id order: which row leads is the selection's business, not this test's.
    const ids = () =>
      effectiveLedgerOutcomes(store.sql)
        .map((row) => row.id)
        .sort();
    const [kept] = effectiveLedgerOutcomes(store.sql);
    expect(ids()).toEqual(["out_1"]);

    // An application saving its form progress changes none of the ledger's
    // rows: the same entries are handed back, not read and parsed again.
    const applicationId = Number(
      store
        .sql(
          `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at)
           VALUES (?, 'autonomous_submit', 'running', 1, 1, 1)`,
        )
        .run(jobId).lastInsertRowid,
    );
    store
      .sql(
        `INSERT INTO application_details
          (application_id, attempt, resume_artifact_json, execution_json, profile_digest)
         VALUES (?, 1, '{}', '{}', 'test')`,
      )
      .run(applicationId);
    store
      .sql(
        "UPDATE application_details SET execution_json = ?, review_json = ? WHERE application_id = ?",
      )
      .run(
        '{"stepReceipts":[]}',
        '{"pageUrl":"https://forms.test/a/1"}',
        applicationId,
      );
    store
      .sql(
        "UPDATE applications SET state = 'needs_you', attempt = 2, updated_at = 2 WHERE id = ?",
      )
      .run(applicationId);
    expect(effectiveLedgerOutcomes(store.sql)[0]).toBe(kept);

    // Every kind of write to the ledger's own tables is read at once.
    addOutcome.run(
      "out_2",
      String(jobId),
      outcome("out_2", "k2", "outcome_uncertain"),
    );
    expect(ids()).toEqual(["out_1", "out_2"]);

    store
      .sql("UPDATE send_outcomes SET value = ? WHERE id = ?")
      .run(outcome("out_2", "k2", "submitted"), "out_2");
    expect(
      Object.fromEntries(
        effectiveLedgerOutcomes(store.sql).map((row) => [row.id, row.outcome]),
      ),
    ).toEqual({ out_1: "outcome_uncertain", out_2: "submitted" });

    store.sql("DELETE FROM send_outcomes WHERE id = ?").run("out_2");
    expect(ids()).toEqual(["out_1"]);

    // A key that points at a later revision changes which row is in effect.
    addOutcome.run("out_3", String(jobId), outcome("out_3", "k1", "submitted"));
    const beforeKey = effectiveLedgerOutcomes(store.sql);
    store
      .sql(
        "INSERT INTO send_keys (id, idempotency_key, preflight_id, value) VALUES (?, ?, ?, ?)",
      )
      .run("key_1", "k1", "pf_k1", JSON.stringify({ idempotencyKey: "k1" }));
    expect(effectiveLedgerOutcomes(store.sql)[0]).not.toBe(beforeKey[0]);
    store.sql("DELETE FROM send_keys WHERE id = ?").run("key_1");
    expect(effectiveLedgerOutcomes(store.sql)).toEqual(beforeKey);

    // A write that is rolled back leaves nothing behind.
    const settled = ids();
    expect(() =>
      store.transaction(() => {
        addOutcome.run(
          "out_4",
          String(jobId),
          outcome("out_4", "k4", "submitted"),
        );
        expect(ids()).toContain("out_4");
        throw new Error("abandon");
      }),
    ).toThrow("abandon");
    expect(ids()).toEqual(settled);

    // Another connection's commit bypasses this connection's triggers.
    other
      .prepare("INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)")
      .run("out_5", String(jobId), outcome("out_5", "k5", "submitted"));
    expect(ids()).toContain("out_5");

    // Reset replaces the tables, their triggers and the revision.
    resetJobStore(store);
    expect(ids()).toEqual([]);
    const [again] = store.saveFoundJobs({
      searchId: null,
      jobs: [posting({ url: "https://ledger-revision.example.test/jobs/2" })],
    }).added as [number];
    addOutcome.run("out_6", String(again), outcome("out_6", "k6", "submitted"));
    expect(ids()).toEqual(["out_6"]);
  } finally {
    other.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
