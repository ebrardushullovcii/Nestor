import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createPriorRoleDecisions } from "./prior-role-decisions";
import { type PriorDecisionTarget } from "./prior-decisions-for-questions";
import { openJobStore } from "../../open-job-store";

const tempDirs: string[] = [];

function createTempStore() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nestor-prior-decisions-"));
  tempDirs.push(dir);
  return openJobStore(path.join(dir, "jobs.sqlite"));
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("createPriorRoleDecisions", () => {
  it("preserves match precedence, ordering, multi-role grouping, and employer choice rules in forQuestions", () => {
    const store = createTempStore();
    try {
      const { sql } = store;
      const baseAt = Date.parse("2026-12-01T10:00:00.000Z");

      store.transaction(() => {
        const insJob = sql(
          `INSERT INTO jobs (id, stage, stage_at, title, company, location, work_modes, fit_score, fit_summary, found_at, seen_at, source_label, url, apply_url)
           VALUES (?, 'applied', ?, ?, ?, 'Remote', 1, 80, 'Fit', ?, ?, 'Board', ?, ?)`,
        );
        const insApp = sql(
          `INSERT INTO applications (id, job_id, mode, state, attempt, queued_at, updated_at, submitted_at)
           VALUES (?, ?, 'autonomous_submit', 'submitted', 1, ?, ?, ?)`,
        );
        const insNY = sql(
          `INSERT INTO needs_you (id, kind, answer_key, country, site_origin, prompt, prompt_key, fact_key, reuse_prompt, input, multiple, options_json, opened_at, resolved_at, answer, answer_scope)
           VALUES (?, 'question', ?, 'DE', ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, '')`,
        );
        const insLink = sql(
          `INSERT INTO application_needs_you (application_id, attempt, field_key, task_id) VALUES (?, 1, ?, ?)`,
        );

        insJob.run(
          1,
          baseAt,
          "Staff Engineer",
          "Acme Corp",
          baseAt,
          baseAt,
          "https://board.test/jobs/1",
          "https://ats.test/acme/jobs/1",
        );
        insJob.run(
          2,
          baseAt,
          "Principal Engineer",
          "Acme Inc.",
          baseAt,
          baseAt,
          "https://board.test/jobs/2",
          "https://ats.test/acme/jobs/2",
        );
        insJob.run(
          3,
          baseAt,
          "Backend Engineer",
          "Beta Labs",
          baseAt,
          baseAt,
          "https://board.test/jobs/3",
          "https://ats.test/beta/jobs/3",
        );
        insApp.run(1, 1, baseAt, baseAt, baseAt);
        insApp.run(2, 2, baseAt, baseAt, baseAt);
        insApp.run(3, 3, baseAt, baseAt, baseAt);

        const threeChoices = JSON.stringify([
          "Immediate",
          "30 days",
          "60 days",
        ]);
        const shortChoices = JSON.stringify(["Yes", "No"]);

        // Task 10: matches by answer_key, fact_key, AND employer choices -> must rank as same_question, and group apps 1 & 2.
        insNY.run(
          10,
          "ak_notice",
          "https://ats.test",
          "Notice period?",
          "notice period",
          "notice_fact",
          "choice",
          0,
          threeChoices,
          baseAt,
          baseAt + 1000,
          "30 days",
        );
        insLink.run(1, "f10a", 10);
        insLink.run(2, "f10b", 10);

        // Task 11: newer, matches by prompt_key only -> same_question, must appear before Task 10 (resolved_at DESC).
        insNY.run(
          11,
          "ak_other",
          "https://ats.test",
          "Notice period?",
          "notice period",
          null,
          "choice",
          0,
          threeChoices,
          baseAt,
          baseAt + 3000,
          "Immediate",
        );
        insLink.run(3, "f11", 11);

        // Task 12: matches by fact_key AND employer choices -> must rank as same_fact.
        insNY.run(
          12,
          "ak_fact_only",
          "https://ats.test",
          "Earliest start?",
          "earliest start",
          "notice_fact",
          "choice",
          0,
          threeChoices,
          baseAt,
          baseAt + 2000,
          "60 days",
        );
        insLink.run(1, "f12", 12);

        // Task 13: matches ONLY by same_employer_choices (Acme Corp vs Acme Inc. with >=3 choices).
        insNY.run(
          13,
          "ak_choices_only",
          "https://ats.test",
          "Availability window?",
          "availability window",
          null,
          "choice",
          0,
          threeChoices,
          baseAt,
          baseAt + 500,
          "30 days",
        );
        insLink.run(1, "f13", 13);

        // Task 14: short choice list (<3) at same employer -> must NOT match via same_employer_choices.
        insNY.run(
          14,
          "ak_short",
          "https://ats.test",
          "Relocate?",
          "relocate",
          null,
          "choice",
          0,
          shortChoices,
          baseAt,
          baseAt + 4000,
          "Yes",
        );
        insLink.run(1, "f14", 14);

        // Task 15: different employer with identical 3 choices -> must NOT match via same_employer_choices.
        insNY.run(
          15,
          "ak_beta_choices",
          "https://ats.test",
          "Beta start?",
          "beta start",
          null,
          "choice",
          0,
          threeChoices,
          baseAt,
          baseAt + 4500,
          "60 days",
        );
        insLink.run(3, "f15", 15);
      });

      const decisions = createPriorRoleDecisions(store);
      const targets: PriorDecisionTarget[] = [
        {
          id: 100,
          answer_key: "ak_notice",
          prompt_key: "notice period",
          fact_key: "notice_fact",
          input: "choice",
          multiple: 0,
          options_json: JSON.stringify(["Immediate", "30 days", "60 days"]),
          fields: [
            {
              company: "Acme Inc.",
              options_json: JSON.stringify(["Immediate", "30 days", "60 days"]),
            },
          ],
        },
        {
          id: 101,
          answer_key: "ak_unmatched_short",
          prompt_key: "unrelated short",
          input: "choice",
          multiple: 0,
          options_json: JSON.stringify(["Yes", "No"]),
          fields: [
            {
              company: "Acme Inc.",
              options_json: JSON.stringify(["Yes", "No"]),
            },
          ],
        },
        {
          id: 102,
          answer_key: "ak_file",
          prompt_key: "upload cv",
          input: "file",
          options_json: "[]",
          fields: [{ company: "Acme Inc." }],
        },
      ];

      const map = decisions.forQuestions(targets);
      expect(map.has(101)).toBe(false);
      expect(map.has(102)).toBe(false);

      const list = map.get(100)!;
      expect(list.map((d) => [d.taskId, d.match])).toEqual([
        [11, "same_question"],
        [12, "same_fact"],
        [10, "same_question"],
        [13, "same_employer_choices"],
      ]);
      // Task 10 grouped both application 1 and application 2 without duplicating the decision.
      const task10 = list.find((d) => d.taskId === 10)!;
      expect(task10.roles.map((r) => r.applicationId)).toEqual([1, 2]);

      sql("UPDATE needs_you SET options_json = '{' WHERE id = 14").run();
      sql("UPDATE needs_you SET options_json = 'null' WHERE id = 15").run();
      expect(decisions.forQuestions(targets)).toEqual(map);
    } finally {
      store.close();
    }
  });

  it("isolates unrelated employers on shared ATS hosts and matches observed/escaped posting URLs in forApplication", () => {
    const store = createTempStore();
    try {
      const { sql } = store;
      const baseAt = Date.parse("2026-12-01T10:00:00.000Z");
      const postingUuid = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
      const postingUrl = `https://boards.ats.example.test/jobs/${postingUuid}`;

      store.transaction(() => {
        const insJob = sql(
          `INSERT INTO jobs (id, stage, stage_at, title, company, location, work_modes, fit_score, fit_summary, found_at, seen_at, source_label, url, apply_url)
           VALUES (?, 'applied', ?, ?, ?, 'Remote', 1, 80, 'Fit', ?, ?, 'Board', ?, ?)`,
        );
        const insApp = sql(
          `INSERT INTO applications (id, job_id, mode, state, attempt, queued_at, updated_at, submitted_at)
           VALUES (?, ?, 'autonomous_submit', 'submitted', 1, ?, ?, ?)`,
        );
        const insDetail = sql(
          `INSERT INTO application_details (application_id, attempt, resume_artifact_json, execution_json, review_json, authority_envelope_id, profile_digest)
           VALUES (?, 1, '{}', ?, ?, 'auth_1', 'pd1')`,
        );
        const insNY = sql(
          `INSERT INTO needs_you (id, kind, answer_key, country, site_origin, prompt, prompt_key, reuse_prompt, input, multiple, options_json, opened_at, resolved_at, answer, answer_scope)
           VALUES (?, 'question', ?, 'DE', ?, ?, ?, 1, 'text', 0, '[]', ?, ?, ?, '')`,
        );
        const insLink = sql(
          `INSERT INTO application_needs_you (application_id, attempt, field_key, task_id) VALUES (?, 1, ?, ?)`,
        );

        // Target app (1): Northwind Cloud on shared ATS host.
        insJob.run(
          1,
          baseAt,
          "Platform Engineer",
          "Northwind Cloud",
          baseAt,
          baseAt,
          "https://board.test/jobs/nw-1",
          postingUrl,
        );
        insApp.run(1, 1, baseAt, baseAt, baseAt);

        // App 2: Same employer with legal suffix -> should match.
        insJob.run(
          2,
          baseAt,
          "Systems Engineer",
          "Northwind Cloud Inc.",
          baseAt,
          baseAt,
          "https://board.test/jobs/nw-2",
          "https://boards.ats.example.test/jobs/11111111-2222-3333-4444-555555555555",
        );
        insApp.run(2, 2, baseAt, baseAt, baseAt);
        insNY.run(
          20,
          "ak_nw",
          "https://boards.ats.example.test",
          "Preferred team?",
          "preferred team",
          baseAt,
          baseAt + 1000,
          "Core",
        );
        insLink.run(2, "f20", 20);

        // App 3: Agency spelling, different URL in jobs table, but \u-escaped observed replay.lastUrl matches target posting UUID!
        insJob.run(
          3,
          baseAt,
          "Platform Engineer",
          "RecruitCo Agency",
          baseAt,
          baseAt,
          "https://agency.test/jobs/999",
          "https://agency.test/apply/999",
        );
        insApp.run(3, 3, baseAt, baseAt, baseAt);
        const escapedUrl = postingUrl.replace("boards", "\\u0062oards");
        insDetail.run(3, `{"replay":{"lastUrl":"${escapedUrl}"}}`, null);
        insNY.run(
          30,
          "ak_agency",
          "https://agency.test",
          "Salary range?",
          "salary range",
          baseAt,
          baseAt + 2000,
          "140k",
        );
        insLink.run(3, "f30", 30);

        // App 4: Unrelated employer sharing the exact same ATS host -> must NOT leak.
        insJob.run(
          4,
          baseAt,
          "Product Engineer",
          "OtherCorp",
          baseAt,
          baseAt,
          "https://board.test/jobs/oc-4",
          "https://boards.ats.example.test/jobs/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        );
        insApp.run(4, 4, baseAt, baseAt, baseAt);
        insDetail.run(
          4,
          JSON.stringify({
            replay: {
              lastUrl:
                "https://boards.ats.example.test/jobs/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
            },
          }),
          JSON.stringify({
            pageUrl:
              "https://boards.ats.example.test/jobs/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          }),
        );
        insNY.run(
          40,
          "ak_other",
          "https://boards.ats.example.test",
          "OtherCorp Q?",
          "othercorp q",
          baseAt,
          baseAt + 3000,
          "Secret",
        );
        insLink.run(4, "f40", 40);

        // Two links for one role. The first matches the employer but has a
        // different scope. The later compatible link must not replace it.
        insJob.run(
          5,
          baseAt,
          "Architect",
          "Northwind Cloud",
          baseAt,
          baseAt,
          "https://board.test/jobs/nw-5",
          null,
        );
        insJob.run(
          6,
          baseAt,
          "Architect",
          "Northwind Cloud",
          baseAt,
          baseAt,
          "https://board.test/jobs/nw-6",
          null,
        );
        insApp.run(5, 5, baseAt, baseAt, baseAt);
        insApp.run(6, 6, baseAt, baseAt, baseAt);
        insNY.run(
          50,
          "ak_shared",
          "https://boards.ats.example.test",
          "Team?",
          "team",
          baseAt,
          baseAt + 3500,
          "Infrastructure",
        );
        insLink.run(5, "f50a", 50);
        insLink.run(6, "f50b", 50);
        sql(
          `UPDATE application_needs_you SET question_context_json = '{"siteOrigin":""}' WHERE application_id = 5`,
        ).run();

        // Own task on app 1 -> must be excluded.
        insNY.run(
          10,
          "ak_own",
          "https://boards.ats.example.test",
          "Own Q?",
          "own q",
          baseAt,
          baseAt + 4000,
          "Own",
        );
        insLink.run(1, "f10", 10);
      });

      const decisions = createPriorRoleDecisions(store);
      const found = decisions.forApplication(
        1,
        "https://boards.ats.example.test",
      );
      expect(
        found.map((d) => [d.priorRole.company, d.prompt, d.answer]),
      ).toEqual([
        ["Northwind Cloud Inc.", "Preferred team?", "Core"],
        ["RecruitCo Agency", "Salary range?", "140k"],
      ]);

      // URL parsing decodes escaped host bytes before comparing posting targets.
      const encoded = postingUrl.replace("boards", "%62oards");
      sql(
        "UPDATE application_details SET execution_json = ? WHERE application_id = 3",
      ).run(JSON.stringify({ replay: { lastUrl: encoded } }));
      expect(
        decisions.forApplication(1, "https://boards.ats.example.test"),
      ).toEqual(found);
    } finally {
      store.close();
    }
  });

  it("handles 100 open questions x 400 resolved one-role answers without quadratic blowup", () => {
    const store = createTempStore();
    try {
      const { sql } = store;
      const baseAt = Date.parse("2026-12-01T10:00:00.000Z");
      const opts = JSON.stringify([
        "Choice 1",
        "Choice 2",
        "Choice 3",
        "Choice 4",
      ]);

      store.transaction(() => {
        const insJob = sql(
          `INSERT INTO jobs (id, stage, stage_at, title, company, location, work_modes, fit_score, fit_summary, found_at, seen_at, source_label, url, apply_url)
           VALUES (?, 'applied', ?, ?, ?, 'Remote', 1, 80, 'Fit', ?, ?, 'Board', ?, ?)`,
        );
        const insApp = sql(
          `INSERT INTO applications (id, job_id, mode, state, attempt, queued_at, updated_at, submitted_at)
           VALUES (?, ?, 'autonomous_submit', 'submitted', 1, ?, ?, ?)`,
        );
        const insDetail = sql(
          `INSERT INTO application_details (application_id, attempt, resume_artifact_json, execution_json, review_json, authority_envelope_id, profile_digest)
           VALUES (?, 1, '{}', ?, ?, 'auth_1', 'pd1')`,
        );
        const insNY = sql(
          `INSERT INTO needs_you (id, kind, answer_key, country, site_origin, prompt, prompt_key, reuse_prompt, input, multiple, options_json, opened_at, resolved_at, answer, answer_scope)
           VALUES (?, 'question', ?, 'DE', 'https://ats.example.test', ?, ?, 1, 'choice', 0, ?, ?, ?, 'Choice 1', '')`,
        );
        const insLink = sql(
          `INSERT INTO application_needs_you (application_id, attempt, field_key, task_id) VALUES (?, 1, ?, ?)`,
        );

        for (let i = 1; i <= 400; i++) {
          const company = `Company ${(i % 200) + 1}`;
          const applyUrl = `https://ats.example.test/company${(i % 200) + 1}/apply/${1000 + i}`;
          insJob.run(
            i,
            baseAt,
            `Engineer ${i}`,
            company,
            baseAt,
            baseAt,
            `https://board.test/jobs/${i}`,
            applyUrl,
          );
          insApp.run(i, i, baseAt, baseAt, baseAt);
          insDetail.run(
            i,
            JSON.stringify({ replay: { lastUrl: applyUrl } }),
            JSON.stringify({ pageUrl: applyUrl }),
          );
          insNY.run(
            i,
            `qkey_${i % 100}`,
            `Question ${i}?`,
            `question ${i}`,
            opts,
            baseAt,
            baseAt + i * 1000,
          );
          insLink.run(i, `f_${i}`, i);
        }
      });

      const decisions = createPriorRoleDecisions(store);
      const targets: PriorDecisionTarget[] = Array.from(
        { length: 100 },
        (_, i) => ({
          id: 1000 + i,
          answer_key: `qkey_${i}`,
          prompt_key: `unrelated_${i}`,
          input: "choice",
          multiple: 0,
          options_json: opts,
          fields: [{ company: `Company ${(i % 200) + 1}`, options_json: opts }],
        }),
      );

      const parses = vi.spyOn(JSON, "parse");
      try {
        const map = decisions.forQuestions(targets);
        expect(
          parses.mock.calls.filter(([text]) => text === opts),
        ).toHaveLength(1);
        expect(map.size).toBe(100);
        expect(map.get(1001)?.some((d) => d.match === "same_question")).toBe(
          true,
        );

        parses.mockClear();
        const appDecisions = decisions.forApplication(
          1,
          "https://ats.example.test",
        );
        // Only the target's journal is needed. Company 2's other role matches by name and origin.
        const journals = parses.mock.calls
          .map(([text]) => text)
          .filter(
            (text) => text.includes("lastUrl") || text.includes("pageUrl"),
          );
        expect(journals.length).toBeGreaterThan(0);
        expect(journals.every((text) => text.includes('/apply/1001"'))).toBe(
          true,
        );
        expect(appDecisions).toHaveLength(1);
        expect(appDecisions[0]?.priorRole.title).toBe("Engineer 201");
      } finally {
        parses.mockRestore();
      }
    } finally {
      store.close();
    }
  });
});
