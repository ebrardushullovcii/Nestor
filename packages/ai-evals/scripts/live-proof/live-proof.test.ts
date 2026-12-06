import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, test } from "vitest";
import {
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

function createSyntheticProofDb(dbPath: string): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE profile (
        id TEXT PRIMARY KEY,
        first_name TEXT,
        last_name TEXT,
        full_name TEXT,
        email TEXT,
        phone TEXT
      );
      CREATE TABLE jobs (
        id INTEGER PRIMARY KEY,
        stage TEXT NOT NULL,
        stage_at INTEGER NOT NULL,
        stage_note TEXT,
        hide_owner TEXT,
        title TEXT NOT NULL,
        company TEXT NOT NULL,
        found_at INTEGER NOT NULL,
        found_by TEXT,
        url TEXT NOT NULL,
        apply_url TEXT
      );
      CREATE TABLE resumes (
        job_id INTEGER PRIMARY KEY,
        level TEXT NOT NULL,
        state TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        draft_json TEXT,
        pdf_path TEXT
      );
      CREATE TABLE applications (
        id INTEGER PRIMARY KEY,
        job_id INTEGER NOT NULL UNIQUE,
        mode TEXT NOT NULL,
        state TEXT NOT NULL,
        attempt INTEGER NOT NULL DEFAULT 1,
        queued_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        submitted_at INTEGER,
        posting_closed INTEGER NOT NULL DEFAULT 0,
        disposition TEXT,
        person_send INTEGER NOT NULL DEFAULT 0,
        error TEXT
      );
      CREATE TABLE application_details (
        application_id INTEGER PRIMARY KEY,
        attempt INTEGER NOT NULL,
        resume_artifact_json TEXT NOT NULL,
        execution_json TEXT,
        review_json TEXT
      );
      CREATE TABLE application_origins (
        application_id INTEGER NOT NULL,
        origin TEXT NOT NULL
      );
      CREATE TABLE needs_you (
        id INTEGER PRIMARY KEY,
        kind TEXT NOT NULL,
        answer_key TEXT NOT NULL,
        prompt TEXT NOT NULL,
        ask_reason_json TEXT,
        page_url TEXT,
        blocked_url TEXT,
        opened_at INTEGER NOT NULL,
        resolved_at INTEGER
      );
      CREATE TABLE application_needs_you (
        application_id INTEGER NOT NULL,
        attempt INTEGER NOT NULL,
        field_key TEXT NOT NULL,
        task_id INTEGER NOT NULL
      );
      CREATE TABLE form_answers (
        id INTEGER PRIMARY KEY,
        answer_key TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE send_outcomes (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        value TEXT NOT NULL
      );
      CREATE TABLE searches (
        id TEXT PRIMARY KEY,
        state TEXT NOT NULL,
        settings_json TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        finished_at INTEGER
      );
    `);

    const t0 = Date.parse("2026-12-01T10:00:00.000Z"); // before cohort
    const t1 = Date.parse("2026-12-05T10:00:00.000Z"); // in cohort
    const t2 = Date.parse("2026-12-05T11:00:00.000Z"); // in cohort
    const t3 = Date.parse("2026-12-05T12:00:00.000Z"); // in cohort
    const t4 = Date.parse("2026-12-05T13:00:00.000Z"); // in cohort
    const t5 = Date.parse("2026-12-05T14:00:00.000Z"); // in cohort

    db.prepare(
      "INSERT INTO profile (id, first_name, last_name, full_name, email, phone) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(
      "p1",
      "Synthetic",
      "Candidate",
      "Synthetic Candidate",
      "synthetic.person@example.test",
      "+1-555-019-2834",
    );

    // Out-of-cohort job + app (must be excluded by --since-iso)
    db.prepare("INSERT INTO jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      100,
      "applied",
      t0,
      null,
      null,
      "Old Role",
      "OldCo",
      t0,
      "search-old",
      "https://boards.greenhouse.io/oldco/jobs/100",
      "https://boards.greenhouse.io/oldco/jobs/100#app",
    );
    db.prepare(
      "INSERT INTO applications VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      100,
      100,
      "autonomous_submit",
      "failed",
      1,
      t0,
      t0,
      null,
      0,
      null,
      0,
      null,
    );

    // App 1 (in cohort): supported ATS, submitted hands-free, tailored resume used, ledger parity OK
    db.prepare("INSERT INTO jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      1,
      "applied",
      t1,
      null,
      null,
      "Platform Engineer",
      "AlphaCo",
      t1 + 4_000,
      "search-q1",
      "https://boards.greenhouse.io/alphaco/jobs/1",
      "https://boards.greenhouse.io/alphaco/jobs/1#apply",
    );
    db.prepare("INSERT INTO resumes VALUES (?, ?, ?, ?, ?, ?)").run(
      1,
      "tailored",
      "ready",
      t1,
      '{"summary":"tailored"}',
      "/tmp/resumes/job-1.pdf",
    );
    db.prepare(
      "INSERT INTO applications VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      1,
      1,
      "autonomous_submit",
      "submitted",
      1,
      t1,
      t1,
      t1,
      0,
      null,
      0,
      null,
    );
    db.prepare("INSERT INTO application_details VALUES (?, ?, ?, ?, ?)").run(
      1,
      1,
      JSON.stringify({ level: "tailored", filePath: "/tmp/resumes/job-1.pdf" }),
      JSON.stringify({
        applyUsageTotals: {
          inputTokens: 100_000,
          cachedInputTokens: 60_000,
          outputTokens: 2_000,
          reasoningTokens: 1_000,
          calls: 3,
          unreportedCalls: 0,
          preparationAttempts: 1,
        },
      }),
      JSON.stringify({
        pageUrl: "https://boards.greenhouse.io/alphaco/jobs/1#apply",
        answers: [{ label: "Email", value: "ok" }],
      }),
    );
    db.prepare("INSERT INTO send_outcomes VALUES (?, ?, ?)").run(
      "so-1",
      "1",
      JSON.stringify({ id: "so-1", jobId: "1", outcome: "submitted" }),
    );

    // App 2 (in cohort): supported ATS, submitted WITH 1 unavoidable needs_you -> submitted, not hands-free
    db.prepare("INSERT INTO jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      2,
      "applied",
      t2,
      null,
      null,
      "Backend Engineer",
      "BetaCo",
      t2 + 6_000,
      "search-q2",
      "https://jobs.ashbyhq.com/betaco/2",
      "https://jobs.ashbyhq.com/betaco/2/application",
    );
    db.prepare("INSERT INTO resumes VALUES (?, ?, ?, ?, ?, ?)").run(
      2,
      "tailored",
      "ready",
      t2,
      '{"summary":"tailored"}',
      "/tmp/resumes/job-2.pdf",
    );
    db.prepare(
      "INSERT INTO applications VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      2,
      2,
      "autonomous_submit",
      "submitted",
      1,
      t2,
      t2,
      t2,
      0,
      null,
      0,
      null,
    );
    db.prepare("INSERT INTO application_details VALUES (?, ?, ?, ?, ?)").run(
      2,
      1,
      JSON.stringify({ level: "tailored", filePath: "/tmp/resumes/job-2.pdf" }),
      JSON.stringify({
        applyUsageTotals: {
          inputTokens: 200_000,
          cachedInputTokens: 100_000,
          outputTokens: 4_000,
          reasoningTokens: 2_000,
          calls: 5,
          unreportedCalls: 0,
          preparationAttempts: 1,
        },
      }),
      JSON.stringify({
        pageUrl: "https://jobs.ashbyhq.com/betaco/2/application",
        answers: [{ label: "Notice", value: "2 weeks" }],
      }),
    );
    db.prepare("INSERT INTO send_outcomes VALUES (?, ?, ?)").run(
      "so-2",
      "2",
      JSON.stringify({ id: "so-2", jobId: "2", outcome: "submitted" }),
    );
    db.prepare("INSERT INTO needs_you VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      10,
      "question",
      "custom_missing_fact",
      "Security clearance level?",
      JSON.stringify({ category: "missing_fact" }),
      "https://jobs.ashbyhq.com/betaco/2/application",
      null,
      t2,
      t2 + 1000,
    );
    db.prepare("INSERT INTO application_needs_you VALUES (?, ?, ?, ?)").run(
      2,
      1,
      "clearance",
      10,
    );

    // App 3 (in cohort): anti-bot ATS (Lever), complete own_browser handoff
    db.prepare("INSERT INTO jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      3,
      "shortlisted",
      t3,
      null,
      null,
      "Systems Engineer",
      "GammaCo",
      t3,
      "search-q2",
      "https://jobs.lever.co/gammaco/3",
      "https://jobs.lever.co/gammaco/3/apply",
    );
    db.prepare("INSERT INTO resumes VALUES (?, ?, ?, ?, ?, ?)").run(
      3,
      "tailored",
      "ready",
      t3,
      '{"summary":"tailored"}',
      "/tmp/resumes/job-3.pdf",
    );
    db.prepare(
      "INSERT INTO applications VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      3,
      3,
      "autonomous_submit",
      "needs_you",
      1,
      t3,
      t3,
      null,
      0,
      null,
      0,
      null,
    );
    db.prepare("INSERT INTO application_details VALUES (?, ?, ?, ?, ?)").run(
      3,
      1,
      JSON.stringify({ level: "tailored", filePath: "/tmp/resumes/job-3.pdf" }),
      JSON.stringify({
        applyUsageTotals: {
          inputTokens: 80_000,
          cachedInputTokens: 40_000,
          outputTokens: 1_000,
          reasoningTokens: 500,
          calls: 2,
          unreportedCalls: 0,
          preparationAttempts: 1,
        },
      }),
      JSON.stringify({
        pageUrl: "https://jobs.lever.co/gammaco/3/apply",
        answers: [{ label: "Location", value: "Remote" }],
      }),
    );
    db.prepare("INSERT INTO needs_you VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      11,
      "other",
      "own_browser:lever",
      "Continue in your own browser.",
      JSON.stringify({ onPage: "own_browser" }),
      "https://jobs.lever.co/gammaco/3/apply",
      null,
      t3,
      null,
    );
    db.prepare("INSERT INTO application_needs_you VALUES (?, ?, ?, ?)").run(
      3,
      1,
      "handoff",
      11,
    );

    // Closed job in cohort with NO resume writer call (clean)
    db.prepare("INSERT INTO jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      4,
      "hidden",
      t4,
      "Closed: no longer accepting applications.",
      "closed_listing",
      "Closed Role",
      "DeltaCo",
      t4,
      "search-q2",
      "https://boards.greenhouse.io/deltaco/jobs/4",
      null,
    );

    // Quick searches in cohort (TTFR = 4000ms and 6000ms -> median = 5000ms) + 1 out-of-cohort search
    db.prepare("INSERT INTO searches VALUES (?, ?, ?, ?, ?)").run(
      "search-old",
      "done",
      JSON.stringify({ depth: "quick" }),
      t0,
      t0 + 20_000,
    );
    db.prepare("INSERT INTO searches VALUES (?, ?, ?, ?, ?)").run(
      "search-q1",
      "done",
      JSON.stringify({ depth: "quick" }),
      t1,
      t1 + 10_000,
    );
    db.prepare("INSERT INTO searches VALUES (?, ?, ?, ?, ?)").run(
      "search-q2",
      "done",
      JSON.stringify({ depth: "quick" }),
      t2,
      t2 + 12_000,
    );

    // Extra form_answers entry to prove non-avoidable when answer_key doesn't match
    db.prepare("INSERT INTO form_answers VALUES (?, ?, ?)").run(
      1,
      "different_key",
      t1 - 10_000,
    );

    // Keep t5 referenced cleanly via a non-quick search ignored by Quick Search TTFR
    db.prepare("INSERT INTO searches VALUES (?, ?, ?, ?, ?)").run(
      "search-deep",
      "done",
      JSON.stringify({ depth: "deep" }),
      t5,
      t5 + 90_000,
    );
  } finally {
    db.close();
  }
}

describe("live-proof Wilson CI math", () => {
  test("computes exact 95% Wilson intervals and handles empty denominator", () => {
    expect(wilsonInterval(0, 0)).toEqual({
      numerator: 0,
      denominator: 0,
      rate: null,
      ciLow: null,
      ciHigh: null,
    });

    const eightOfTen = wilsonInterval(8, 10);
    expect(eightOfTen.numerator).toBe(8);
    expect(eightOfTen.denominator).toBe(10);
    expect(eightOfTen.rate).toBe(0.8);
    expect(eightOfTen.ciLow).toBeCloseTo(0.490162, 5);
    expect(eightOfTen.ciHigh).toBeCloseTo(0.943318, 5);

    const zeroOfTen = wilsonInterval(0, 10);
    expect(zeroOfTen.rate).toBe(0);
    expect(zeroOfTen.ciLow).toBe(0);
    expect(zeroOfTen.ciHigh).toBeCloseTo(0.277533, 5);

    const tenOfTen = wilsonInterval(10, 10);
    expect(tenOfTen.rate).toBe(1);
    expect(tenOfTen.ciLow).toBeCloseTo(0.722467, 5);
    expect(tenOfTen.ciHigh).toBe(1);
  });
});

describe("live-proof fail-closed PII/secret scanner", () => {
  test("blocks emails, phones, URLs, tokens, cookies, home paths, and profile names", () => {
    expect(scanTextForLeaks("contact alice@example.com")).toEqual(
      expect.arrayContaining([expect.objectContaining({ rule: "email" })]),
    );
    expect(scanTextForLeaks("visit https://boards.greenhouse.io/acme")).toEqual(
      expect.arrayContaining([expect.objectContaining({ rule: "url" })]),
    );
    expect(scanTextForLeaks("call +1-555-019-2834 now")).toEqual(
      expect.arrayContaining([expect.objectContaining({ rule: "phone" })]),
    );
    expect(scanTextForLeaks("Bearer secretTokenValue1234567890")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: "api_key_or_token" }),
      ]),
    );
    expect(scanTextForLeaks("Cookie: cf_clearance=abc123def456")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: "cookie_or_auth_header" }),
      ]),
    );
    expect(scanTextForLeaks("file at C:\\Users\\alice\\resume.pdf")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: "user_home_path" }),
      ]),
    );
    expect(
      scanTextForLeaks("Candidate Synthetic Candidate applied", [
        "Synthetic Candidate",
      ]),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: "forbidden_profile_term" }),
      ]),
    );
  });

  test("generateProofArtifacts fails closed if a forbidden term would leak into output", () => {
    const dir = makeTempDir("live-proof-leak-");
    const dbPath = path.join(dir, "job-finder.sqlite");
    const outDir = path.join(dir, "out");
    createSyntheticProofDb(dbPath);

    expect(() =>
      generateProofArtifacts({
        dbPath,
        sinceIso: "2026-12-05T00:00:00.000Z",
        untilIso: "2026-12-06T00:00:00.000Z",
        // Inject an email into gitSha to prove fail-closed blocking before write
        gitSha: "leak@example.com",
        outDir,
      }),
    ).toThrow(/Fail-closed PII\/secret leak detected/);
  });
});

describe("live-proof cohort filtering, metrics, and verify round-trip", () => {
  test("computes stratified metrics, enforces cohort window, and round-trips generate + verify via CLI", () => {
    const dir = makeTempDir("live-proof-e2e-");
    const dbPath = path.join(dir, "job-finder.sqlite");
    const auditPath = path.join(dir, "audit.json");
    const thresholdsPath = path.join(dir, "thresholds.json");
    const outDir = path.join(dir, "proof-out");
    createSyntheticProofDb(dbPath);

    writeFileSync(
      thresholdsPath,
      JSON.stringify({
        thresholds: {
          handsFreeRateOverallMin: 0.3,
          handsFreeRateSupportedAtsMin: 0.5,
        },
      }),
      "utf8",
    );

    writeFileSync(
      auditPath,
      JSON.stringify({
        applicationAudits: [
          {
            applicationId: 1,
            audited: true,
            wrongContactOrIdentityFact: false,
            spendUsd: 0.12,
          },
          {
            applicationId: 2,
            audited: true,
            wrongContactOrIdentityFact: false,
            spendUsd: 0.18,
          },
          {
            applicationId: 3,
            audited: true,
            wrongContactOrIdentityFact: false,
            spendUsd: 0.06,
          },
        ],
      }),
      "utf8",
    );

    const cliPath = path.join(import.meta.dirname, "cli.mjs");
    const genStdout = execFileSync(
      process.execPath,
      [
        cliPath,
        "generate",
        "--db",
        dbPath,
        "--audit-json",
        auditPath,
        "--thresholds-file",
        thresholdsPath,
        "--since-iso",
        "2026-12-05T00:00:00.000Z",
        "--until-iso",
        "2026-12-06T00:00:00.000Z",
        "--git-sha",
        "bbca1c38a",
        "--out-dir",
        outDir,
      ],
      { encoding: "utf8" },
    );
    expect(JSON.parse(genStdout)).toMatchObject({
      ok: true,
      overallPass: true,
      eligibleStarts: 3,
    });

    const proof = JSON.parse(
      readFileSync(path.join(outDir, "proof.json"), "utf8"),
    );
    // Out-of-cohort app 100 excluded -> 3 cohort apps (2 supported ATS, 1 anti-bot ATS)
    expect(proof.cohort.totalApplicationRows).toBe(3);
    expect(proof.metrics.submitRate.overall).toMatchObject({
      numerator: 2,
      denominator: 3,
    });
    expect(proof.metrics.submitRate.supportedAts).toMatchObject({
      numerator: 2,
      denominator: 2,
      rate: 1,
    });
    expect(proof.metrics.submitRate.antiBotAts).toMatchObject({
      numerator: 0,
      denominator: 1,
      rate: 0,
    });
    expect(proof.metrics.handsFreeRate.overall).toMatchObject({
      numerator: 1,
      denominator: 3,
    });
    expect(proof.metrics.handsFreeRate.supportedAts).toMatchObject({
      numerator: 1,
      denominator: 2,
      rate: 0.5,
    });
    expect(proof.metrics.factAudit.auditCoverage).toMatchObject({
      numerator: 3,
      denominator: 3,
      rate: 1,
    });
    expect(proof.metrics.factAudit.wrongContactIdentity).toMatchObject({
      numerator: 0,
      denominator: 3,
      rate: 0,
    });
    expect(proof.metrics.sendLedger.duplicateSends.numerator).toBe(0);
    expect(proof.metrics.sendLedger.parityMismatches.numerator).toBe(0);
    expect(proof.metrics.avoidableNeedsYou).toMatchObject({
      numerator: 0,
      denominator: 2,
      rate: 0,
    });
    expect(proof.metrics.closedJobWriterCalls).toMatchObject({
      numerator: 0,
      denominator: 1,
      rate: 0,
    });
    expect(proof.metrics.readyResumeUnused).toMatchObject({
      numerator: 0,
      denominator: 3,
      rate: 0,
    });
    expect(proof.metrics.ownBrowserHandoffsComplete).toMatchObject({
      numerator: 1,
      denominator: 1,
      rate: 1,
    });
    expect(proof.metrics.quickSearchTtfr).toMatchObject({
      sampleCount: 2,
      medianMs: 5000,
    });
    expect(proof.metrics.spend).toMatchObject({
      totalSpendUsd: 0.36,
      spendPerStartUsd: 0.12,
      spendPerSendUsd: 0.18,
    });

    // Verify CSV contains hashed IDs only and zero PII/URLs
    const csv = readFileSync(path.join(outDir, "apps.csv"), "utf8");
    expect(csv).not.toContain("Synthetic Candidate");
    expect(csv).not.toContain("greenhouse.io");
    expect(csv).not.toContain("AlphaCo");
    expect(csv.trim().split(/\r?\n/)).toHaveLength(4); // header + 3 rows

    // Verify PROOF.md has Verdict Table at top
    const md = readFileSync(path.join(outDir, "PROOF.md"), "utf8");
    expect(md).toContain("## Verdict Table");
    expect(md.indexOf("## Verdict Table")).toBeLessThan(
      md.indexOf("## Stratified ATS Performance"),
    );

    // CLI verify round-trip (both with and without --db)
    const verifyNoDb = execFileSync(
      process.execPath,
      [cliPath, "verify", "--out-dir", outDir],
      { encoding: "utf8" },
    );
    expect(JSON.parse(verifyNoDb)).toEqual({ ok: true, errors: [] });

    const verifyWithDb = execFileSync(
      process.execPath,
      [
        cliPath,
        "verify",
        "--out-dir",
        outDir,
        "--db",
        dbPath,
        "--audit-json",
        auditPath,
      ],
      { encoding: "utf8" },
    );
    expect(JSON.parse(verifyWithDb)).toEqual({ ok: true, errors: [] });

    // Tampering with PROOF.md causes verify to fail closed
    writeFileSync(path.join(outDir, "PROOF.md"), md + "\ntampered\n", "utf8");
    const tamperedResult = verifyProofArtifacts({
      outDir,
      dbPath,
      auditFiles: [auditPath],
    });
    expect(tamperedResult.ok).toBe(false);
    expect(tamperedResult.errors.join(" ")).toContain(
      "MANIFEST.sha256 hash mismatch",
    );
  });
});
