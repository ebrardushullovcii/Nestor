import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openJobStore } from "@nestor/db/job-store";
import { afterEach, describe, expect, test } from "vitest";
import {
  buildManifest,
  computeCohortProof,
  estimateUsageSpendUsd,
  generateProofArtifacts,
  scanTextForLeaks,
  verifyProofArtifacts,
  wilsonInterval,
} from "./core.mjs";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * Initialize a real Nestor SQLite database using the production schema from
 * packages/db/src/job-store/schema.ts (via openJobStore), then seed synthetic rows.
 */
function createRealSchemaFixtureDb(dbPath: string): void {
  const store = openJobStore(dbPath);
  store.close();

  const db = new DatabaseSync(dbPath);
  try {
    const tOld = Date.parse("2026-12-01T10:00:00.000Z"); // queued before cohort
    const t1 = Date.parse("2026-12-05T10:00:00.000Z"); // in cohort
    const t2 = Date.parse("2026-12-05T11:00:00.000Z"); // in cohort
    const t3 = Date.parse("2026-12-05T12:00:00.000Z"); // in cohort
    const t4 = Date.parse("2026-12-05T13:00:00.000Z"); // in cohort
    const t5 = Date.parse("2026-12-05T14:00:00.000Z"); // in cohort

    db.prepare(
      `INSERT OR REPLACE INTO profile (
         id, first_name, last_name, full_name, preferred_display_name,
         email, application_identity_preferred_email,
         phone, application_identity_preferred_phone,
         postal_code, date_of_birth
       ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "Ali",
      "Vanguard",
      "Ali Vanguard",
      "Ali V.",
      "ali.vanguard@example.test",
      "preferred.ali@example.test",
      "+1-555-019-2834",
      "+44-20-7946-0958",
      "SW1A 1AA",
      "1991-04-12",
    );

    const insertJob = db.prepare(
      `INSERT INTO jobs (
         id, stage, stage_at, stage_note, hide_owner, title, company, location,
         work_modes, fit_score, posted_at, found_at, seen_at, found_by, source_label, url, apply_url
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Remote', 1, ?, 0, ?, ?, ?, 'Board', ?, ?)`,
    );

    // Job 100 / App 100: queued BEFORE cohort (tOld) but submitted INSIDE cohort (t1) -> MUST BE EXCLUDED by queued_at!
    insertJob.run(
      100,
      "applied",
      t1,
      null,
      null,
      "Requeued Legacy Role",
      "LegacyCo",
      80,
      tOld,
      tOld,
      "search-old",
      "https://boards.greenhouse.io/legacyco/jobs/100",
      "https://boards.greenhouse.io/legacyco/jobs/100#app",
    );
    db.prepare(
      `INSERT INTO applications (id, job_id, mode, state, attempt, queued_at, updated_at, submitted_at, posting_closed, person_send)
       VALUES (100, 100, 'autonomous_submit', 'submitted', 2, ?, ?, ?, 0, 0)`,
    ).run(tOld, t1, t1);

    // App 1: Greenhouse (supported_ats), submitted hands-free, superseded raw send_outcome pointed away by send_keys (#656!)
    insertJob.run(
      1,
      "applied",
      t1,
      null,
      null,
      "Platform Engineer",
      "AlphaCo",
      88,
      t1 + 4_000,
      t1 + 4_000,
      "search-q1",
      "https://boards.greenhouse.io/alphaco/jobs/1",
      "https://boards.greenhouse.io/alphaco/jobs/1#apply",
    );
    db.prepare(
      `INSERT INTO resumes (job_id, level, state, updated_at, draft_json, pdf_path)
       VALUES (1, 'tailored', 'ready', ?, '{"summary":"tailored"}', '/tmp/r1.pdf')`,
    ).run(t1);
    db.prepare(
      `INSERT INTO applications (id, job_id, mode, state, attempt, queued_at, updated_at, submitted_at, posting_closed, person_send, submission_outcome_id, submission_outcome_json)
       VALUES (1, 1, 'autonomous_submit', 'submitted', 1, ?, ?, ?, 0, 0, 'so-1-final', ?)`,
    ).run(
      t1,
      t1,
      t1,
      JSON.stringify({
        id: "so-1-final",
        jobId: "1",
        applicationRecordId: "application_1",
        outcome: "submitted",
        idempotencyKey: "idem-1",
        preflightId: "pf-1",
        verifiedAt: "2026-12-05T10:05:00.000Z",
        evidence: [
          {
            destination: {
              origin: "https://boards.greenhouse.io",
              safePath: "/alphaco/jobs/1",
            },
          },
        ],
      }),
    );
    db.prepare(
      `INSERT INTO application_details (application_id, attempt, resume_artifact_json, execution_json, review_json, profile_digest)
       VALUES (1, 1, ?, ?, ?, 'digest1')`,
    ).run(
      JSON.stringify({ level: "tailored", filePath: "/tmp/r1.pdf" }),
      JSON.stringify({
        applyUsageTotals: {
          inputTokens: 1_000_000,
          cachedInputTokens: 800_000,
          outputTokens: 100_000,
          reasoningTokens: 80_000, // subset of outputTokens — MUST NOT be double-counted!
          calls: 3,
          unreportedCalls: 0,
          preparationAttempts: 1,
        },
      }),
      JSON.stringify({
        pageUrl: "https://boards.greenhouse.io/alphaco/jobs/1#apply",
        answers: [{ question: "Full Name", answer: "Ali Vanguard" }],
        attachments: [{ filePath: "/tmp/r1.pdf", fileName: "r1.pdf" }],
      }),
    );
    // Two raw send_outcomes for idem-1 (old uncertain + final submitted), resolved by send_keys pointer -> 0 duplicates!
    db.prepare(
      "INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)",
    ).run(
      "so-1-old",
      "1",
      JSON.stringify({
        id: "so-1-old",
        jobId: "1",
        applicationRecordId: "application_1",
        outcome: "outcome_uncertain",
        idempotencyKey: "idem-1",
        preflightId: "pf-1",
        attemptedAt: "2026-12-05T10:01:00.000Z",
      }),
    );
    db.prepare(
      "INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)",
    ).run(
      "so-1-final",
      "1",
      JSON.stringify({
        id: "so-1-final",
        jobId: "1",
        applicationRecordId: "application_1",
        outcome: "submitted",
        idempotencyKey: "idem-1",
        preflightId: "pf-1",
        verifiedAt: "2026-12-05T10:05:00.000Z",
      }),
    );
    db.prepare(
      "INSERT INTO send_keys (id, idempotency_key, preflight_id, value) VALUES (?, ?, ?, ?)",
    ).run(
      "sk-1",
      "idem-1",
      "pf-1",
      JSON.stringify({
        id: "sk-1",
        idempotencyKey: "idem-1",
        preflightId: "pf-1",
        outcomeId: "so-1-final",
        outcome: "submitted",
      }),
    );

    // App 2: Custom employer domain (unknown_other_ats — MUST NOT be folded into supported_ats!), submitted with 1 genuine no_source Needs you
    insertJob.run(
      2,
      "applied",
      t2,
      null,
      null,
      "Backend Engineer",
      "CustomCo",
      90,
      t2 + 8_000,
      t2 + 8_000,
      "search-q2",
      "https://careers.customco.example/roles/2",
      "https://careers.customco.example/roles/2/apply",
    );
    db.prepare(
      `INSERT INTO resumes (job_id, level, state, updated_at, draft_json, pdf_path)
       VALUES (2, 'tailored', 'ready', ?, '{"summary":"tailored"}', '/tmp/r2.pdf')`,
    ).run(t2);
    db.prepare(
      `INSERT INTO applications (id, job_id, mode, state, attempt, queued_at, updated_at, submitted_at, posting_closed, person_send, submission_outcome_id, submission_outcome_json)
       VALUES (2, 2, 'autonomous_submit', 'submitted', 1, ?, ?, ?, 0, 0, 'so-2', ?)`,
    ).run(
      t2,
      t2,
      t2,
      JSON.stringify({
        id: "so-2",
        jobId: "2",
        applicationRecordId: "application_2",
        outcome: "submitted",
        idempotencyKey: "idem-2",
        preflightId: "pf-2",
        verifiedAt: "2026-12-05T11:05:00.000Z",
      }),
    );
    db.prepare(
      `INSERT INTO application_details (application_id, attempt, resume_artifact_json, execution_json, review_json, profile_digest)
       VALUES (2, 1, ?, ?, ?, 'digest2')`,
    ).run(
      JSON.stringify({ level: "tailored", filePath: "/tmp/r2.pdf" }),
      JSON.stringify({
        applyUsageTotals: {
          inputTokens: 500_000,
          cachedInputTokens: 400_000,
          outputTokens: 50_000,
          reasoningTokens: 40_000,
          calls: 2,
          unreportedCalls: 0,
          preparationAttempts: 1,
        },
      }),
      JSON.stringify({
        pageUrl: "https://careers.customco.example/roles/2/apply",
        answers: [{ question: "Full Name", answer: "Ali Vanguard" }],
        attachments: [{ filePath: "/tmp/r2.pdf", fileName: "r2.pdf" }],
      }),
    );
    db.prepare(
      "INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)",
    ).run(
      "so-2",
      "2",
      JSON.stringify({
        id: "so-2",
        jobId: "2",
        applicationRecordId: "application_2",
        outcome: "submitted",
        idempotencyKey: "idem-2",
        preflightId: "pf-2",
        verifiedAt: "2026-12-05T11:05:00.000Z",
      }),
    );
    // Saved answer exists on a DIFFERENT (country, site_origin) -> MUST NOT trigger false avoidable match!
    db.prepare(
      `INSERT INTO form_answers (answer_key, country, site_origin, prompt, answer, input, options_json, updated_at)
       VALUES ('clearance', 'DE', 'https://other.example', 'Clearance?', 'None', 'text', '[]', ?)`,
    ).run(t1 - 10_000);
    db.prepare(
      `INSERT INTO needs_you (id, kind, answer_key, country, site_origin, prompt, input, options_json, ask_reason_json, page_url, opened_at, resolved_at)
       VALUES (10, 'question', 'clearance', 'US', 'https://careers.customco.example', 'Security clearance level?', 'text', '[]', ?, 'https://careers.customco.example/roles/2/apply', ?, ?)`,
    ).run(
      JSON.stringify({ kind: "no_source", detail: "Not in profile." }),
      t2,
      t2 + 1000,
    );
    db.prepare(
      "INSERT INTO application_needs_you (application_id, attempt, field_key, task_id) VALUES (2, 1, 'clearance', 10)",
    ).run();

    // App 3: Lever (anti_bot_ats), detected via execution.blocker.code === "browser_blocked" with complete answer sheet (name+email), resume, blocked_url
    insertJob.run(
      3,
      "shortlisted",
      t3,
      null,
      null,
      "Systems Engineer",
      "LeverCo",
      82,
      t3,
      t3,
      "search-q2",
      "https://jobs.lever.co/leverco/3",
      "https://jobs.lever.co/leverco/3/apply",
    );
    db.prepare(
      `INSERT INTO resumes (job_id, level, state, updated_at, draft_json, pdf_path)
       VALUES (3, 'tailored', 'ready', ?, '{"summary":"tailored"}', '/tmp/r3.pdf')`,
    ).run(t3);
    db.prepare(
      `INSERT INTO applications (id, job_id, mode, state, attempt, queued_at, updated_at, submitted_at, posting_closed, disposition, person_send)
       VALUES (3, 3, 'autonomous_submit', 'needs_you', 1, ?, ?, NULL, 0, 'blocked', 0)`,
    ).run(t3, t3);
    db.prepare(
      `INSERT INTO application_details (application_id, attempt, resume_artifact_json, execution_json, review_json, profile_digest)
       VALUES (3, 1, ?, ?, ?, 'digest3')`,
    ).run(
      JSON.stringify({ level: "tailored", filePath: "/tmp/r3.pdf" }),
      JSON.stringify({
        blocker: {
          code: "browser_blocked",
          url: "https://jobs.lever.co/leverco/3/apply",
        },
        applyUsageTotals: {
          inputTokens: 200_000,
          cachedInputTokens: 100_000,
          outputTokens: 20_000,
          reasoningTokens: 15_000,
          calls: 2,
          unreportedCalls: 0,
          preparationAttempts: 1,
        },
      }),
      JSON.stringify({
        pageUrl: "https://jobs.lever.co/leverco/3/apply",
        answers: [
          { question: "Full name", answer: "Ali Vanguard" },
          { question: "Email", answer: "ali.vanguard@example.test" },
        ],
        attachments: [{ filePath: "/tmp/r3.pdf", fileName: "r3.pdf" }],
      }),
    );
    db.prepare(
      `INSERT INTO needs_you (id, kind, answer_key, country, site_origin, prompt, input, options_json, blocked_url, opened_at)
       VALUES (11, 'captcha', 'lever:turnstile', 'US', 'https://jobs.lever.co', 'Continue in your own browser.', 'text', '[]', 'https://jobs.lever.co/leverco/3/apply', ?)`,
    ).run(t3);
    db.prepare(
      "INSERT INTO application_needs_you (application_id, attempt, field_key, task_id) VALUES (3, 1, 'captcha', 11)",
    ).run();

    // App 4: Ashby (supported_ats), posting_closed = 1 -> MUST STAY in denominator (not dropped!), and its resume was written BEFORE closure (t4 - 60000 < t4) -> 0 closed-job writer calls!
    insertJob.run(
      4,
      "hidden",
      t4,
      "Closed: no longer accepting applications.",
      "closed_listing",
      "Closed Role",
      "DeltaCo",
      79,
      t4 - 120_000,
      t4 - 120_000,
      "search-q2",
      "https://jobs.ashbyhq.com/deltaco/4",
      "https://jobs.ashbyhq.com/deltaco/4/application",
    );
    db.prepare(
      `INSERT INTO resumes (job_id, level, state, updated_at, draft_json, pdf_path)
       VALUES (4, 'tailored', 'ready', ?, '{"summary":"written while open"}', '/tmp/r4.pdf')`,
    ).run(t4 - 60_000);
    db.prepare(
      `INSERT INTO applications (id, job_id, mode, state, attempt, queued_at, updated_at, submitted_at, posting_closed, person_send)
       VALUES (4, 4, 'autonomous_submit', 'stopped', 1, ?, ?, NULL, 1, 0)`,
    ).run(t4, t4);

    // Quick searches: search-q1 has unscored job at t1+1000 (fit_score=-1, MUST BE IGNORED) and scored job at t1+4000 (fit_score=88); search-q2 has scored job at t2+8000 -> median = 6000ms
    insertJob.run(
      5,
      "found",
      t1 + 1_000,
      null,
      null,
      "Unscored Role",
      "UnscoredCo",
      -1, // unscored!
      t1 + 1_000,
      t1 + 1_000,
      "search-q1",
      "https://boards.greenhouse.io/unscored/jobs/5",
      null,
    );
    db.prepare(
      "INSERT INTO searches (id, state, settings_json, started_at, finished_at) VALUES (?, 'done', ?, ?, ?)",
    ).run("search-q1", JSON.stringify({ depth: "quick" }), t1, t1 + 10_000);
    db.prepare(
      "INSERT INTO searches (id, state, settings_json, started_at, finished_at) VALUES (?, 'done', ?, ?, ?)",
    ).run("search-q2", JSON.stringify({ depth: "quick" }), t2, t2 + 12_000);
    db.prepare(
      "INSERT INTO searches (id, state, settings_json, started_at, finished_at) VALUES (?, 'done', ?, ?, ?)",
    ).run("search-deep", JSON.stringify({ depth: "deep" }), t5, t5 + 50_000);
  } finally {
    db.close();
  }
}

describe("live-proof Wilson CI math & input validation", () => {
  test("computes exact 95% Wilson intervals and rejects impossible counts instead of clamping", () => {
    expect(wilsonInterval(0, 0)).toEqual({
      numerator: 0,
      denominator: 0,
      rate: null,
      ciLow: null,
      ciHigh: null,
    });
    const eightOfTen = wilsonInterval(8, 10);
    expect(eightOfTen.rate).toBe(0.8);
    expect(eightOfTen.ciLow).toBeCloseTo(0.490162, 5);
    expect(eightOfTen.ciHigh).toBeCloseTo(0.943318, 5);

    expect(() => wilsonInterval(11, 10)).toThrow(RangeError);
    expect(() => wilsonInterval(-1, 10)).toThrow(RangeError);
    expect(() => wilsonInterval(1, -1)).toThrow(RangeError);
    expect(() => wilsonInterval(1.5, 10)).toThrow(RangeError);
  });
});

describe("live-proof spend calculation", () => {
  test("never double-counts reasoningTokens and treats missing usage as null (unmeasured)", () => {
    const pricing = { input: 0.15, cachedInput: 0.003, output: 0.6 };
    // 1M input (800k cached -> 200k uncached), 100k output (80k reasoning already included)
    // Expected: 0.2 * 0.15 + 0.8 * 0.003 + 0.1 * 0.6 = 0.03 + 0.0024 + 0.06 = 0.0924
    const cost = estimateUsageSpendUsd(
      {
        inputTokens: 1_000_000,
        cachedInputTokens: 800_000,
        outputTokens: 100_000,
        reasoningTokens: 80_000,
      },
      pricing,
    );
    expect(cost).toBeCloseTo(0.0924, 6);
    expect(estimateUsageSpendUsd(null, pricing)).toBeNull();
    expect(estimateUsageSpendUsd({}, pricing)).toBeNull();
  });
});

describe("live-proof privacy & leak scanner hardening", () => {
  test("blocks JSON-escaped Windows user home paths, tokens, cookies, and uses word boundaries for short names", () => {
    const jsonEscapedWinPath = JSON.stringify({
      path: "C:\\Users\\alice\\Documents\\resume.pdf",
    });
    expect(scanTextForLeaks(jsonEscapedWinPath)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: "user_home_path" }),
      ]),
    );

    // Short name "Ali" must NOT false-trigger on "Quality" or "calibration", MUST match standalone "Ali"
    expect(scanTextForLeaks("Quality calibration report", ["Ali"])).toEqual([]);
    expect(scanTextForLeaks("Candidate Ali applied", ["Ali"])).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: "forbidden_profile_term" }),
      ]),
    );
  });

  test("hashes IDs with per-run private random salt (never written to bundle)", () => {
    const dir = makeTempDir("live-proof-salt-");
    const dbPath = path.join(dir, "job-finder.sqlite");
    createRealSchemaFixtureDb(dbPath);
    const out1 = path.join(dir, "out1");
    const out2 = path.join(dir, "out2");
    const meta1 = path.join(dir, "private-meta-1.json");

    generateProofArtifacts({
      dbPath,
      sinceIso: "2026-12-05T00:00:00.000Z",
      untilIso: "2026-12-06T00:00:00.000Z",
      gitSha: "abc1234",
      outDir: out1,
      privateMetaFile: meta1,
    });
    generateProofArtifacts({
      dbPath,
      sinceIso: "2026-12-05T00:00:00.000Z",
      untilIso: "2026-12-06T00:00:00.000Z",
      gitSha: "abc1234",
      outDir: out2,
    });

    const csv1 = readFileSync(path.join(out1, "apps.csv"), "utf8");
    const csv2 = readFileSync(path.join(out2, "apps.csv"), "utf8");
    const meta = JSON.parse(readFileSync(meta1, "utf8"));
    expect(meta.salt).toMatch(/^[a-f0-9]{64}$/);
    expect(csv1).not.toBe(csv2); // different random salts -> different hashes
    expect(readFileSync(path.join(out1, "proof.json"), "utf8")).not.toContain(
      meta.salt,
    );
    expect(readFileSync(path.join(out1, "PROOF.md"), "utf8")).not.toContain(
      meta.salt,
    );
  });
});

describe("live-proof real-schema end-to-end, M1 audit, ledger parity, and fail-closed verification", () => {
  test("enforces queued_at cohort, preserves closed apps in denominator, ingests real M1 audit JSON, and catches bogus CSV tampering on verify --db", () => {
    const dir = makeTempDir("live-proof-real-schema-");
    const dbPath = path.join(dir, "job-finder.sqlite");
    const auditPath = path.join(dir, "audit-m1.json");
    const outDir = path.join(dir, "proof-out");
    const privateMeta = path.join(dir, "private-salt.json");
    createRealSchemaFixtureDb(dbPath);

    // Real M1 audit_115_sends.py JSON format (app_id, job_id, classification, findings)
    writeFileSync(
      auditPath,
      JSON.stringify({
        summary: {
          total: 2,
          "verified-clean": 1,
          "wrong contact-or-identity": 0,
          unverifiable: 1,
        },
        applications: [
          {
            app_id: 1,
            job_id: 1,
            classification: "verified-clean",
            findings: [],
          },
          {
            app_id: 2,
            job_id: 2,
            classification: "unverifiable", // MUST NOT count as audited!
            findings: [],
          },
        ],
      }),
      "utf8",
    );

    const cliPath = path.join(import.meta.dirname, "cli.mjs");
    execFileSync(
      process.execPath,
      [
        cliPath,
        "generate",
        "--db",
        dbPath,
        "--audit-json",
        auditPath,
        "--since-iso",
        "2026-12-05T00:00:00.000Z",
        "--until-iso",
        "2026-12-06T00:00:00.000Z",
        "--git-sha",
        "295b40ed9",
        "--out-dir",
        outDir,
        "--private-meta-file",
        privateMeta,
      ],
      { encoding: "utf8" },
    );

    const proof = JSON.parse(
      readFileSync(path.join(outDir, "proof.json"), "utf8"),
    );
    // App 100 (queued Dec 1, submitted Dec 5) MUST be excluded; Apps 1, 2, 3, 4 (including closed App 4!) MUST be included
    expect(proof.cohort.startedApplications).toBe(4);
    expect(proof.cohort.closedApplications).toBe(1);

    // ATS stratification: Greenhouse (App 1) + Ashby (App 4) -> supported_ats (2); Lever (App 3) -> anti_bot_ats (1); CustomCo (App 2) -> unknown_other_ats (1)
    expect(proof.metrics.submitRate.overall).toMatchObject({
      numerator: 2,
      denominator: 4,
    });
    expect(proof.metrics.submitRate.supportedAts).toMatchObject({
      numerator: 1,
      denominator: 2,
    });
    expect(proof.metrics.submitRate.antiBotAts).toMatchObject({
      numerator: 0,
      denominator: 1,
    });
    expect(proof.metrics.submitRate.unknownOtherAts).toMatchObject({
      numerator: 1,
      denominator: 1,
    });
    expect(proof.metrics.byAtsFamily.Greenhouse.submitRate).toMatchObject({
      numerator: 1,
      denominator: 1,
    });
    expect(proof.metrics.byAtsFamily["Custom/Other"].submitRate).toMatchObject({
      numerator: 1,
      denominator: 1,
    });

    // M1 audit: App 1 verified-clean, App 2 unverifiable -> auditCoverage = 1/2 (NOT 2/2!)
    expect(proof.metrics.factAudit.auditCoverage).toMatchObject({
      numerator: 1,
      denominator: 2,
      rate: 0.5,
    });
    expect(proof.metrics.factAudit.wrongContactIdentity).toMatchObject({
      numerator: 0,
      denominator: 1,
      rate: 0,
    });

    // #656 effective send-ledger: superseded raw row on App 1 ignored -> 0 duplicates, 0 parity mismatches
    expect(proof.metrics.sendLedger.sameJobDuplicateCount).toBe(0);
    expect(proof.metrics.sendLedger.crossJobDuplicateCount).toBe(0);
    expect(proof.metrics.sendLedger.parityMismatches.numerator).toBe(0);

    // Avoidable Needs you: task 10 is no_source (with form_answers on DIFFERENT country/origin), task 11 is captcha -> 0/2
    expect(proof.metrics.avoidableNeedsYou).toMatchObject({
      numerator: 0,
      denominator: 2,
      rate: 0,
    });

    // Own-browser handoff detected via execution.blocker.code === "browser_blocked" and complete (name+email+resume+url)
    expect(proof.metrics.ownBrowserHandoffsComplete).toMatchObject({
      numerator: 1,
      denominator: 1,
      rate: 1,
    });

    // Closed job 4 resume was written BEFORE closure -> 0/1 closed-job writer calls
    expect(proof.metrics.closedJobWriterCalls).toMatchObject({
      numerator: 0,
      denominator: 1,
      rate: 0,
    });

    // Ready resumes: jobs 1 & 2 submitted with tailored PDF + job 3 handed off with attached tailored PDF;
    // pre-upload stopped closed job 4 is excluded from ready_resume_unused denominator (still stays in started/submitRate/handsFreeRate!) -> 0/3
    expect(proof.metrics.readyResumeUnused).toMatchObject({
      numerator: 0,
      denominator: 3,
      rate: 0,
    });

    // Quick Search TTFR ignores unscored job 5 (fit_score=-1); median of [4000, 8000] = 6000ms with proxy source label
    expect(proof.metrics.quickSearchTtfr).toMatchObject({
      source: "db_first_scored_found_at_proxy",
      sampleCount: 2,
      medianMs: 6000,
    });

    // Spend: Apps 1, 2, 3 measured; App 4 unmeasured (blank in CSV, NOT $0)
    expect(proof.metrics.spend.measuredApps).toBe(3);
    expect(proof.metrics.spend.unmeasuredApps).toBe(1);
    const csv = readFileSync(path.join(outDir, "apps.csv"), "utf8");
    const app4Line = csv
      .trim()
      .split(/\r?\n/)
      .find((l) => l.includes(",Ashby,stopped,"));
    expect(app4Line).toMatch(/,0,0,,2026-12-05$/);

    // verify --db passes cleanly
    const okVerify = verifyProofArtifacts({
      outDir,
      dbPath,
      auditFiles: [auditPath],
      privateMetaFile: privateMeta,
    });
    expect(okVerify.ok).toBe(true);

    // Bogus CSV row injection (even with a forged MANIFEST.sha256!) MUST be caught by verify AND verify --db!
    const forgedCsv =
      csv +
      "deadbeefdeadbeef,cafebabecafebabe,supported_ats,Greenhouse,submitted,1,1,1,0,0,0,0,0,1,0,0.01,2026-12-05\n";
    writeFileSync(path.join(outDir, "apps.csv"), forgedCsv, "utf8");
    const forgedManifest = buildManifest({
      "PROOF.md": readFileSync(path.join(outDir, "PROOF.md"), "utf8"),
      "apps.csv": forgedCsv,
      "proof.json": readFileSync(path.join(outDir, "proof.json"), "utf8"),
    });
    writeFileSync(path.join(outDir, "MANIFEST.sha256"), forgedManifest, "utf8");

    const badVerify = verifyProofArtifacts({
      outDir,
      dbPath,
      auditFiles: [auditPath],
    });
    expect(badVerify.ok).toBe(false);
    expect(badVerify.errors.join(" ")).toContain("apps.csv row count");
  });

  test("fails closed on empty 0-row cohort, 0-match audit file, cross-job duplicates, and unsettled uncertain ledger keys", () => {
    const dir = makeTempDir("live-proof-edge-");
    const dbPath = path.join(dir, "job-finder.sqlite");
    createRealSchemaFixtureDb(dbPath);

    // 1. Empty 0-row cohort MUST fail overallPass (never pass on empty!)
    const emptyRes = computeCohortProof({
      dbPath,
      sinceIso: "2027-01-01T00:00:00.000Z",
      untilIso: "2027-01-02T00:00:00.000Z",
      gitSha: "abc1234",
    });
    expect(emptyRes.proof.cohort.startedApplications).toBe(0);
    expect(emptyRes.proof.overallPass).toBe(false);
    expect(
      emptyRes.proof.verdicts.find(
        (v: { id: string }) => v.id === "cohort_min_starts",
      )?.verdict,
    ).toBe("FAIL");

    // 2. Audit file matching 0 cohort apps MUST throw fail-closed error
    const badAuditPath = path.join(dir, "zero-match-audit.json");
    writeFileSync(
      badAuditPath,
      JSON.stringify({
        applications: [{ app_id: 9999, classification: "verified-clean" }],
      }),
      "utf8",
    );
    expect(() =>
      computeCohortProof({
        dbPath,
        auditFiles: [badAuditPath],
        sinceIso: "2026-12-05T00:00:00.000Z",
        untilIso: "2026-12-06T00:00:00.000Z",
      }),
    ).toThrow(/matched 0 of 4 cohort applications/);

    // 3. Roster file freezes exact cohort
    const rosterPath = path.join(dir, "roster.json");
    writeFileSync(
      rosterPath,
      JSON.stringify({ applicationIds: [1, 3] }),
      "utf8",
    );
    const rosterRes = computeCohortProof({ dbPath, rosterFile: rosterPath });
    expect(rosterRes.proof.cohort.startedApplications).toBe(2);
    expect(rosterRes.proof.cohort.rosterCount).toBe(2);

    // 4. Cross-job duplicate send by posting page + unsettled outcome_uncertain key NOT hidden by unrelated not_submitted
    const db = new DatabaseSync(dbPath);
    try {
      const t6 = Date.parse("2026-12-05T15:00:00.000Z");
      // Job 6 / App 6 submits to the SAME Greenhouse posting page as Job 1 -> cross-job duplicate!
      db.prepare(
        `INSERT INTO jobs (id, stage, stage_at, title, company, location, work_modes, fit_score, posted_at, found_at, seen_at, source_label, url, apply_url)
         VALUES (6, 'applied', ?, 'Platform Engineer Dup', 'AlphaCo', 'Remote', 1, 88, 0, ?, ?, 'Board2', 'https://boards.greenhouse.io/alphaco/jobs/1', 'https://boards.greenhouse.io/alphaco/jobs/1#apply')`,
      ).run(t6, t6, t6);
      db.prepare(
        `INSERT INTO applications (id, job_id, mode, state, attempt, queued_at, updated_at, submitted_at, posting_closed, person_send, submission_outcome_id, submission_outcome_json)
         VALUES (6, 6, 'autonomous_submit', 'submitted', 1, ?, ?, ?, 0, 0, 'so-6', ?)`,
      ).run(
        t6,
        t6,
        t6,
        JSON.stringify({
          id: "so-6",
          jobId: "6",
          applicationRecordId: "application_6",
          outcome: "submitted",
          idempotencyKey: "idem-6",
          evidence: [
            {
              destination: {
                origin: "https://boards.greenhouse.io",
                safePath: "/alphaco/jobs/1",
              },
            },
          ],
        }),
      );
      db.prepare(
        "INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)",
      ).run(
        "so-6",
        "6",
        JSON.stringify({
          id: "so-6",
          jobId: "6",
          applicationRecordId: "application_6",
          outcome: "submitted",
          idempotencyKey: "idem-6",
        }),
      );

      // Job 7 / App 7: state='failed', has unsettled outcome_uncertain on idem-7a AND unrelated not_submitted on idem-7b -> MUST flag parity mismatch!
      db.prepare(
        `INSERT INTO jobs (id, stage, stage_at, title, company, location, work_modes, fit_score, posted_at, found_at, seen_at, source_label, url)
         VALUES (7, 'shortlisted', ?, 'Uncertain Role', 'GammaCo', 'Remote', 1, 80, 0, ?, ?, 'Board', 'https://boards.greenhouse.io/gammaco/jobs/7')`,
      ).run(t6, t6, t6);
      db.prepare(
        `INSERT INTO applications (id, job_id, mode, state, attempt, queued_at, updated_at, posting_closed, person_send)
         VALUES (7, 7, 'autonomous_submit', 'failed', 2, ?, ?, 0, 0)`,
      ).run(t6, t6);
      db.prepare(
        "INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)",
      ).run(
        "so-7a",
        "7",
        JSON.stringify({
          id: "so-7a",
          jobId: "7",
          applicationRecordId: "application_7",
          outcome: "outcome_uncertain",
          idempotencyKey: "idem-7a",
        }),
      );
      db.prepare(
        "INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)",
      ).run(
        "so-7b",
        "7",
        JSON.stringify({
          id: "so-7b",
          jobId: "7",
          applicationRecordId: "application_7",
          outcome: "not_submitted",
          idempotencyKey: "idem-7b",
        }),
      );
    } finally {
      db.close();
    }

    const dupRes = computeCohortProof({
      dbPath,
      sinceIso: "2026-12-05T00:00:00.000Z",
      untilIso: "2026-12-06T00:00:00.000Z",
    });
    expect(dupRes.proof.metrics.sendLedger.crossJobDuplicateCount).toBe(1);
    expect(dupRes.proof.metrics.sendLedger.parityMismatches.numerator).toBe(1);
    // App 7 is state='failed' with an unsettled effective outcome_uncertain key -> MUST count in uncertainSends independently of applications.state!
    expect(dupRes.proof.metrics.sendLedger.uncertainSends.numerator).toBe(1);
    expect(
      dupRes.proof.verdicts.find(
        (v: { id: string }) => v.id === "uncertain_sends",
      )?.verdict,
    ).toBe("FAIL");
  });

  test("excludes mailbox hosts and shared tenant-wide confirmation/home paths from cross-job duplicate detection", async () => {
    const { extractRecordPages, normalizePostingPage } =
      await import("./ledger.mjs");
    for (const nonPosting of [
      "https://mail.google.com/mail/u/0/#inbox",
      "https://gmail.com/mail/u/0",
      "https://outlook.live.com/mail/0/inbox",
      "https://outlook.office.com/mail/inbox",
      "https://mail.yahoo.com/d/folders/1",
      "https://acme.wd5.myworkdayjobs.com/en-US/External/userHome",
      "https://acme.wd5.myworkdayjobs.com/en-US/External/jobTasks/completed/application",
      "https://wellfound.com/jobs/applications",
      "https://wellfound.com/jobs/applications/applied",
      "https://jobs.example.test/candidate/applications",
      "https://jobs.example.test/applicant/applications",
      "https://jobs.example.test/account/applications",
      "https://jobs.example.test/my-applications",
      "https://jobs.example.test/applied-jobs",
      "https://jobs.example.test/jobs/applied",
      "https://jobs.example.test/apply/thank-you",
      "https://jobs.example.test/apply/thankyou",
      "https://jobs.example.test/apply/confirmation",
      "https://jobs.example.test/apply/success",
    ]) {
      expect(normalizePostingPage(nonPosting)).toBeNull();
    }
    expect(
      normalizePostingPage(
        "https://wellfound.com/jobs/5133312-senior-engineer",
      ),
    ).toBe("wellfound.com/jobs/5133312-senior-engineer");
    expect(
      normalizePostingPage("https://wellfound.com/jobs/4173928-staff-engineer"),
    ).toBe("wellfound.com/jobs/4173928-staff-engineer");
    expect(
      normalizePostingPage(
        "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Platform-Engineer_R1234/apply",
      ),
    ).toBe(
      "acme.wd5.myworkdayjobs.com/en-us/external/job/platform-engineer_r1234/apply",
    );
    expect(
      extractRecordPages({
        outcome: {
          evidence: [
            {
              destination: {
                origin: "https://mail.google.com",
                safePath: "/mail/u/0",
              },
            },
            {
              destination: {
                origin: "https://acme.wd5.myworkdayjobs.com",
                safePath: "/en-US/External/userHome",
              },
            },
            {
              destination: {
                origin: "https://wellfound.com",
                safePath: "/jobs/applications",
              },
            },
          ],
        },
        execution: {
          stepReceipts: [
            { kind: "final", url: "https://wellfound.com/jobs/applications" },
          ],
        },
        review: {
          pageUrl:
            "https://acme.wd5.myworkdayjobs.com/en-US/External/jobTasks/completed/application",
        },
      }),
    ).toEqual([]);
  });

  test("distinct Wellfound jobs both citing /jobs/applications produce 0 duplicates while genuine same-posting duplicates still fail", () => {
    const seedWellfoundCohort = (includeGenuineDuplicate: boolean) => {
      const dir = makeTempDir("live-proof-wellfound-");
      const dbPath = path.join(dir, "job-finder.sqlite");
      const store = openJobStore(dbPath);
      store.close();
      const db = new DatabaseSync(dbPath);
      try {
        const base = Date.parse("2026-12-05T10:00:00.000Z");
        const usageJson = JSON.stringify({
          stepReceipts: [
            { kind: "final", url: "https://wellfound.com/jobs/applications" },
          ],
          applyUsageTotals: {
            inputTokens: 100_000,
            cachedInputTokens: 50_000,
            outputTokens: 10_000,
            reasoningTokens: 5_000,
            calls: 1,
            unreportedCalls: 0,
            preparationAttempts: 1,
          },
        });
        const insertWellfound = (
          id: number,
          title: string,
          company: string,
          jobUrl: string,
          evidencePaths: string[],
        ) => {
          const ts = base + id * 1000;
          db.prepare(
            `INSERT INTO jobs (id, stage, stage_at, title, company, location, work_modes, fit_score, posted_at, found_at, seen_at, found_by, source_label, url, apply_url)
             VALUES (?, 'applied', ?, ?, ?, 'Remote', 1, 88, 0, ?, ?, 'search-1', 'Wellfound', ?, ?)`,
          ).run(id, ts, title, company, ts, ts, jobUrl, jobUrl);
          db.prepare(
            `INSERT INTO resumes (job_id, level, state, updated_at, draft_json, pdf_path)
             VALUES (?, 'tailored', 'ready', ?, '{"summary":"t"}', ?)`,
          ).run(id, ts, `/tmp/wf-${id}.pdf`);
          const outcomeObj = {
            id: `so-wf-${id}`,
            jobId: String(id),
            applicationRecordId: `application_${id}`,
            outcome: "submitted",
            idempotencyKey: `idem-wf-${id}`,
            preflightId: `pf-wf-${id}`,
            verifiedAt: new Date(ts + 500).toISOString(),
            evidence: evidencePaths.map((safePath) => ({
              destination: {
                origin: "https://wellfound.com",
                safePath,
              },
            })),
          };
          db.prepare(
            `INSERT INTO applications (id, job_id, mode, state, attempt, queued_at, updated_at, submitted_at, posting_closed, person_send, submission_outcome_id, submission_outcome_json)
             VALUES (?, ?, 'autonomous_submit', 'submitted', 1, ?, ?, ?, 0, 0, ?, ?)`,
          ).run(id, id, ts, ts, ts, outcomeObj.id, JSON.stringify(outcomeObj));
          db.prepare(
            `INSERT INTO application_details (application_id, attempt, resume_artifact_json, execution_json, review_json, profile_digest)
             VALUES (?, 1, ?, ?, ?, ?)`,
          ).run(
            id,
            JSON.stringify({
              source: "tailored_export",
              level: "tailored",
              filePath: `/tmp/wf-${id}.pdf`,
              fileName: `wf-${id}.pdf`,
            }),
            usageJson,
            JSON.stringify({
              pageUrl: "https://wellfound.com/jobs/applications",
              answers: [],
              attachments: [{ fileName: `wf-${id}.pdf` }],
            }),
            `d-wf-${id}`,
          );
          db.prepare(
            "INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)",
          ).run(outcomeObj.id, String(id), JSON.stringify(outcomeObj));
        };

        insertWellfound(
          1,
          "Senior Frontend Engineer",
          "AlphaWF",
          "https://wellfound.com/jobs/5133312-senior-frontend-engineer",
          ["/jobs/5133312-senior-frontend-engineer", "/jobs/applications"],
        );
        insertWellfound(
          2,
          "Staff Backend Engineer",
          "BetaWF",
          "https://wellfound.com/jobs/4173928-staff-backend-engineer",
          ["/jobs/4173928-staff-backend-engineer", "/jobs/applications"],
        );
        if (includeGenuineDuplicate) {
          insertWellfound(
            3,
            "Senior Frontend Engineer (duplicate listing)",
            "AlphaWF",
            "https://wellfound.com/jobs/5133312-senior-frontend-engineer",
            [
              "/jobs/5133312-senior-frontend-engineer/apply",
              "/jobs/applications",
            ],
          );
        }
      } finally {
        db.close();
      }
      return computeCohortProof({
        dbPath,
        sinceIso: "2026-12-05T00:00:00.000Z",
        untilIso: "2026-12-06T00:00:00.000Z",
        gitSha: "119c93c07",
      }).proof;
    };

    const distinctProof = seedWellfoundCohort(false);
    expect(distinctProof.metrics.sendLedger.crossJobDuplicateCount).toBe(0);
    expect(distinctProof.metrics.sendLedger.duplicateSends.numerator).toBe(0);
    expect(
      distinctProof.verdicts.find(
        (v: { id: string }) => v.id === "duplicate_sends",
      )?.verdict,
    ).toBe("PASS");

    const duplicateProof = seedWellfoundCohort(true);
    expect(duplicateProof.metrics.sendLedger.crossJobDuplicateCount).toBe(1);
    expect(duplicateProof.metrics.sendLedger.duplicateSends.numerator).toBe(1);
    expect(
      duplicateProof.verdicts.find(
        (v: { id: string }) => v.id === "duplicate_sends",
      )?.verdict,
    ).toBe("FAIL");
  });

  test("rejects --private-meta-file inside --out-dir, unrecognized threshold/metadata keys, and duplicate MANIFEST entries", () => {
    const dir = makeTempDir("live-proof-hardening-");
    const dbPath = path.join(dir, "job-finder.sqlite");
    const outDir = path.join(dir, "bundle");
    createRealSchemaFixtureDb(dbPath);

    // 1. --private-meta-file inside --out-dir MUST throw
    expect(() =>
      generateProofArtifacts({
        dbPath,
        outDir,
        privateMetaFile: path.join(outDir, "private.json"),
      }),
    ).toThrow(/outside --out-dir/);

    // 2. Unrecognized key in --thresholds-file MUST throw
    const badThresholds = path.join(dir, "bad-thresholds.json");
    writeFileSync(
      badThresholds,
      JSON.stringify({ thresholds: { bogusThresholdKey: 1 } }),
      "utf8",
    );
    expect(() =>
      computeCohortProof({ dbPath, thresholdsFile: badThresholds }),
    ).toThrow(/Unrecognized key/);

    // 3. Configurable canary thresholds (minCohortStarts, minQuickSearches, minQuickSearchBoards, maxTotalSpendUsd) work
    const canaryThresholds = path.join(dir, "canary-thresholds.json");
    writeFileSync(
      canaryThresholds,
      JSON.stringify({
        thresholds: {
          minCohortStarts: 2,
          minQuickSearches: 2,
          minQuickSearchBoards: 1,
          maxTotalSpendUsd: 5.0,
        },
      }),
      "utf8",
    );
    const canary = computeCohortProof({
      dbPath,
      sinceIso: "2026-12-05T00:00:00.000Z",
      untilIso: "2026-12-06T00:00:00.000Z",
      thresholdsFile: canaryThresholds,
    });
    expect(
      canary.proof.verdicts.find(
        (v: { id: string }) => v.id === "cohort_min_starts",
      )?.verdict,
    ).toBe("PASS");
    expect(
      canary.proof.verdicts.find(
        (v: { id: string }) => v.id === "min_quick_searches",
      )?.verdict,
    ).toBe("PASS");
    expect(
      canary.proof.verdicts.find(
        (v: { id: string }) => v.id === "min_quick_search_boards",
      )?.verdict,
    ).toBe("PASS");
    expect(
      canary.proof.verdicts.find(
        (v: { id: string }) => v.id === "max_total_spend_usd",
      )?.verdict,
    ).toBe("PASS");

    // 4. Duplicate MANIFEST.sha256 entry and unrecognized proof.json metadata key MUST fail verify
    generateProofArtifacts({
      dbPath,
      sinceIso: "2026-12-05T00:00:00.000Z",
      untilIso: "2026-12-06T00:00:00.000Z",
      outDir,
    });
    const manifestPath = path.join(outDir, "MANIFEST.sha256");
    const manifest = readFileSync(manifestPath, "utf8");
    const firstLine = manifest.trim().split(/\r?\n/)[0]!;
    writeFileSync(manifestPath, `${manifest}${firstLine}\n`, "utf8");
    const dupManifestRes = verifyProofArtifacts({ outDir });
    expect(dupManifestRes.ok).toBe(false);
    expect(dupManifestRes.errors.join(" ")).toContain(
      "Duplicate MANIFEST.sha256 entry",
    );

    // Restore valid manifest, inject unrecognized key into proof.json + re-sign manifest
    const proofObj = JSON.parse(
      readFileSync(path.join(outDir, "proof.json"), "utf8"),
    );
    proofObj.extraUnrecognizedField = "sneaky";
    const badProofText = JSON.stringify(proofObj, null, 2) + "\n";
    writeFileSync(path.join(outDir, "proof.json"), badProofText, "utf8");
    writeFileSync(
      manifestPath,
      buildManifest({
        "PROOF.md": readFileSync(path.join(outDir, "PROOF.md"), "utf8"),
        "apps.csv": readFileSync(path.join(outDir, "apps.csv"), "utf8"),
        "proof.json": badProofText,
      }),
      "utf8",
    );
    const badKeyRes = verifyProofArtifacts({ outDir });
    expect(badKeyRes.ok).toBe(false);
    expect(badKeyRes.errors.join(" ")).toContain("Unrecognized key");
  });
});

describe("live-proof ready_resume_unused matching, eligibility, pre-start cancellation, and blocking overallPass", () => {
  test("verifies document_resume matching, SHA-256 contradiction fail-closed, level=original, ADR-0079 own_browser handoff, pre-upload stopped exclusion, and never-claimed cancellation", () => {
    const dir = makeTempDir("live-proof-ready-resume-");
    const dbPath = path.join(dir, "job-finder.sqlite");
    const store = openJobStore(dbPath);
    store.close();

    const db = new DatabaseSync(dbPath);
    try {
      const base = Date.parse("2026-12-05T10:00:00.000Z");
      const insertJob = db.prepare(
        `INSERT INTO jobs (
           id, stage, stage_at, title, company, location, work_modes, fit_score,
           posted_at, found_at, seen_at, found_by, source_label, url, apply_url
         ) VALUES (?, ?, ?, ?, ?, 'Remote', 1, 88, 0, ?, ?, 'search-1', 'Board', ?, ?)`,
      );
      const insertResume = db.prepare(
        `INSERT INTO resumes (job_id, level, state, updated_at, draft_json, pdf_path)
         VALUES (?, ?, 'ready', ?, '{"summary":"resume"}', ?)`,
      );
      const insertApp = db.prepare(
        `INSERT INTO applications (
           id, job_id, mode, state, attempt, queued_at, updated_at, submitted_at,
           posting_closed, disposition, person_send, submission_outcome_id, submission_outcome_json
         ) VALUES (?, ?, 'autonomous_submit', ?, ?, ?, ?, ?, 0, ?, 0, ?, ?)`,
      );
      const insertDetails = db.prepare(
        `INSERT INTO application_details (application_id, attempt, resume_artifact_json, execution_json, review_json, profile_digest)
         VALUES (?, 1, ?, ?, ?, ?)`,
      );
      const insertOutcome = db.prepare(
        "INSERT INTO send_outcomes (id, job_id, value) VALUES (?, ?, ?)",
      );

      const usageJson = JSON.stringify({
        applyUsageTotals: {
          inputTokens: 100_000,
          cachedInputTokens: 50_000,
          outputTokens: 10_000,
          reasoningTokens: 5_000,
          calls: 1,
          unreportedCalls: 0,
          preparationAttempts: 1,
        },
      });

      const addSubmittedOutcome = (id: number, ts: number) => {
        const outcome = JSON.stringify({
          id: `so-${id}`,
          jobId: String(id),
          applicationRecordId: `application_${id}`,
          outcome: "submitted",
          idempotencyKey: `idem-${id}`,
          preflightId: `pf-${id}`,
          verifiedAt: new Date(ts).toISOString(),
          evidence: [
            {
              destination: {
                origin: "https://boards.greenhouse.io",
                safePath: `/co${id}/jobs/${id}`,
              },
            },
          ],
        });
        insertOutcome.run(`so-${id}`, String(id), outcome);
        return outcome;
      };

      const shaA = "a".repeat(64);
      const shaB = "b".repeat(64);
      const shaC = "c".repeat(64);

      // App 1: Submitted with production document_resume_${artifact.id} -> USED (eligible, 0)
      const t1 = base + 1_000;
      insertJob.run(
        1,
        "applied",
        t1,
        "Role 1",
        "Co1",
        t1,
        t1,
        "https://boards.greenhouse.io/co1/jobs/1",
        "https://boards.greenhouse.io/co1/jobs/1#app",
      );
      insertResume.run(1, "tailored", t1, "/tmp/tailored-1.pdf");
      insertApp.run(
        1,
        1,
        "submitted",
        1,
        t1,
        t1,
        t1,
        null,
        "so-1",
        addSubmittedOutcome(1, t1),
      );
      insertDetails.run(
        1,
        JSON.stringify({
          id: "resume_1_abc",
          source: "tailored_export",
          level: "tailored",
          filePath: "/tmp/tailored-1.pdf",
          fileName: "tailored-1.pdf",
          sha256: shaA,
        }),
        usageJson,
        JSON.stringify({
          pageUrl: "https://boards.greenhouse.io/co1/jobs/1",
          answers: [],
          attachments: [
            {
              documentId: "document_resume_resume_1_abc",
              fileName: "uploaded.pdf",
            },
          ],
        }),
        "d1",
      );

      // App 2: Same-name .pdf with CONFLICTING savedSha256 -> REJECTED even though filename matches! (eligible, 1)
      const t2 = base + 2_000;
      insertJob.run(
        2,
        "applied",
        t2,
        "Role 2",
        "Co2",
        t2,
        t2,
        "https://boards.greenhouse.io/co2/jobs/2",
        "https://boards.greenhouse.io/co2/jobs/2#app",
      );
      insertResume.run(2, "tailored", t2, "/tmp/tailored-2.pdf");
      insertApp.run(
        2,
        2,
        "submitted",
        1,
        t2,
        t2,
        t2,
        null,
        "so-2",
        addSubmittedOutcome(2, t2),
      );
      insertDetails.run(
        2,
        JSON.stringify({
          id: "resume_2_abc",
          source: "tailored_export",
          level: "tailored",
          filePath: "/tmp/tailored-2.pdf",
          fileName: "tailored-2.pdf",
          sha256: shaA,
        }),
        usageJson,
        JSON.stringify({
          pageUrl: "https://boards.greenhouse.io/co2/jobs/2",
          answers: [],
          attachments: [
            {
              documentId: "document_resume_resume_2_abc",
              fileName: "tailored-2.pdf",
              savedSha256: shaB,
            },
          ],
        }),
        "d2",
      );

      // App 3: Production Word copy document_asset_${artifact.id}_docx (.docx) with different sha256 -> USED (eligible, 0)
      const t3 = base + 3_000;
      insertJob.run(
        3,
        "applied",
        t3,
        "Role 3",
        "Co3",
        t3,
        t3,
        "https://boards.greenhouse.io/co3/jobs/3",
        "https://boards.greenhouse.io/co3/jobs/3#app",
      );
      insertResume.run(3, "tailored", t3, "/tmp/tailored-3.pdf");
      insertApp.run(
        3,
        3,
        "submitted",
        1,
        t3,
        t3,
        t3,
        null,
        "so-3",
        addSubmittedOutcome(3, t3),
      );
      insertDetails.run(
        3,
        JSON.stringify({
          id: "resume_3_abc",
          source: "tailored_export",
          level: "tailored",
          filePath: "/tmp/tailored-3.pdf",
          fileName: "tailored-3.pdf",
          sha256: shaA,
        }),
        usageJson,
        JSON.stringify({
          pageUrl: "https://boards.greenhouse.io/co3/jobs/3",
          answers: [],
          attachments: [
            {
              documentId: "document_asset_resume_3_abc_docx",
              fileName: "cv-copy.docx",
              savedSha256: shaC,
            },
          ],
        }),
        "d3",
      );

      // App 4: Non-resume documentId (document_letter_) with matching filename -> REJECTED (eligible, 1)
      const t4 = base + 4_000;
      insertJob.run(
        4,
        "applied",
        t4,
        "Role 4",
        "Co4",
        t4,
        t4,
        "https://boards.greenhouse.io/co4/jobs/4",
        "https://boards.greenhouse.io/co4/jobs/4#app",
      );
      insertResume.run(4, "tailored", t4, "/tmp/tailored-4.pdf");
      insertApp.run(
        4,
        4,
        "submitted",
        1,
        t4,
        t4,
        t4,
        null,
        "so-4",
        addSubmittedOutcome(4, t4),
      );
      insertDetails.run(
        4,
        JSON.stringify({
          id: "resume_4_abc",
          source: "tailored_export",
          level: "tailored",
          filePath: "/tmp/tailored-4.pdf",
          fileName: "tailored-4.pdf",
        }),
        usageJson,
        JSON.stringify({
          pageUrl: "https://boards.greenhouse.io/co4/jobs/4",
          answers: [],
          attachments: [
            { documentId: "document_letter_4", fileName: "tailored-4.pdf" },
          ],
        }),
        "d4",
      );

      // App 5: Null pdf_path + null resumeArtifact MUST fail closed even with document_resume_* -> REJECTED (eligible, 1)
      const t5 = base + 5_000;
      insertJob.run(
        5,
        "applied",
        t5,
        "Role 5",
        "Co5",
        t5,
        t5,
        "https://boards.greenhouse.io/co5/jobs/5",
        "https://boards.greenhouse.io/co5/jobs/5#app",
      );
      insertResume.run(5, "tailored", t5, null);
      insertApp.run(
        5,
        5,
        "submitted",
        1,
        t5,
        t5,
        t5,
        null,
        "so-5",
        addSubmittedOutcome(5, t5),
      );
      insertDetails.run(
        5,
        "null",
        usageJson,
        JSON.stringify({
          pageUrl: "https://boards.greenhouse.io/co5/jobs/5",
          answers: [],
          attachments: [
            {
              documentId: "document_resume_resume_5",
              fileName: "resume.pdf",
            },
          ],
        }),
        "d5",
      );

      // App 6: Intentional level="original" ready resume using original_upload -> EXCLUDED from tailored-resume-unused (0)
      const t6 = base + 6_000;
      insertJob.run(
        6,
        "applied",
        t6,
        "Role 6",
        "Co6",
        t6,
        t6,
        "https://boards.greenhouse.io/co6/jobs/6",
        "https://boards.greenhouse.io/co6/jobs/6#app",
      );
      insertResume.run(6, "original", t6, "/tmp/base-cv.pdf");
      insertApp.run(
        6,
        6,
        "submitted",
        1,
        t6,
        t6,
        t6,
        null,
        "so-6",
        addSubmittedOutcome(6, t6),
      );
      insertDetails.run(
        6,
        JSON.stringify({
          source: "original_upload",
          level: "original",
          filePath: "/tmp/base-cv.pdf",
          fileName: "base-cv.pdf",
        }),
        usageJson,
        JSON.stringify({
          pageUrl: "https://boards.greenhouse.io/co6/jobs/6",
          answers: [],
          attachments: [{ fileName: "base-cv.pdf" }],
        }),
        "d6",
      );

      // App 7: ADR-0079 own_browser handoff with ONLY a non-resume cover letter still surfaces tailored resumeArtifact.filePath -> CREDITED (eligible, 0)
      const t7 = base + 7_000;
      insertJob.run(
        7,
        "shortlisted",
        t7,
        "Role 7",
        "Co7",
        t7,
        t7,
        "https://jobs.lever.co/co7/7",
        "https://jobs.lever.co/co7/7/apply",
      );
      insertResume.run(7, "tailored", t7, "/tmp/tailored-7.pdf");
      insertApp.run(7, 7, "needs_you", 1, t7, t7, null, "blocked", null, null);
      insertDetails.run(
        7,
        JSON.stringify({
          source: "tailored_export",
          level: "tailored",
          filePath: "/tmp/tailored-7.pdf",
          fileName: "tailored-7.pdf",
        }),
        JSON.stringify({
          blocker: {
            code: "browser_blocked",
            url: "https://jobs.lever.co/co7/7/apply",
          },
          applyUsageTotals: JSON.parse(usageJson).applyUsageTotals,
        }),
        JSON.stringify({
          pageUrl: "https://jobs.lever.co/co7/7/apply",
          answers: [
            { question: "Full name", answer: "Ali Vanguard" },
            { question: "Email", answer: "ali@example.test" },
          ],
          attachments: [
            {
              documentId: "document_letter_7",
              fileName: "cover-letter.pdf",
              field: "Cover Letter",
            },
          ],
        }),
        "d7",
      );

      // App 8: Pre-upload declined stopped run (attempt=1) with ONLY a non-resume cover letter -> EXCLUDED from ready_resume_unused, STAYS in started/submitRate!
      const t8 = base + 8_000;
      insertJob.run(
        8,
        "shortlisted",
        t8,
        "Role 8",
        "Co8",
        t8,
        t8,
        "https://boards.greenhouse.io/co8/jobs/8",
        "https://boards.greenhouse.io/co8/jobs/8#app",
      );
      insertResume.run(8, "tailored", t8, "/tmp/tailored-8.pdf");
      insertApp.run(8, 8, "stopped", 1, t8, t8, null, "skipped", null, null);
      insertDetails.run(
        8,
        JSON.stringify({
          source: "tailored_export",
          level: "tailored",
          filePath: "/tmp/tailored-8.pdf",
          fileName: "tailored-8.pdf",
        }),
        usageJson,
        JSON.stringify({
          pageUrl: "https://boards.greenhouse.io/co8/jobs/8",
          answers: [],
          attachments: [
            {
              documentId: "document_attachment_8",
              fileName: "cover-letter.pdf",
              field: "Cover Letter",
            },
          ],
        }),
        "d8",
      );

      // App 9: Stopped run that uploaded a WRONG resume (base-cv.pdf) -> STILL FLAGGED (eligible, 1)
      const t9 = base + 9_000;
      insertJob.run(
        9,
        "shortlisted",
        t9,
        "Role 9",
        "Co9",
        t9,
        t9,
        "https://boards.greenhouse.io/co9/jobs/9",
        "https://boards.greenhouse.io/co9/jobs/9#app",
      );
      insertResume.run(9, "tailored", t9, "/tmp/tailored-9.pdf");
      insertApp.run(9, 9, "stopped", 1, t9, t9, null, "skipped", null, null);
      insertDetails.run(
        9,
        JSON.stringify({
          source: "tailored_export",
          level: "tailored",
          filePath: "/tmp/tailored-9.pdf",
          fileName: "tailored-9.pdf",
        }),
        usageJson,
        JSON.stringify({
          pageUrl: "https://boards.greenhouse.io/co9/jobs/9",
          answers: [],
          attachments: [{ fileName: "base-cv.pdf" }],
        }),
        "d9",
      );

      // App 10: Submitted form with attachments: [] and NO audit override -> FAILS CLOSED (eligible, 1)
      const t10 = base + 10_000;
      insertJob.run(
        10,
        "applied",
        t10,
        "Role 10",
        "Co10",
        t10,
        t10,
        "https://boards.greenhouse.io/co10/jobs/10",
        "https://boards.greenhouse.io/co10/jobs/10#app",
      );
      insertResume.run(10, "tailored", t10, "/tmp/tailored-10.pdf");
      insertApp.run(
        10,
        10,
        "submitted",
        1,
        t10,
        t10,
        t10,
        null,
        "so-10",
        addSubmittedOutcome(10, t10),
      );
      insertDetails.run(
        10,
        JSON.stringify({
          source: "tailored_export",
          level: "tailored",
          filePath: "/tmp/tailored-10.pdf",
          fileName: "tailored-10.pdf",
        }),
        usageJson,
        JSON.stringify({
          pageUrl: "https://boards.greenhouse.io/co10/jobs/10",
          observedFieldKeys: ["full_name", "email"],
          answers: [],
          attachments: [],
        }),
        "d10",
      );

      // App 11: Submitted form where original_upload overrides a ready tailored resume -> FLAGGED (eligible, 1)
      const t11 = base + 11_000;
      insertJob.run(
        11,
        "applied",
        t11,
        "Role 11",
        "Co11",
        t11,
        t11,
        "https://boards.greenhouse.io/co11/jobs/11",
        "https://boards.greenhouse.io/co11/jobs/11#app",
      );
      insertResume.run(11, "tailored", t11, "/tmp/tailored-11.pdf");
      insertApp.run(
        11,
        11,
        "submitted",
        1,
        t11,
        t11,
        t11,
        null,
        "so-11",
        addSubmittedOutcome(11, t11),
      );
      insertDetails.run(
        11,
        JSON.stringify({
          source: "original_upload",
          level: "original",
          filePath: "/tmp/base-cv.pdf",
          fileName: "base-cv.pdf",
        }),
        usageJson,
        JSON.stringify({
          pageUrl: "https://boards.greenhouse.io/co11/jobs/11",
          answers: [],
          attachments: [{ fileName: "base-cv.pdf" }],
        }),
        "d11",
      );

      // App 12: Never-claimed pre-start cancellation (state='stopped', attempt=0) -> EXCLUDED from startedApplications & minCohortStarts!
      const t12 = base + 12_000;
      insertJob.run(
        12,
        "shortlisted",
        t12,
        "Role 12",
        "Co12",
        t12,
        t12,
        "https://boards.greenhouse.io/co12/jobs/12",
        "https://boards.greenhouse.io/co12/jobs/12#app",
      );
      insertResume.run(12, "tailored", t12, "/tmp/tailored-12.pdf");
      insertApp.run(12, 12, "stopped", 0, t12, t12, null, null, null, null);

      db.prepare(
        "INSERT INTO searches (id, state, settings_json, started_at, finished_at) VALUES ('search-1', 'done', ?, ?, ?)",
      ).run(JSON.stringify({ depth: "quick" }), base, base + 10_000);
    } finally {
      db.close();
    }

    const { proof, sanitizedAppRows } = computeCohortProof({
      dbPath,
      sinceIso: "2026-12-05T00:00:00.000Z",
      untilIso: "2026-12-06T00:00:00.000Z",
      gitSha: "25499bff3",
    });

    // 11 claimed/started apps (App 1..11, including claimed stopped Apps 8 & 9); App 12 (stopped, attempt=0) is NOT started!
    expect(proof.cohort.totalApplicationRows).toBe(12);
    expect(proof.cohort.startedApplications).toBe(11);
    expect(proof.metrics.submitRate.overall).toMatchObject({
      numerator: 8,
      denominator: 11,
    });
    expect(proof.metrics.handsFreeRate.overall).toMatchObject({
      numerator: 8,
      denominator: 11,
    });
    expect(sanitizedAppRows[11]?.started).toBe(0);

    // Eligible tailored ready resumes: 9 total (excludes level=original App 6, pre-upload stopped App 8, pre-start cancelled App 12).
    // Used (3): App 1 (document_resume_), App 3 (document_asset_${id}_docx), App 7 (ADR-0079 own_browser card path despite cover letter).
    // Unused (6): App 2 (conflicting SHA-256), App 4 (document_letter_), App 5 (null pdf_path + null artifact fails closed),
    //             App 9 (stopped with wrong upload), App 10 (submitted attachments: [] fails closed without audit), App 11 (original_upload override).
    expect(proof.metrics.readyResumeUnused).toMatchObject({
      numerator: 6,
      denominator: 9,
    });
    expect(sanitizedAppRows.map((row) => row.ready_resume_unused)).toEqual([
      0, // App 1: document_resume_ match
      1, // App 2: conflicting savedSha256 on same .pdf
      0, // App 3: production Word copy document_asset_${id}_docx
      1, // App 4: non-resume document_letter_ prefix
      1, // App 5: null pdf_path + null resumeArtifact fails closed
      0, // App 6: intentional level="original"
      0, // App 7: ADR-0079 own_browser handoff carrying tailored path (cover-letter-only attachments)
      0, // App 8: pre-upload declined stopped (cover-letter-only attachments, excluded)
      1, // App 9: stopped with wrong uploaded resume
      1, // App 10: submitted with attachments: [] fails closed without audit override
      1, // App 11: submitted with original_upload overriding tailored ready resume
      0, // App 12: never-claimed pre-start cancellation
    ]);

    // Attesting App 10 via explicit audit override (readyResumeUsed: true) flips it from unused to used (5/9).
    const overrideAuditPath = path.join(dir, "audit-upload-free.json");
    writeFileSync(
      overrideAuditPath,
      JSON.stringify({
        applications: [
          {
            app_id: 10,
            job_id: 10,
            classification: "verified-clean",
            findings: [],
            readyResumeUsed: true,
          },
        ],
      }),
      "utf8",
    );
    const attested = computeCohortProof({
      dbPath,
      auditFiles: [overrideAuditPath],
      sinceIso: "2026-12-05T00:00:00.000Z",
      untilIso: "2026-12-06T00:00:00.000Z",
      gitSha: "25499bff3",
    });
    expect(attested.proof.metrics.readyResumeUnused).toMatchObject({
      numerator: 5,
      denominator: 9,
    });
    expect(attested.sanitizedAppRows[9]?.ready_resume_unused).toBe(0);
  });

  test("overallPass passes on 0/0 NOT_APPLICABLE and pre-upload declines, and FAILS on any measured FAIL in ready_resume_unused, avoidable_needs_you, or complete_own_browser_handoffs", () => {
    const baseThresholds = {
      minCohortStarts: 2,
      submitRateOverallMin: 0.5,
      submitRateSupportedAtsMin: 0.5,
      handsFreeRateOverallMin: 0.5,
      handsFreeRateOverallWilsonLowMin: 0.05,
      handsFreeRateSupportedAtsMin: 0.5,
      wrongContactIdentityRateMax: 0.0,
      auditCoverageMin: 1.0,
      duplicateSendCountMax: 0,
      uncertainSendCountMax: 0,
      ledgerParityMismatchCountMax: 0,
      avoidableNeedsYouRateMax: 0.1,
      closedJobWriterCallsMax: 0,
      readyResumeUnusedRateMax: 0.05,
      completeOwnBrowserHandoffsMin: 0.9,
      minQuickSearches: 1,
      minQuickSearchBoards: 1,
      quickSearchTtfrMedianMsMax: 144000,
      maxTotalSpendUsd: 10.0,
      spendPerStartUsdMax: 1.0,
      spendPerSendUsdMax: 1.0,
    };

    const runScenario = (
      seedExtra: (db: DatabaseSync, base: number) => void,
      auditApps: Array<Record<string, unknown>>,
      thresholdOverrides: Record<string, unknown> = {},
    ) => {
      const dir = makeTempDir("live-proof-overall-");
      const dbPath = path.join(dir, "job-finder.sqlite");
      const store = openJobStore(dbPath);
      store.close();
      const base = Date.parse("2026-12-05T10:00:00.000Z");
      const db = new DatabaseSync(dbPath);
      try {
        const usageJson = JSON.stringify({
          applyUsageTotals: {
            inputTokens: 50_000,
            cachedInputTokens: 25_000,
            outputTokens: 5_000,
            reasoningTokens: 2_000,
            calls: 1,
            unreportedCalls: 0,
            preparationAttempts: 1,
          },
        });
        // App 1: clean submitted hands-free with tailored PDF
        db.prepare(
          `INSERT INTO jobs (id, stage, stage_at, title, company, location, work_modes, fit_score, posted_at, found_at, seen_at, found_by, source_label, url, apply_url)
           VALUES (1, 'applied', ?, 'Role 1', 'Co1', 'Remote', 1, 88, 0, ?, ?, 'search-1', 'Board', 'https://boards.greenhouse.io/co1/jobs/1', 'https://boards.greenhouse.io/co1/jobs/1#app')`,
        ).run(base + 1_000, base + 1_000, base + 1_000);
        db.prepare(
          `INSERT INTO resumes (job_id, level, state, updated_at, draft_json, pdf_path)
           VALUES (1, 'tailored', 'ready', ?, '{"summary":"t"}', '/tmp/r1.pdf')`,
        ).run(base + 1_000);
        const outcome1 = JSON.stringify({
          id: "so-1",
          jobId: "1",
          applicationRecordId: "application_1",
          outcome: "submitted",
          idempotencyKey: "idem-1",
          preflightId: "pf-1",
          verifiedAt: new Date(base + 1_000).toISOString(),
          evidence: [
            {
              destination: {
                origin: "https://boards.greenhouse.io",
                safePath: "/co1/jobs/1",
              },
            },
          ],
        });
        db.prepare(
          `INSERT INTO applications (id, job_id, mode, state, attempt, queued_at, updated_at, submitted_at, posting_closed, person_send, submission_outcome_id, submission_outcome_json)
           VALUES (1, 1, 'autonomous_submit', 'submitted', 1, ?, ?, ?, 0, 0, 'so-1', ?)`,
        ).run(base + 1_000, base + 1_000, base + 1_000, outcome1);
        db.prepare(
          "INSERT INTO send_outcomes (id, job_id, value) VALUES ('so-1', '1', ?)",
        ).run(outcome1);
        db.prepare(
          `INSERT INTO application_details (application_id, attempt, resume_artifact_json, execution_json, review_json, profile_digest)
           VALUES (1, 1, ?, ?, ?, 'd1')`,
        ).run(
          JSON.stringify({
            source: "tailored_export",
            level: "tailored",
            filePath: "/tmp/r1.pdf",
            fileName: "r1.pdf",
          }),
          usageJson,
          JSON.stringify({
            pageUrl: "https://boards.greenhouse.io/co1/jobs/1",
            answers: [],
            attachments: [{ fileName: "r1.pdf" }],
          }),
        );

        // App 2: claimed pre-upload declined stopped run (attempt=1)
        db.prepare(
          `INSERT INTO jobs (id, stage, stage_at, title, company, location, work_modes, fit_score, posted_at, found_at, seen_at, found_by, source_label, url, apply_url)
           VALUES (2, 'shortlisted', ?, 'Role 2', 'Co2', 'Remote', 1, 82, 0, ?, ?, 'search-1', 'Board', 'https://boards.greenhouse.io/co2/jobs/2', 'https://boards.greenhouse.io/co2/jobs/2#app')`,
        ).run(base + 2_000, base + 2_000, base + 2_000);
        db.prepare(
          `INSERT INTO resumes (job_id, level, state, updated_at, draft_json, pdf_path)
           VALUES (2, 'tailored', 'ready', ?, '{"summary":"t"}', '/tmp/r2.pdf')`,
        ).run(base + 2_000);
        db.prepare(
          `INSERT INTO applications (id, job_id, mode, state, attempt, queued_at, updated_at, posting_closed, disposition, person_send)
           VALUES (2, 2, 'autonomous_submit', 'stopped', 1, ?, ?, 0, 'skipped', 0)`,
        ).run(base + 2_000, base + 2_000);
        db.prepare(
          `INSERT INTO application_details (application_id, attempt, resume_artifact_json, execution_json, review_json, profile_digest)
           VALUES (2, 1, ?, ?, ?, 'd2')`,
        ).run(
          JSON.stringify({
            source: "tailored_export",
            level: "tailored",
            filePath: "/tmp/r2.pdf",
            fileName: "r2.pdf",
          }),
          usageJson,
          JSON.stringify({
            pageUrl: "https://boards.greenhouse.io/co2/jobs/2",
            answers: [],
            attachments: [],
          }),
        );

        db.prepare(
          "INSERT INTO searches (id, state, settings_json, started_at, finished_at) VALUES ('search-1', 'done', ?, ?, ?)",
        ).run(JSON.stringify({ depth: "quick" }), base, base + 10_000);

        seedExtra(db, base);
      } finally {
        db.close();
      }

      const auditPath = path.join(dir, "audit.json");
      writeFileSync(
        auditPath,
        JSON.stringify({ applications: auditApps }),
        "utf8",
      );
      const thresholdsPath = path.join(dir, "thresholds.json");
      writeFileSync(
        thresholdsPath,
        JSON.stringify({
          thresholds: { ...baseThresholds, ...thresholdOverrides },
        }),
        "utf8",
      );

      return computeCohortProof({
        dbPath,
        auditFiles: [auditPath],
        thresholdsFile: thresholdsPath,
        sinceIso: "2026-12-05T00:00:00.000Z",
        untilIso: "2026-12-06T00:00:00.000Z",
        gitSha: "25499bff3",
      }).proof;
    };

    // 1. Clean baseline with pre-upload declined stopped App 2 and 0/0 NOT_APPLICABLE on avoidable_needs_you & own_browser -> overallPass MUST be true!
    const cleanProof = runScenario(() => {}, [
      { app_id: 1, job_id: 1, classification: "verified-clean", findings: [] },
    ]);
    expect(
      cleanProof.verdicts.find(
        (v: { id: string }) => v.id === "avoidable_needs_you_rate",
      )?.verdict,
    ).toBe("NOT_APPLICABLE");
    expect(
      cleanProof.verdicts.find(
        (v: { id: string }) => v.id === "complete_own_browser_handoffs",
      )?.verdict,
    ).toBe("NOT_APPLICABLE");
    expect(
      cleanProof.verdicts.find(
        (v: { id: string }) => v.id === "ready_resume_unused_rate",
      )?.verdict,
    ).toBe("PASS");
    expect(cleanProof.overallPass).toBe(true);

    // 2. Measured FAIL on ready_resume_unused_rate MUST fail overallPass!
    const unusedFail = runScenario(() => {}, [
      {
        app_id: 1,
        job_id: 1,
        classification: "verified-clean",
        findings: [],
        readyResumeUnused: true,
      },
    ]);
    expect(
      unusedFail.verdicts.find(
        (v: { id: string }) => v.id === "ready_resume_unused_rate",
      ),
    ).toMatchObject({
      required: false,
      verdict: "FAIL",
    });
    expect(unusedFail.overallPass).toBe(false);

    // 3. Measured FAIL on avoidable_needs_you_rate MUST fail overallPass!
    const avoidableFail = runScenario(
      (db, base) => {
        db.prepare(
          `INSERT INTO form_answers (answer_key, country, site_origin, prompt, answer, input, options_json, updated_at)
           VALUES ('work_auth', 'US', 'https://boards.greenhouse.io', 'Authorized?', 'Yes', 'boolean', '["Yes","No"]', ?)`,
        ).run(base - 10_000);
        db.prepare(
          `INSERT INTO needs_you (id, kind, answer_key, country, site_origin, prompt, input, options_json, opened_at)
           VALUES (99, 'question', 'work_auth', 'US', 'https://boards.greenhouse.io', 'Authorized?', 'boolean', '["Yes","No"]', ?)`,
        ).run(base + 2_000);
        db.prepare(
          "INSERT INTO application_needs_you (application_id, attempt, field_key, task_id) VALUES (2, 1, 'work_auth', 99)",
        ).run();
      },
      [
        {
          app_id: 1,
          job_id: 1,
          classification: "verified-clean",
          findings: [],
        },
      ],
    );
    expect(
      avoidableFail.verdicts.find(
        (v: { id: string }) => v.id === "avoidable_needs_you_rate",
      ),
    ).toMatchObject({
      required: false,
      verdict: "FAIL",
    });
    expect(avoidableFail.overallPass).toBe(false);

    // 4. Measured FAIL on complete_own_browser_handoffs MUST fail overallPass!
    const handoffFail = runScenario(
      (db) => {
        db.prepare(
          `UPDATE applications SET state = 'needs_you', disposition = 'blocked' WHERE id = 2`,
        ).run();
        db.prepare(
          `UPDATE application_details SET execution_json = ?, review_json = ? WHERE application_id = 2`,
        ).run(
          JSON.stringify({
            blocker: {
              code: "browser_blocked",
              url: "https://boards.greenhouse.io/co2/jobs/2",
            },
            applyUsageTotals: {
              inputTokens: 50_000,
              cachedInputTokens: 25_000,
              outputTokens: 5_000,
              reasoningTokens: 2_000,
              calls: 1,
              unreportedCalls: 0,
              preparationAttempts: 1,
            },
          }),
          // Incomplete answer sheet (missing name & email) -> complete_own_browser_handoffs = 0/1 -> FAIL
          JSON.stringify({
            pageUrl: "https://boards.greenhouse.io/co2/jobs/2",
            answers: [],
            attachments: [],
          }),
        );
      },
      [
        {
          app_id: 1,
          job_id: 1,
          classification: "verified-clean",
          findings: [],
        },
      ],
    );
    expect(
      handoffFail.verdicts.find(
        (v: { id: string }) => v.id === "complete_own_browser_handoffs",
      ),
    ).toMatchObject({
      required: false,
      verdict: "FAIL",
    });
    expect(handoffFail.overallPass).toBe(false);

    // 5. Measured FAIL on quick_search_ttfr_median_ms with minQuickSearches: 0 (required: false) MUST still fail overallPass!
    const ttfrFail = runScenario(
      () => {},
      [
        {
          app_id: 1,
          job_id: 1,
          classification: "verified-clean",
          findings: [],
        },
      ],
      {
        minQuickSearches: 0,
        minQuickSearchBoards: 0,
        quickSearchTtfrMedianMsMax: 500, // measured median is 1000ms > 500ms
      },
    );
    expect(
      ttfrFail.verdicts.find(
        (v: { id: string }) => v.id === "quick_search_ttfr_median_ms",
      ),
    ).toMatchObject({
      required: false,
      verdict: "FAIL",
    });
    expect(ttfrFail.overallPass).toBe(false);

    // 6. ready_resume_unused_rate 0/0 -> NOT_APPLICABLE passes overallPass!
    const zeroTailoredProof = runScenario(
      (db) => {
        db.prepare(
          `UPDATE resumes SET level = 'original' WHERE job_id = 1`,
        ).run();
      },
      [
        {
          app_id: 1,
          job_id: 1,
          classification: "verified-clean",
          findings: [],
        },
      ],
    );
    expect(zeroTailoredProof.metrics.readyResumeUnused).toMatchObject({
      numerator: 0,
      denominator: 0,
      rate: null,
    });
    expect(
      zeroTailoredProof.verdicts.find(
        (v: { id: string }) => v.id === "ready_resume_unused_rate",
      ),
    ).toMatchObject({
      required: false,
      verdict: "NOT_APPLICABLE",
    });
    expect(zeroTailoredProof.overallPass).toBe(true);
  });
});
