import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createApplicationStore } from "../../applications/application-store";
import { createDailyRunStore } from "../../daily-run/daily-run";
import { createResumeStore } from "../../resumes/resumes";
import { openJobStore } from "../../open-job-store";

function makeTempDb(run: (file: string) => void) {
  const dir = mkdtempSync(path.join(tmpdir(), "nestor-quota-db-"));
  try {
    run(path.join(dir, "jobs.sqlite"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function addShortlistedJob(
  store: ReturnType<typeof openJobStore>,
  resumes: ReturnType<typeof createResumeStore>,
  input: { title: string; company: string; url: string },
): number {
  const id = store.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        title: input.title,
        company: input.company,
        location: "Remote",
        workModes: ["remote"],
        url: input.url,
        applyUrl: input.url,
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: input.url,
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Role description",
      },
    ],
  }).added[0]!;
  store.setStage([id], "shortlisted");
  resumes.startWriting(id, "original");
  resumes.finishWriting(id, null);
  resumes.approve(id, null);
  return id;
}

describe("site_quota_cooldowns scoped storage, resets, and legacy migration", () => {
  it("supports simultaneous employer cooldowns on one multi-tenant host, unclipped 90d rolling windows, explicit observed resetAt, and targeted manual retry clearing", () => {
    makeTempDb((file) => {
      const store = openJobStore(file);
      try {
        const resumes = createResumeStore(store);
        const applications = createApplicationStore(store);
        const daily = createDailyRunStore(store);
        const host = "https://ats.example.test";
        const otherOrigin = "https://direct.alpha.example.test";
        const now = Date.now();

        const alpha1 = addShortlistedJob(store, resumes, {
          title: "Alpha Backend",
          company: "Alpha Corp",
          url: `${host}/alpha/1`,
        });
        const alpha2 = addShortlistedJob(store, resumes, {
          title: "Alpha Frontend",
          company: "Alpha Corp.",
          url: `${host}/alpha/2`,
        });
        const alphaOtherOrigin = addShortlistedJob(store, resumes, {
          title: "Alpha Direct",
          company: "Alpha Corp",
          url: `${otherOrigin}/jobs/1`,
        });
        const gamma1 = addShortlistedJob(store, resumes, {
          title: "Gamma Eng",
          company: "Gamma Inc",
          url: `${host}/gamma/1`,
        });
        const beta1 = addShortlistedJob(store, resumes, {
          title: "Beta Eng",
          company: "Beta Labs",
          url: `${host}/beta/1`,
        });

        // Record Alpha 90-day rolling window (2160h, unclipped!) and Gamma explicit observed resetAt.
        const alphaCooldown = applications.recordSiteQuotaCooldown({
          origin: `${host}/alpha/1`,
          quote: "Alpha Corp allows at most 2 applications in 90 days.",
          scope: "employer",
          employer: "Alpha Corp",
          resetKind: "rolling_window",
          cooldownHours: 2160,
          resetHint: "2 applications in 90 days",
          now,
        });
        expect(alphaCooldown).toMatchObject({
          origin: host,
          scope: "employer",
          employer: "Alpha Corp",
          employerKey: "alpha",
          resetKind: "rolling_window",
          resetAt: null,
          windowHours: 2160,
          expiresAt: new Date(now + 2160 * 3_600_000).toISOString(),
        });

        const gammaResetAt = new Date(now + 7 * 24 * 3_600_000).toISOString();
        const gammaCooldown = applications.recordSiteQuotaCooldown({
          origin: `${host}/gamma/1`,
          quote: "Gamma Inc quota resets in 7 days.",
          scope: "employer",
          employer: "Gamma Inc",
          resetKind: "observed_reset",
          resetAt: gammaResetAt,
          resetHint: "Resets in 7 days",
          now,
        });
        expect(gammaCooldown).toMatchObject({
          origin: host,
          scope: "employer",
          employer: "Gamma Inc",
          employerKey: "gamma",
          resetKind: "observed_reset",
          resetAt: gammaResetAt,
          expiresAt: gammaResetAt,
        });

        // Lookup behavior: Alpha & Gamma match only their own employer; Beta & origin-without-company return null.
        expect(
          applications.getActiveSiteQuotaCooldown(host, {
            company: "Alpha Corp.",
            now,
          })?.employerKey,
        ).toBe("alpha");
        expect(
          applications.getActiveSiteQuotaCooldown(host, {
            company: "Gamma Inc",
            now,
          })?.employerKey,
        ).toBe("gamma");
        expect(
          applications.getActiveSiteQuotaCooldown(host, {
            company: "Beta Labs",
            now,
          }),
        ).toBeNull();
        expect(
          applications.getActiveSiteQuotaCooldown(otherOrigin, {
            company: "Alpha Corp",
            now,
          }),
        ).toBeNull();
        expect(applications.getActiveSiteQuotaCooldown(host, now)).toBeNull();

        // Bulk apply skips Alpha & Gamma on host, queues Beta on host AND Alpha on unrelated origin!
        const bulk = applications.applyJobs(
          {
            selection: {
              ids: [alpha1, alpha2, alphaOtherOrigin, gamma1, beta1],
            },
            bulk: true,
          },
          "autonomous_submit",
        );
        expect(bulk.queuedJobIds.sort((a, b) => a - b)).toEqual(
          [alphaOtherOrigin, beta1].sort((a, b) => a - b),
        );
        expect(
          bulk.skipped.map((s) => ({ jobId: s.jobId, reason: s.reason })),
        ).toEqual([
          { jobId: alpha1, reason: "site_quota_cooldown" },
          { jobId: alpha2, reason: "site_quota_cooldown" },
          { jobId: gamma1, reason: "site_quota_cooldown" },
        ]);

        // Daily pre-gate blocks Alpha & Gamma before expiry, allows fresh Beta, and allows Gamma right after exact resetAt.
        const betaFresh = store.saveFoundJobs({
          searchId: null,
          jobs: [
            {
              title: "Beta Fresh",
              company: "Beta Labs",
              location: "Remote",
              workModes: ["remote"],
              url: `${host}/beta/2`,
              applyUrl: `${host}/beta/2`,
              sourceId: "replica",
              sourceLabel: "Replica",
              sourceJobId: `${host}/beta/2`,
              postedAt: null,
              salaryText: null,
              salaryMin: null,
              salaryMax: null,
              salaryCurrency: null,
              seniority: null,
              employmentType: null,
              summary: null,
              description: "Fresh role",
            },
          ],
        }).added[0]!;
        store.setStage([alpha1, gamma1], "found");
        const gateBefore = daily.createCyclePreGate({ nowMs: now + 60_000 });
        expect(
          gateBefore.evaluate({
            id: alpha1,
            company: "Alpha Corp",
            url: `${host}/alpha/1`,
            applyUrl: `${host}/alpha/1`,
          }),
        ).toBe("site_quota_cooldown");
        expect(
          gateBefore.evaluate({
            id: betaFresh,
            company: "Beta Labs",
            url: `${host}/beta/2`,
            applyUrl: `${host}/beta/2`,
          }),
        ).toBe("allow");
        const gateAfterGammaReset = daily.createCyclePreGate({
          nowMs: Date.parse(gammaResetAt) + 1000,
        });
        expect(
          gateAfterGammaReset.evaluate({
            id: gamma1,
            company: "Gamma Inc",
            url: `${host}/gamma/1`,
            applyUrl: `${host}/gamma/1`,
          }),
        ).toBe("allow");
        expect(
          gateAfterGammaReset.evaluate({
            id: alpha1,
            company: "Alpha Corp",
            url: `${host}/alpha/1`,
            applyUrl: `${host}/alpha/1`,
          }),
        ).toBe("site_quota_cooldown");

        // Explicit single-user manual retry on Alpha clears ONLY Alpha's cooldown, preserving Gamma's!
        store.setStage([alpha1], "shortlisted");
        applications.applyJobs(
          { selection: { ids: [alpha1] }, bulk: false },
          "autonomous_submit",
        );
        const alphaRow = applications.forJobs([alpha1])[0]!;
        expect(
          applications.pauseQueuedForSiteQuota(host, "Paused", {
            scope: "employer",
            employerKey: "alpha",
          }),
        ).toBe(1);
        expect(
          applications.retryPreparation(alphaRow.id, alphaRow.attempt),
        ).toBe(true);
        expect(
          applications.getActiveSiteQuotaCooldown(host, {
            company: "Alpha Corp",
            now,
          }),
        ).toBeNull();
        expect(
          applications.getActiveSiteQuotaCooldown(host, {
            company: "Gamma Inc",
            now,
          })?.employerKey,
        ).toBe("gamma");
      } finally {
        store.close();
      }
    });
  });

  it("migrates legacy origin-keyed site_quota_cooldowns rows safely to scope='unknown' without freezing unrelated employers", () => {
    makeTempDb((file) => {
      // 1. Initialize a store, add Alpha & Beta jobs, then downgrade site_quota_cooldowns to the exact legacy DDL.
      const initial = openJobStore(file);
      const resumes = createResumeStore(initial);
      const applications = createApplicationStore(initial);
      const host = "https://legacy-ats.example.test";
      const unlinkedHost = "https://legacy-unlinked.example.test";
      const alpha1 = addShortlistedJob(initial, resumes, {
        title: "Alpha 1",
        company: "Alpha Corp",
        url: `${host}/alpha/1`,
      });
      const alpha2 = addShortlistedJob(initial, resumes, {
        title: "Alpha 2",
        company: "Alpha Corp",
        url: `${host}/alpha/2`,
      });
      const beta1 = addShortlistedJob(initial, resumes, {
        title: "Beta 1",
        company: "Beta Labs",
        url: `${host}/beta/1`,
      });
      const otherBoardJob = addShortlistedJob(initial, resumes, {
        title: "Unlinked Role",
        company: "Delta Co",
        url: `${unlinkedHost}/jobs/1`,
      });
      applications.applyJobs(
        { selection: { ids: [alpha1] }, bulk: false },
        "autonomous_submit",
      );
      const alpha1AppId = applications.forJobs([alpha1])[0]!.id;
      initial.close();

      const now = Date.now();
      const raw = new DatabaseSync(file);
      raw.exec(`
        DROP INDEX IF EXISTS site_quota_cooldowns_key;
        DROP INDEX IF EXISTS site_quota_cooldowns_by_expiry;
        DROP TABLE site_quota_cooldowns;
        CREATE TABLE site_quota_cooldowns (
          origin TEXT PRIMARY KEY,
          quote TEXT NOT NULL,
          scope TEXT NOT NULL CHECK (scope IN ('account', 'site')),
          reset_hint TEXT,
          recorded_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          source_application_id INTEGER REFERENCES applications(id) ON DELETE SET NULL
        ) WITHOUT ROWID;
        CREATE INDEX site_quota_cooldowns_by_expiry ON site_quota_cooldowns(expires_at);
      `);
      raw
        .prepare(
          `INSERT INTO site_quota_cooldowns (origin, quote, scope, reset_hint, recorded_at, expires_at, source_application_id)
           VALUES (?, ?, 'account', '2 applications in 90 days', ?, ?, ?),
                  (?, ?, 'site', NULL, ?, ?, NULL)`,
        )
        .run(
          host,
          "Alpha Corp allows 2 applications in 90 days.",
          now - 60_000,
          now + 48 * 3_600_000,
          alpha1AppId,
          unlinkedHost,
          "Application limit reached.",
          now - 60_000,
          now + 24 * 3_600_000,
        );
      raw.close();

      // 2. Reopen with current code: triggers migrateSiteQuotaCooldowns!
      const reopened = openJobStore(file);
      const migratedApps = createApplicationStore(reopened);

      const all = migratedApps.listActiveSiteQuotaCooldowns(now);
      expect(all).toHaveLength(2);
      const migratedAlpha = all.find((c) => c.origin === host)!;
      expect(migratedAlpha).toMatchObject({
        origin: host,
        scope: "unknown",
        employer: "Alpha Corp",
        employerKey: "alpha",
        resetKind: "unknown",
        resetAt: null,
        windowHours: null,
      });
      const migratedUnlinked = all.find((c) => c.origin === unlinkedHost)!;
      expect(migratedUnlinked).toMatchObject({
        origin: unlinkedHost,
        scope: "unknown",
        employer: null,
        employerKey: "",
        resetKind: "unknown",
      });

      // Same-employer Alpha sibling stays protected; unrelated Beta Labs AND unlinked Delta Co are NOT frozen!
      const bulk = migratedApps.applyJobs(
        { selection: { ids: [alpha2, beta1, otherBoardJob] }, bulk: true },
        "autonomous_submit",
      );
      expect(bulk.queuedJobIds.sort((a, b) => a - b)).toEqual(
        [beta1, otherBoardJob].sort((a, b) => a - b),
      );
      expect(bulk.skipped).toMatchObject([
        { jobId: alpha2, reason: "site_quota_cooldown" },
      ]);

      reopened.close();
    });
  });

  it("never freezes any employer when scope is unknown or employer is unknown", () => {
    makeTempDb((file) => {
      const store = openJobStore(file);
      const resumes = createResumeStore(store);
      const applications = createApplicationStore(store);
      const host = "https://unknown-scope.example.test";
      const now = Date.now();

      const beta = addShortlistedJob(store, resumes, {
        title: "Beta Role",
        company: "Beta Labs",
        url: `${host}/beta/1`,
      });
      const mystery = addShortlistedJob(store, resumes, {
        title: "Mystery Role",
        company: "Unknown",
        url: `${host}/mystery/1`,
      });

      const recorded = applications.recordSiteQuotaCooldown({
        origin: host,
        quote: "Application limit reached.",
        scope: "unknown",
        employer: "Unknown",
        resetKind: "unknown",
        now,
      });
      expect(recorded).toMatchObject({
        scope: "unknown",
        employer: null,
        employerKey: "",
        resetKind: "unknown",
        resetAt: null,
        windowHours: null,
      });
      expect(
        applications.pauseQueuedForSiteQuota(host, "Paused", {
          scope: recorded.scope,
          employerKey: recorded.employerKey,
        }),
      ).toBe(0);

      const bulk = applications.applyJobs(
        { selection: { ids: [beta, mystery] }, bulk: true },
        "autonomous_submit",
      );
      expect(bulk.queuedJobIds.sort((a, b) => a - b)).toEqual(
        [beta, mystery].sort((a, b) => a - b),
      );
      expect(bulk.skipped).toEqual([]);
      store.close();
    });
  });
});
