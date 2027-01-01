import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { StatementSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import {
  createAiProviderSettingsStore,
  createAiUsageStore,
  createJobSitesStore,
} from "../job-store";
import { resetJobStore } from "../schema/reset";
import { openJobStore } from "../open-job-store";

const DAY_MS = 86_400_000;

describe("ai_usage ledger, provider settings, and site yield metrics", () => {
  it("persists usage rows, deduplicates by (request_id, attempt), and aggregates windows and dimensions", () => {
    const store = openJobStore(":memory:");
    try {
      const usage = createAiUsageStore(store);
      const nowMs = new Date(2026, 11, 9, 15, 30, 0).getTime();

      expect(
        usage.record({
          requestId: "req-1",
          attempt: 1,
          createdAt: nowMs - 60_000,
          purpose: "search",
          provider: "https://opencode.ai",
          model: "deepseek-v4.1-flash",
          reasoningEffort: "high",
          inputTokens: 100_000,
          cachedInputTokens: 80_000,
          outputTokens: 10_000,
          reasoningTokens: 7_500,
          estimatedCostUsd: 0.05,
          searchId: "search-1",
          siteId: 10,
          status: "ok",
        }),
      ).toBe(true);

      // Duplicate (request_id, attempt) is ignored idempotently.
      expect(
        usage.record({
          requestId: "req-1",
          attempt: 1,
          createdAt: nowMs - 60_000,
          purpose: "search",
          provider: "https://opencode.ai",
          model: "deepseek-v4.1-flash",
          inputTokens: 999_999,
          cachedInputTokens: 0,
          outputTokens: 999_999,
          reasoningTokens: 0,
          estimatedCostUsd: 99,
          searchId: "search-1",
          siteId: 10,
          status: "ok",
        }),
      ).toBe(false);

      // Retry attempt 2 of same request_id is recorded separately.
      expect(
        usage.record({
          requestId: "req-1",
          attempt: 2,
          createdAt: nowMs - 30_000,
          purpose: "fit_batch",
          provider: "https://opencode.ai",
          model: "deepseek-v4.1-flash",
          reasoningEffort: "low",
          inputTokens: 50_000,
          cachedInputTokens: 25_000,
          outputTokens: 5_000,
          reasoningTokens: 2_500,
          estimatedCostUsd: 0.02,
          searchId: "search-1",
          siteId: 10,
          status: "ok",
        }),
      ).toBe(true);

      // Row from 5 days ago (in 7d and 30d, not today).
      usage.record({
        requestId: "req-7d",
        attempt: 1,
        createdAt: nowMs - 5 * DAY_MS,
        purpose: "resume_writer",
        provider: "https://api.openai.com",
        model: "gpt-6.2-sol",
        reasoningEffort: "high",
        inputTokens: 40_000,
        cachedInputTokens: 20_000,
        outputTokens: 4_000,
        reasoningTokens: 2_000,
        estimatedCostUsd: 0.12,
        jobId: 42,
        status: "ok",
      });

      // Row from 20 days ago (in 30d only, cancelled).
      usage.record({
        requestId: "req-30d",
        attempt: 1,
        createdAt: nowMs - 20 * DAY_MS,
        purpose: "apply",
        provider: "https://opencode.ai",
        model: "deepseek-v4.1-flash",
        inputTokens: 10_000,
        cachedInputTokens: 5_000,
        outputTokens: 1_000,
        reasoningTokens: 0,
        estimatedCostUsd: 0.01,
        applicationId: 7,
        siteId: 11,
        status: "cancelled",
      });

      // Row from 45 days ago (outside 30d).
      usage.record({
        requestId: "req-old",
        attempt: 1,
        createdAt: nowMs - 45 * DAY_MS,
        purpose: "search",
        provider: "https://opencode.ai",
        model: "deepseek-v4.1-flash",
        inputTokens: 500_000,
        cachedInputTokens: 0,
        outputTokens: 50_000,
        reasoningTokens: 0,
        estimatedCostUsd: 5.0,
        status: "error",
      });

      const summary = usage.summary({ windowDays: 30, nowMs });
      expect(summary.today.calls).toBe(2);
      expect(summary.today.estimatedCostUsd).toBeCloseTo(0.07, 6);
      expect(summary.today.cacheHitRate).toBeCloseTo(105_000 / 150_000, 6);
      expect(summary.today.reasoningShare).toBeCloseTo(10_000 / 15_000, 6);

      expect(summary.last7d.calls).toBe(3);
      expect(summary.last7d.estimatedCostUsd).toBeCloseTo(0.19, 6);

      expect(summary.last30d.calls).toBe(4);
      expect(summary.last30d.okCalls).toBe(3);
      expect(summary.last30d.cancelledCalls).toBe(1);
      expect(summary.last30d.estimatedCostUsd).toBeCloseTo(0.2, 6);

      expect(summary.byModel).toHaveLength(2);
      expect(summary.byModel[0]).toMatchObject({
        model: "gpt-6.2-sol",
        calls: 1,
      });
      expect(summary.bySite).toHaveLength(2);
      expect(summary.bySite[0]).toMatchObject({ siteId: 10, calls: 2 });

      const bySearch = usage.bySearchId("search-1");
      expect(bySearch.totals.calls).toBe(2);
      expect(bySearch.totals.estimatedCostUsd).toBeCloseTo(0.07, 6);
      expect(bySearch.byPurpose.map((p) => p.purpose)).toEqual([
        "search",
        "fit_batch",
      ]);
    } finally {
      store.close();
    }
  });

  it("joins 30d ai_usage, jobs, and applications for per-site yield metrics and supports spend/fit sorting", () => {
    const store = openJobStore(":memory:");
    try {
      const sites = createJobSitesStore(store);
      const usage = createAiUsageStore(store);
      const nowMs = Date.now();

      sites.add({
        text: "https://burner.example.test/jobs\nhttps://direct-ats.example.test/jobs\nhttps://idle.example.test/jobs",
      });
      const allSites = sites.list().rows;
      const burner = allSites.find((s) => s.url.includes("burner"))!;
      const direct = allSites.find((s) => s.url.includes("direct-ats"))!;
      const idle = allSites.find((s) => s.url.includes("idle"))!;

      // Burner site: $1.50 spend, 2 low-fit jobs (< 65), 0 fit >= 65.
      usage.record({
        requestId: "burner-1",
        attempt: 1,
        createdAt: nowMs - 1_000,
        purpose: "search",
        provider: "https://opencode.ai",
        model: "deepseek-v4.1-flash",
        inputTokens: 1_000_000,
        cachedInputTokens: 0,
        outputTokens: 100_000,
        reasoningTokens: 50_000,
        estimatedCostUsd: 1.5,
        siteId: burner.id,
        status: "ok",
      });
      const burnerSaved = store.saveFoundJobs({
        searchId: null,
        jobs: [
          {
            title: "Unrelated Role 1",
            company: "Alpha Co",
            location: "Remote",
            workModes: ["remote"],
            url: "https://burner.example.test/jobs/1",
            applyUrl: null,
            sourceId: String(burner.id),
            sourceLabel: burner.label,
            sourceJobId: "b1",
            postedAt: null,
            salaryText: null,
            salaryMin: null,
            salaryMax: null,
            salaryCurrency: null,
            seniority: null,
            employmentType: null,
            summary: null,
            description: "Low fit role",
          },
        ],
      });
      store.setFit([
        {
          id: burnerSaved.ids[0]!,
          score: 35,
          summary: "Weak match",
          reasons: [],
          gaps: ["Role mismatch"],
        },
      ]);

      // Direct ATS site: $0.12 spend, 2 fit >= 65 jobs, 2 applications (1 submitted, 1 needs_you).
      usage.record({
        requestId: "direct-1",
        attempt: 1,
        createdAt: nowMs - 1_000,
        purpose: "fit_batch",
        provider: "https://opencode.ai",
        model: "deepseek-v4.1-flash",
        inputTokens: 200_000,
        cachedInputTokens: 100_000,
        outputTokens: 20_000,
        reasoningTokens: 10_000,
        estimatedCostUsd: 0.12,
        siteId: direct.id,
        status: "ok",
      });
      const directSaved = store.saveFoundJobs({
        searchId: null,
        jobs: [1, 2].map((n) => ({
          title: `Senior Engineer ${n}`,
          company: `Direct Co ${n}`,
          location: "Remote",
          workModes: ["remote"],
          url: `https://direct-ats.example.test/jobs/${n}`,
          applyUrl: null,
          sourceId: String(direct.id),
          sourceLabel: direct.label,
          sourceJobId: `d${n}`,
          postedAt: null,
          salaryText: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          seniority: null,
          employmentType: null,
          summary: null,
          description: "Great match",
        })),
      });
      store.setFit(
        directSaved.ids.map((id) => ({
          id,
          score: 82,
          summary: "Strong fit",
          reasons: ["Exact stack"],
          gaps: [],
        })),
      );
      store.setStage(directSaved.ids, "resume");
      store
        .sql(
          `INSERT INTO applications (job_id, mode, state, queued_at, updated_at, submitted_at)
           VALUES (?, 'autonomous_submit', 'submitted', ?, ?, ?)`,
        )
        .run(directSaved.ids[0]!, nowMs - 2_000, nowMs - 1_000, nowMs - 1_000);
      store
        .sql(
          `INSERT INTO applications (job_id, mode, state, queued_at, updated_at, submitted_at)
           VALUES (?, 'autonomous_submit', 'needs_you', ?, ?, NULL)`,
        )
        .run(directSaved.ids[1]!, nowMs - 2_000, nowMs - 1_000);

      // An untouched queued application on burner must NOT inflate started count.
      store
        .sql(
          `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at, submitted_at)
           VALUES (?, 'autonomous_submit', 'queued', 0, ?, ?, NULL)`,
        )
        .run(burnerSaved.ids[0]!, nowMs - 500, nowMs - 500);

      const yieldRes = usage.siteYieldMetrics({ windowDays: 30, nowMs });
      expect(yieldRes.bySiteId[String(burner.id)]).toMatchObject({
        siteId: burner.id,
        spendUsd: 1.5,
        aiCalls: 1,
        jobsFound: 1,
        fit65Found: 0,
        costPerFit65Usd: null,
        applicationsStarted: 0,
        applicationsSubmitted: 0,
        submitRate: null,
      });
      expect(yieldRes.bySiteId[String(direct.id)]).toMatchObject({
        siteId: direct.id,
        spendUsd: 0.12,
        aiCalls: 1,
        jobsFound: 2,
        fit65Found: 2,
        costPerFit65Usd: 0.06,
        applicationsStarted: 2,
        applicationsSubmitted: 1,
        submitRate: 0.5,
      });
      expect(yieldRes.bySiteId[String(idle.id)]).toMatchObject({
        siteId: idle.id,
        spendUsd: 0,
        fit65Found: 0,
      });

      // Spend sort puts burner first, then direct, then idle.
      const bySpend = sites.list({ sort: "spend_desc", limit: 2 });
      expect(bySpend.rows.map((s) => s.id)).toEqual([burner.id, direct.id]);
      expect(bySpend.nextCursor).not.toBeNull();
      const bySpendPage2 = sites.list({
        sort: "spend_desc",
        limit: 2,
        cursor: bySpend.nextCursor,
      });
      expect(bySpendPage2.rows.map((s) => s.id)).toEqual([idle.id]);

      // Fit >= 65 sort puts direct first.
      const byFit = sites.list({ sort: "fit65_desc", limit: 3 });
      expect(byFit.rows[0]!.id).toBe(direct.id);
    } finally {
      store.close();
    }
  });

  it("counts the jobs only one site listed apart from jobs several sites listed", () => {
    const store = openJobStore(":memory:");
    try {
      const sites = createJobSitesStore(store);
      const usage = createAiUsageStore(store);
      sites.add({
        text: "https://careers.example.test/jobs\nhttps://ats.example.test/acme",
      });
      const [careers, ats] = sites.list().rows;
      const posting = (site: typeof careers, url: string, title: string) => ({
        title,
        company: "Acme",
        location: "Remote, US",
        workModes: ["remote" as const],
        url,
        applyUrl: null,
        sourceId: String(site!.id),
        sourceLabel: site!.label,
        sourceJobId: null,
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: `${title} at Acme.`,
      });
      // The employer's page and its hosted board list one posting each; the
      // board also lists one the careers page left out.
      const shared = store.saveFoundJobs({
        searchId: null,
        jobs: [
          posting(
            careers,
            "https://careers.example.test/jobs/backend-engineer",
            "Backend Engineer",
          ),
          posting(
            ats,
            "https://ats.example.test/acme/jobs/700123",
            "Backend Engineer",
          ),
          posting(
            ats,
            "https://ats.example.test/acme/jobs/700456",
            "Platform Engineer",
          ),
        ],
      });
      expect(shared.added).toHaveLength(2);
      store.setFit(
        shared.added.map((id) => ({
          id,
          score: 80,
          summary: "Strong fit",
          reasons: [],
          gaps: [],
        })),
      );

      const metrics = usage.siteYieldMetrics({ windowDays: 30 }).bySiteId;
      expect(metrics[String(careers!.id)]).toMatchObject({
        jobsFound: 1,
        jobsOnlyHere: 0,
        fit65Found: 1,
        fit65OnlyHere: 0,
      });
      expect(metrics[String(ats!.id)]).toMatchObject({
        jobsFound: 2,
        jobsOnlyHere: 1,
        fit65Found: 2,
        fit65OnlyHere: 1,
      });
      // A failed link can still be recorded in history, but contributes no openings.
      const gone = "https://careers.example.test/jobs/no-longer-available";
      store.saveFoundJobs({
        searchId: null,
        jobs: [posting(careers, gone, "Principal Engineer")],
      });
      expect(store.closeFoundUrls([gone])).toBe(1);
      expect(
        usage.siteYieldMetrics({ windowDays: 30 }).bySiteId[
          String(careers!.id)
        ],
      ).toMatchObject({
        jobsFound: 1,
        jobsOnlyHere: 0,
        fit65Found: 1,
        fit65OnlyHere: 0,
      });
      // A real opening hidden by its reader still counts. A closed high fit does not.
      store
        .sql("UPDATE jobs SET stage='hidden', hide_owner='person' WHERE url=?")
        .run("https://ats.example.test/acme/jobs/700456");
      expect(
        usage.siteYieldMetrics({ windowDays: 30 }).bySiteId[String(ats!.id)],
      ).toMatchObject({
        jobsFound: 2,
        jobsOnlyHere: 1,
        fit65Found: 2,
        fit65OnlyHere: 1,
      });
      expect(
        store.closeFoundUrls([
          "https://careers.example.test/jobs/backend-engineer",
        ]),
      ).toBe(1);
      expect(
        usage.siteYieldMetrics({ windowDays: 30 }).bySiteId[String(ats!.id)],
      ).toMatchObject({
        jobsFound: 1,
        jobsOnlyHere: 1,
        fit65Found: 1,
        fit65OnlyHere: 1,
      });

      // Legacy hidden rows with Closed: stage_note (hide_owner NULL), closed resume
      // posting_result_json, and closed applications are also excluded as known closures.
      const legacyClosed = "https://careers.example.test/jobs/legacy-soft-404";
      const resumeClosed = "https://careers.example.test/jobs/resume-closed";
      const appClosed = "https://careers.example.test/jobs/app-closed";
      const extra = store.saveFoundJobs({
        searchId: null,
        jobs: [
          posting(careers, legacyClosed, "Legacy Closed Role"),
          posting(careers, resumeClosed, "Resume Closed Role"),
          posting(careers, appClosed, "App Closed Role"),
        ],
      });
      expect(extra.added).toHaveLength(3);
      store.setFit(
        extra.added.map((id) => ({
          id,
          score: 75,
          summary: "Fit",
          reasons: [],
          gaps: [],
        })),
      );
      store
        .sql(
          "UPDATE jobs SET stage='hidden', hide_owner=NULL, stage_note='Closed: 404 soft-closed listing.' WHERE id=?",
        )
        .run(extra.added[0]!);
      store
        .sql(
          `INSERT INTO resumes (job_id, level, state, error, posting_result_json, updated_at)
           VALUES (?, 'tailored', 'failed', 'The posting is closed: Filled.', '{"category":"closed","reason":"Filled."}', ?)`,
        )
        .run(extra.added[1]!, Date.now());
      store
        .sql(
          `INSERT INTO applications (job_id, mode, state, posting_closed, queued_at, updated_at, submitted_at)
           VALUES (?, 'autonomous_submit', 'stopped', 1, ?, ?, NULL)`,
        )
        .run(extra.added[2]!, Date.now(), Date.now());

      expect(
        usage.siteYieldMetrics({ windowDays: 30 }).bySiteId[
          String(careers!.id)
        ],
      ).toMatchObject({
        jobsFound: 0,
        jobsOnlyHere: 0,
        fit65Found: 0,
        fit65OnlyHere: 0,
      });
    } finally {
      store.close();
    }
  });

  it("persists non-secret ai_provider_settings and per-stage overrides without API keys", () => {
    const store = openJobStore(":memory:");
    try {
      const settingsStore = createAiProviderSettingsStore(store);
      expect(settingsStore.read()).toMatchObject({
        configuredInApp: false,
        providerId: "opencode_go",
        apiMode: "responses",
        model: "muse-ember-1.1",
        stageOverrides: {},
      });

      const updated = settingsStore.update({
        configuredInApp: true,
        providerId: "deepseek",
        model: "deepseek-chat",
        reasoningEffort: "medium",
        stageOverrides: {
          writing: {
            providerId: "openai",
            baseUrl: "https://api.openai.com/v1",
            apiMode: "responses",
            model: "gpt-6.2-sol",
            reasoningEffort: "high",
          },
        },
      });
      expect(updated.configuredInApp).toBe(true);
      expect(updated.providerId).toBe("deepseek");
      expect(updated.stageOverrides.writing?.model).toBe("gpt-6.2-sol");

      // Schema contains zero API key columns.
      const columns = (
        store.db
          .prepare("SELECT name FROM pragma_table_info('ai_provider_settings')")
          .all() as { name: string }[]
      ).map((col) => col.name);
      expect(columns.some((col) => /key|secret|token/iu.test(col))).toBe(false);
    } finally {
      store.close();
    }
  });

  it("aligns an untouched pre-#700 default row with the current defaults and never touches configured rows", () => {
    const legacy = (configured: 0 | 1, updatedAt: string | null) => {
      const store = openJobStore(":memory:");
      store.db
        .prepare(
          `UPDATE ai_provider_settings
           SET configured_in_app = ?, provider_id = 'opencode_go',
               api_mode = 'chat_completions', model = 'deepseek-v4.1-flash',
               reasoning_effort = 'high', updated_at = ?
           WHERE id = 1`,
        )
        .run(configured, updatedAt);
      return store;
    };

    const untouched = legacy(0, null);
    try {
      const settings = createAiProviderSettingsStore(untouched);
      expect(settings.read()).toMatchObject({
        configuredInApp: false,
        providerId: "opencode_go",
        apiMode: "responses",
        model: "muse-ember-1.1",
        reasoningEffort: "high",
        updatedAt: null,
      });
      // A partial save that turns in-app settings on keeps Ember.
      expect(settings.update({ configuredInApp: true })).toMatchObject({
        configuredInApp: true,
        apiMode: "responses",
        model: "muse-ember-1.1",
        reasoningEffort: "high",
      });
    } finally {
      untouched.close();
    }

    // An untouched retired muse-ember-1.1-free promo row aligns to muse-ember-1.1.
    const retiredFree = openJobStore(":memory:");
    try {
      retiredFree.db
        .prepare(
          `UPDATE ai_provider_settings
           SET configured_in_app = 0, provider_id = 'opencode_go',
               api_mode = 'responses', model = 'muse-ember-1.1-free',
               reasoning_effort = 'high', updated_at = NULL
           WHERE id = 1`,
        )
        .run();
      const settings = createAiProviderSettingsStore(retiredFree);
      expect(settings.read()).toMatchObject({
        configuredInApp: false,
        providerId: "opencode_go",
        apiMode: "responses",
        model: "muse-ember-1.1",
        reasoningEffort: "high",
        updatedAt: null,
      });
    } finally {
      retiredFree.close();
    }

    // An unconfigured row saved earlier still cannot resurrect DeepSeek
    // through a partial save that omits the model and API mode.
    const savedUnconfigured = legacy(0, "2026-12-01T00:00:00.000Z");
    try {
      const settings = createAiProviderSettingsStore(savedUnconfigured);
      expect(settings.update({ configuredInApp: true })).toMatchObject({
        model: "muse-ember-1.1",
        apiMode: "responses",
      });
    } finally {
      savedUnconfigured.close();
    }

    // DeepSeek chosen in the app stays DeepSeek.
    const configured = legacy(1, "2026-12-01T00:00:00.000Z");
    try {
      const settings = createAiProviderSettingsStore(configured);
      expect(settings.read()).toMatchObject({
        configuredInApp: true,
        apiMode: "chat_completions",
        model: "deepseek-v4.1-flash",
      });
      expect(settings.update({ reasoningEffort: "medium" })).toMatchObject({
        model: "deepseek-v4.1-flash",
        apiMode: "chat_completions",
        reasoningEffort: "medium",
      });
    } finally {
      configured.close();
    }

    // Explicitly choosing DeepSeek while turning settings on is honored.
    const explicit = legacy(0, null);
    try {
      const settings = createAiProviderSettingsStore(explicit);
      expect(
        settings.update({
          configuredInApp: true,
          model: "deepseek-v4.1-flash",
          apiMode: "chat_completions",
        }),
      ).toMatchObject({
        model: "deepseek-v4.1-flash",
        apiMode: "chat_completions",
      });
    } finally {
      explicit.close();
    }
  });

  it("tracks ai_usage summary cache in O(1) across inserts, updates, deletes, resets, external writes, and 20k rows", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-ai-usage-rev-"));
    const dbPath = path.join(dir, "job-finder.sqlite");
    const store = openJobStore(dbPath);
    const other = openJobStore(dbPath);
    try {
      const usage = createAiUsageStore(store);
      const otherUsage = createAiUsageStore(other);
      const nowMs = new Date(2026, 11, 20, 12, 0, 0).getTime();

      store.transaction(() => {
        const insert = store.sql(
          `INSERT INTO ai_usage (
             request_id, attempt, created_at, purpose, provider, model,
             input_tokens, cached_input_tokens, output_tokens, reasoning_tokens,
             estimated_cost_usd, site_id, status
           ) VALUES (?, 1, ?, 'fit_batch', 'opencode_go', 'muse-ember-1.1', 1000, 500, 100, 20, 0.001, ?, 'ok')`,
        );
        for (let i = 1; i <= 20_000; i++) {
          insert.run(
            `bulk-${i}`,
            nowMs - ((i % 25) + 1) * DAY_MS,
            (i % 20) + 1,
          );
        }
      });

      const initial = usage.summary({ windowDays: 30, nowMs });
      expect(initial.last30d.calls).toBe(20_000);

      // The first millisecond ages out the rows exactly seven days old.
      expect(
        usage.summary({ windowDays: 30, nowMs: nowMs + 1 }).last7d.calls,
      ).toBe(initial.last7d.calls - 800);
      // Warm hits in the same window only read the revision metadata.
      const gets = vi.spyOn(StatementSync.prototype, "get");
      const scans = vi.spyOn(StatementSync.prototype, "all");
      try {
        for (let i = 0; i < 20; i++) {
          const hit = usage.summary({ windowDays: 30, nowMs: nowMs + i + 1 });
          expect(hit.last30d.calls).toBe(20_000);
        }
        expect(scans).not.toHaveBeenCalled();
        const queries = gets.mock.contexts.map(
          (stmt) => (stmt as StatementSync).sourceSQL,
        );
        expect(
          queries.filter((query) => query.includes("pragma_data_version")),
        ).toHaveLength(20);
        expect(queries.some((query) => /FROM ai_usage\b/iu.test(query))).toBe(
          false,
        );
      } finally {
        gets.mockRestore();
        scans.mockRestore();
      }

      // Same-connection INSERT invalidates immediately.
      usage.record({
        requestId: "fresh-insert",
        attempt: 1,
        createdAt: nowMs - 1_000,
        purpose: "search",
        provider: "opencode_go",
        model: "muse-ember-1.1",
        inputTokens: 500,
        cachedInputTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
        estimatedCostUsd: 0.01,
        status: "ok",
      });
      expect(usage.summary({ windowDays: 30, nowMs }).last30d.calls).toBe(
        20_001,
      );

      // Same-connection UPDATE invalidates immediately.
      store
        .sql(
          "UPDATE ai_usage SET estimated_cost_usd = 1.0 WHERE request_id = 'fresh-insert'",
        )
        .run();
      expect(
        usage.summary({ windowDays: 30, nowMs }).today.estimatedCostUsd,
      ).toBeCloseTo(1.0, 6);

      // Same-connection DELETE invalidates immediately.
      store.sql("DELETE FROM ai_usage WHERE request_id = 'fresh-insert'").run();
      expect(usage.summary({ windowDays: 30, nowMs }).last30d.calls).toBe(
        20_000,
      );

      // External-connection commit invalidates via pragma_data_version.
      otherUsage.record({
        requestId: "external-insert",
        attempt: 1,
        createdAt: nowMs - 500,
        purpose: "apply",
        provider: "opencode_go",
        model: "muse-ember-1.1",
        inputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 10,
        reasoningTokens: 0,
        estimatedCostUsd: 0.02,
        status: "ok",
      });
      expect(usage.summary({ windowDays: 30, nowMs }).last30d.calls).toBe(
        20_001,
      );

      store.db.exec("DELETE FROM temp.ai_usage_revision");
      expect(usage.summary({ windowDays: 30, nowMs }).last30d.calls).toBe(
        20_001,
      );
      store
        .sql("DELETE FROM ai_usage WHERE request_id = 'external-insert'")
        .run();
      expect(usage.summary({ windowDays: 30, nowMs }).last30d.calls).toBe(
        20_000,
      );

      // Reset clears table and reinstalls temp revision triggers cleanly.
      resetJobStore(store);
      expect(usage.summary({ windowDays: 30, nowMs }).last30d.calls).toBe(0);
    } finally {
      other.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
