import type { FoundJob } from "@nestor/contracts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { querySameUrlSendLedgerMatches } from "../../sends/ledger/posting-send-ledger";
import { createApplicationStore } from "../../applications/application-store";
import { approveOriginalResumesForTests, resetJobStore } from "../../job-store";
import { createStatements } from "../../shared/statements";
import type { JobStore } from "../../shared/store";
import {
  isSpecificApplyUrl,
  normalizeUrl,
  sanitizeApplyUrl,
  hasUniquePostingTarget,
} from "../../postings/urls";
import { sameFormEmployer } from "../../postings/employer-names";
import {
  employerApplyTarget,
  offBoardPortalPostingKey,
  sameApplyPosting,
} from "../../postings/apply-targets";
import { savedPostingFacts } from "../duplicates/posting-facts";
import { openJobStore } from "../../open-job-store";
import { isNonPostingApplyUrl } from "../../postings/non-posting-urls";
import { hasPostingIdentifierSegment } from "../../postings/unique-posting-target";

describe("offBoardPortalPostingKey and portal campaign URLs", () => {
  const listingA = "https://board-a.test/jobs/role-1";
  const listingB = "https://board-b.test/jobs/role-2";

  it("returns null for bare utm_campaign and bare campaign on a generic off-board portal", () => {
    const bareUtm =
      "https://careers.co/apply?utm_source=board_a&utm_campaign=senior_fullstack";
    const bareCampaign = "https://careers.co/apply?campaign=senior_fullstack";

    expect(offBoardPortalPostingKey(listingA, bareUtm)).toBeNull();
    expect(isSpecificApplyUrl(bareUtm)).toBe(false);
    expect(employerApplyTarget(listingA, bareUtm)).toBeNull();

    expect(offBoardPortalPostingKey(listingA, bareCampaign)).toBeNull();
    expect(isSpecificApplyUrl(bareCampaign)).toBe(false);
    expect(employerApplyTarget(listingA, bareCampaign)).toBeNull();

    // Shared URL normalization must preserve distinct ?campaign= values on listing URLs.
    expect(normalizeUrl("https://board.test/jobs?campaign=req42")).not.toBe(
      normalizeUrl("https://board.test/jobs?campaign=req43"),
    );
  });

  it("ignores generic placeholder values in posting params", () => {
    expect(
      offBoardPortalPostingKey(
        listingA,
        "https://careers.co/apply?role=general&utm_campaign=spring",
      ),
    ).toBeNull();
    expect(
      offBoardPortalPostingKey(listingA, "https://careers.co/apply?job=apply"),
    ).toBeNull();
  });

  it("extracts matching keys for explicit posting identifier params regardless of marketing params", () => {
    const keyA = offBoardPortalPostingKey(
      listingA,
      "https://careers.co/apply?utm_source=board_a&utm_campaign=q4&role=senior_fullstack",
    );
    const keyB = offBoardPortalPostingKey(
      listingB,
      "https://careers.co/apply?utm_source=board_b&utm_campaign=spring&role=senior_fullstack",
    );
    expect(keyA).not.toBeNull();
    expect(keyA).toBe(keyB);

    const jobIdA = offBoardPortalPostingKey(
      listingA,
      "https://careers.co/apply?job_id=42&utm_campaign=alpha",
    );
    const jobIdB = offBoardPortalPostingKey(
      listingB,
      "https://careers.co/apply?job_id=42&campaign=beta",
    );
    expect(jobIdA).not.toBeNull();
    expect(jobIdA).toBe(jobIdB);

    expect(
      offBoardPortalPostingKey(
        listingA,
        "https://careers.co/apply?opening=eng-payments",
      ),
    ).toBe(
      offBoardPortalPostingKey(
        listingB,
        "https://careers.co/apply?opening=eng-payments&utm_campaign=other",
      ),
    );
  });

  it("extracts matching keys when corroborating path or SPA hash posting IDs are present alongside utm_campaign", () => {
    const hashA = offBoardPortalPostingKey(
      listingA,
      "https://careers.co/apply?utm_campaign=q4#/jobs/req-4201",
    );
    const hashB = offBoardPortalPostingKey(
      listingB,
      "https://careers.co/apply?utm_campaign=spring#/jobs/req-4201",
    );
    expect(hashA).not.toBeNull();
    expect(hashA).toBe(hashB);

    const pathA = offBoardPortalPostingKey(
      listingA,
      "https://careers.co/jobs/req-4201/apply?utm_campaign=q4",
    );
    const pathB = offBoardPortalPostingKey(
      listingB,
      "https://careers.co/jobs/req-4201?utm_campaign=spring",
    );
    expect(pathA).not.toBeNull();
    expect(pathA).toBe(pathB);
  });
});

describe("isNonPostingApplyUrl shared applied-list and portal paths", () => {
  it("excludes shared applied-jobs list and candidate portal URLs while preserving distinct job postings", () => {
    for (const nonPosting of [
      "https://wellfound.com/jobs/applications",
      "https://wellfound.com/jobs/applications/applied",
      "https://jobs.example.test/candidate/applications",
      "https://jobs.example.test/applicant/applications",
      "https://jobs.example.test/account/applications",
      "https://jobs.example.test/my-applications",
      "https://jobs.example.test/applied-jobs",
      "https://jobs.example.test/jobs/applied",
      "https://acme.wd5.myworkdayjobs.com/en-US/External/userHome",
      "https://acme.wd5.myworkdayjobs.com/en-US/External/jobTasks/completed/application",
    ]) {
      expect(isNonPostingApplyUrl(nonPosting)).toBe(true);
      expect(sanitizeApplyUrl(nonPosting)).toBeNull();
    }

    for (const postingUrl of [
      "https://wellfound.com/jobs/5133312-senior-frontend-engineer",
      "https://wellfound.com/jobs/4173928-staff-backend-engineer",
      "https://jobs.ashby.test/n8n/896c58a8-0388/application",
      "https://soundsnap.careers-page.test/jobs/15260662-5778-4c65-a2f7-e831a0dbbb71/confirmation",
    ]) {
      expect(isNonPostingApplyUrl(postingUrl)).toBe(false);
      expect(sanitizeApplyUrl(postingUrl)).toBe(postingUrl);
    }
  });
});

describe("posting facts cache soundness and linear cross-board merges", () => {
  const stores: JobStore[] = [];
  const open = (): JobStore => {
    const store = openJobStore(":memory:");
    stores.push(store);
    return store;
  };
  const jobFixture = (overrides: Partial<FoundJob>): FoundJob => ({
    title: "Backend Engineer",
    company: "Real Employer",
    location: "Remote, Worldwide",
    workModes: ["remote"],
    url: "https://0.example/jobs/backend-engineer",
    applyUrl: null,
    sourceId: "site-0",
    sourceLabel: "Site 0",
    sourceJobId: null,
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: "Build reliable backend services.",
    facts: { fullListingRead: true },
    ...overrides,
  });

  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  it("reuses cached posting facts and source_count across cross-board merges without rescanning sightings", () => {
    const store = open();
    const [firstId] = store.saveFoundJobs({
      searchId: "s1",
      jobs: [jobFixture({})],
    }).added as [number];
    const allSpy = vi.spyOn(StatementSync.prototype, "all");
    const runSpy = vi.spyOn(StatementSync.prototype, "run");
    try {
      for (let i = 1; i <= 25; i++) {
        const res = store.saveFoundJobs({
          searchId: "s1",
          jobs: [
            jobFixture({
              url: `https://${i}.example/jobs/backend-engineer`,
              sourceId: `site-${i}`,
              sourceLabel: `Site ${i}`,
            }),
          ],
        });
        expect(res.ids).toEqual([firstId]);
        expect(res.merged).toEqual([firstId]);
      }
      const sightingReads = allSpy.mock.contexts.filter((stmt) =>
        (stmt as StatementSync).sourceSQL.includes(
          "SELECT url, site, apply_url FROM job_sightings",
        ),
      );
      const countDistinctRuns = runSpy.mock.contexts.filter((stmt) =>
        (stmt as StatementSync).sourceSQL.includes("count(DISTINCT site)"),
      );
      expect(sightingReads.length).toBe(0);
      expect(countDistinctRuns.length).toBe(0);
    } finally {
      allSpy.mockRestore();
      runSpy.mockRestore();
    }
    const saved = store.getJob(firstId)!;
    expect(saved.sourceCount).toBe(26);
    expect(saved.sightings).toHaveLength(26);
    const facts = savedPostingFacts(store.sql, firstId);
    expect(facts.boards.size).toBe(26);
    expect(facts.listings.size).toBe(26);
  });

  it("refreshes cached posting facts across direct SQL mutations, rollbacks, reset, another connection, and raw connections", () => {
    const dir = mkdtempSync(join(tmpdir(), "nestor-posting-facts-"));
    const file = join(dir, "store.sqlite");
    const store = openJobStore(file);
    const other = new DatabaseSync(file);
    try {
      const [id] = store.saveFoundJobs({
        searchId: "s1",
        jobs: [jobFixture({})],
      }).added as [number];
      expect(savedPostingFacts(store.sql, id).targets).toEqual(new Set());

      // Direct SQL mutation on jobs.apply_url invalidates the cache.
      store
        .sql("UPDATE jobs SET apply_url = ? WHERE id = ?")
        .run("https://ats.test/real-employer/req-101", id);
      expect(savedPostingFacts(store.sql, id).targets).toEqual(
        new Set(["ats.test/real-employer/req-101"]),
      );

      // Transaction rollback discards speculative in-place cache updates.
      expect(() =>
        store.transaction(() => {
          store.saveFoundJobs({
            searchId: "s1",
            jobs: [
              jobFixture({
                url: "https://rollback.example/jobs/backend-engineer",
                sourceId: "rollback-site",
                sourceLabel: "Rollback Site",
                applyUrl: "https://ats.test/real-employer/req-101",
              }),
            ],
          });
          expect(
            savedPostingFacts(store.sql, id).boards.has("rollback.example"),
          ).toBe(true);
          throw new Error("rollback");
        }),
      ).toThrow("rollback");
      // Write another change before reading to verify total_changes() never collides.
      store
        .sql("UPDATE jobs SET location = ? WHERE id = ?")
        .run("Berlin, Germany", id);
      const afterRollback = savedPostingFacts(store.sql, id);
      expect(afterRollback.boards.has("rollback.example")).toBe(false);
      expect(afterRollback.location).toBe("Berlin, Germany");
      expect(store.getJob(id)!.sourceCount).toBe(1);

      // External connection write invalidates via PRAGMA data_version.
      other
        .prepare("UPDATE jobs SET apply_url = ? WHERE id = ?")
        .run("https://ats.test/real-employer/req-202", id);
      expect(savedPostingFacts(store.sql, id).targets).toEqual(
        new Set(["ats.test/real-employer/req-202"]),
      );

      // Raw connection without TEMP triggers reads live state without stale caching.
      const rawSql = createStatements(other);
      expect(savedPostingFacts(rawSql, id).targets).toEqual(
        new Set(["ats.test/real-employer/req-202"]),
      );
      rawSql("UPDATE jobs SET apply_url = ? WHERE id = ?").run(
        "https://ats.test/real-employer/req-303",
        id,
      );
      expect(savedPostingFacts(rawSql, id).targets).toEqual(
        new Set(["ats.test/real-employer/req-303"]),
      );

      // resetJobStore drops and recreates TEMP triggers & revision; reused ID 1 has fresh facts.
      resetJobStore(store);
      const [reusedId] = store.saveFoundJobs({
        searchId: "s2",
        jobs: [
          jobFixture({
            company: "Fresh Co",
            url: "https://fresh.example/jobs/1",
          }),
        ],
      }).added as [number];
      expect(reusedId).toBe(1);
      const freshFacts = savedPostingFacts(store.sql, reusedId);
      expect(freshFacts.boards).toEqual(new Set(["fresh.example"]));
      expect(freshFacts.targets).toEqual(new Set());
    } finally {
      other.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("isolates returned facts and rolls back an incremental merge at a savepoint", () => {
    const store = open();
    const save = (overrides: Partial<FoundJob>) =>
      store.saveFoundJobs({ searchId: null, jobs: [jobFixture(overrides)] })
        .ids[0]!;
    const id = save({ sourceJobId: "original" });
    const first = savedPostingFacts(store.sql, id);
    first.sourceIds.get("site-0")!.clear();
    first.boards.clear();
    expect(savedPostingFacts(store.sql, id).boards).toEqual(
      new Set(["0.example"]),
    );
    expect(savedPostingFacts(store.sql, id).sourceIds.get("site-0")).toEqual(
      new Set(["original"]),
    );
    store.transaction(() => {
      store.db.exec("SAVEPOINT mirror");
      expect(
        save({
          url: "https://copy.test/jobs/1",
          sourceId: "copy",
          sourceJobId: "1",
        }),
      ).toBe(id);
      expect(savedPostingFacts(store.sql, id).boards.size).toBe(2);
      store.db.exec("ROLLBACK TO mirror; RELEASE mirror");
      expect(
        save({
          url: "https://next.test/jobs/2",
          sourceId: "next",
          sourceJobId: "2",
        }),
      ).toBe(id);
    });
    const facts = savedPostingFacts(store.sql, id);
    expect(facts.boards).toEqual(new Set(["0.example", "next.test"]));
    expect(facts.sourceIds).toEqual(
      new Map([
        ["site-0", new Set(["original"])],
        ["next", new Set(["2"])],
      ]),
    );
    expect(store.getJob(id)?.sourceCount).toBe(2);
  });

  it("observes raw sighting and key edits, including writes triggered by a merge", () => {
    const store = open();
    const [id] = store.saveFoundJobs({
      searchId: null,
      jobs: [jobFixture({ sourceJobId: "old" })],
    }).ids as [number];
    store
      .sql(
        "UPDATE job_keys SET key='id:board:changed' WHERE key='id:site-0:old'",
      )
      .run();
    expect(savedPostingFacts(store.sql, id).sourceIds).toEqual(
      new Map([["board", new Set(["changed"])]]),
    );
    store
      .sql(
        "UPDATE job_sightings SET site='custom', apply_url='https://ats.test/jobs/101' WHERE job_id=?",
      )
      .run(id);
    expect(savedPostingFacts(store.sql, id).targets).toEqual(
      new Set(["ats.test/jobs/101"]),
    );
    store.db
      .exec(`CREATE TEMP TRIGGER change_source AFTER INSERT ON job_sightings
      BEGIN
        UPDATE jobs SET location='Stockholm' WHERE id=NEW.job_id;
        UPDATE job_sightings SET site='custom' WHERE job_id=NEW.job_id AND url=NEW.url;
      END;`);
    const merged = store.saveFoundJobs({
      searchId: null,
      jobs: [jobFixture({ url: "https://copy.test/jobs/1", sourceId: "copy" })],
    });
    expect(merged.merged).toEqual([id]);
    expect(savedPostingFacts(store.sql, id).location).toBe("Stockholm");
    expect(store.getJob(id)?.sourceCount).toBe(1);
    store
      .sql("DELETE FROM job_sightings WHERE job_id=? AND site='custom'")
      .run(id);
    expect(savedPostingFacts(store.sql, id).targets.size).toBe(0);
  });

  it("reads all source IDs without retaining an oversized posting", () => {
    const store = open();
    const [id] = store.saveFoundJobs({ searchId: null, jobs: [jobFixture({})] })
      .ids as [number];
    store
      .sql(
        `WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<8200)
      INSERT INTO job_keys(key,job_id) SELECT 'id:feed:' || n, ? FROM ids`,
      )
      .run(id);
    const reads = vi.spyOn(StatementSync.prototype, "all");
    try {
      for (let i = 0; i < 2; i++)
        expect(
          savedPostingFacts(store.sql, id).sourceIds.get("feed")?.size,
        ).toBe(8200);
      expect(
        reads.mock.contexts.filter((stmt) =>
          (stmt as StatementSync).sourceSQL.includes(
            "SELECT key FROM job_keys",
          ),
        ),
      ).toHaveLength(2);
    } finally {
      reads.mockRestore();
    }
  });

  it.each([false, true])(
    "moves only a mistaken mirror when its employer link arrives (reverse=%s)",
    (reverse) => {
      const dir = mkdtempSync(join(tmpdir(), "nestor-mirror-"));
      const file = join(dir, "store.sqlite");
      let store = openJobStore(file);
      try {
        const opening = (id: string) =>
          jobFixture({
            url: `https://jobs.test/realemployer/jobs/${id}`,
            sourceId: "company",
            sourceJobId: id,
            description: `Details for opening ${id}`,
          });
        const first = { ...opening("101"), location: "Region A" };
        const second = { ...opening("202"), location: "Region B" };
        const url = "https://mirror.test/listings/backend";
        const mirror = jobFixture({
          url,
          location: first.location,
          sourceId: "mirror",
          sourceJobId: "copy",
          listingCardEvidence: {
            url,
            sourceId: "mirror",
            fingerprint: "v3:copy",
          },
        });
        const save = (...jobs: FoundJob[]) =>
          store.saveFoundJobs({ searchId: "search", jobs }).ids;
        // An earlier read matched the mirror on facts alone.
        const ids = reverse
          ? save(second, first).reverse()
          : save(first, second);
        const [a, b] = ids as [number, number];
        expect(save(mirror)).toEqual([a]);
        expect(b).not.toBe(a);
        const selected = reverse ? b : a;
        store.moveJobs({ selection: { ids: [selected] }, to: "shortlisted" });
        const prepared = reverse ? a : b;
        approveOriginalResumesForTests(store, [prepared]);
        const applications = createApplicationStore(store);
        applications.applyJobs({ selection: { ids: [prepared] } });
        const application = applications.forJobs([prepared])[0]!;
        store
          .sql("INSERT INTO send_outcomes VALUES (?,?,?)")
          .run(
            "receipt",
            String(selected),
            JSON.stringify({ outcome: "failed" }),
          );
        const resolved = {
          ...mirror,
          location: second.location,
          applyUrl: `${second.url}/apply?utm_source=copy`,
        };
        const verify = () => {
          expect(store.getJob(a)).toMatchObject({
            url: first.url,
            description: first.description,
            applyUrl: null,
            sourceCount: 1,
            sightings: [{ url: first.url }],
          });
          const saved = store.getJob(b)!;
          expect(saved).toMatchObject({
            url: second.url,
            description: second.description,
            sourceCount: 2,
          });
          expect(saved.sightings.map((s) => s.url).sort()).toEqual(
            [second.url, url].sort(),
          );
          expect(saved.sightings.find((s) => s.url === url)?.applyUrl).toBe(
            resolved.applyUrl,
          );
          expect(store.knownListingsByUrl([url]).get(url)?.id).toBe(b);
          expect(
            store
              .sql("SELECT job_id FROM job_keys WHERE key='id:mirror:copy'")
              .get(),
          ).toEqual({ job_id: b });
          expect(
            store
              .sql("SELECT job_id FROM listing_card_evidence WHERE url=?")
              .get(normalizeUrl(url)),
          ).toEqual({ job_id: b });
          expect(store.getJob(selected)?.stage).toBe("shortlisted");
          expect(store.sql("SELECT id,job_id FROM applications").all()).toEqual(
            [{ id: application.id, job_id: prepared }],
          );
          expect(store.sql("SELECT job_id FROM resumes").all()).toEqual([
            { job_id: prepared },
          ]);
          expect(store.sql("SELECT job_id FROM send_outcomes").all()).toEqual([
            { job_id: String(selected) },
          ]);
          expect(store.sql("SELECT job_id FROM job_move_items").all()).toEqual([
            { job_id: selected },
          ]);
          expect(store.sql("PRAGMA foreign_key_check").all()).toEqual([]);
        };
        expect(save(resolved)).toEqual([b]);
        verify();
        store.close();
        store = openJobStore(file);
        expect(store.mergeSamePostings().merged).toEqual([]);
        verify();
        expect(save(second, first, resolved, { ...mirror, facts: {} })).toEqual(
          [b, a, b, b],
        );
        verify();
      } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("releases a mistaken mirror before the second employer listing is discovered", () => {
    const store = open();
    const first = jobFixture({
      url: "https://jobs.test/tenant/jobs/101",
      sourceId: "tenant",
      sourceJobId: "101",
    });
    const second = {
      ...first,
      url: "https://jobs.test/tenant/jobs/202",
      sourceJobId: "202",
    };
    const mirror = jobFixture({
      url: "https://mirror.test/jobs/copy",
      sourceJobId: "copy",
    });
    const save = (...jobs: FoundJob[]) =>
      store.saveFoundJobs({ searchId: null, jobs }).ids;
    const [a] = save(first);
    expect(save(mirror)).toEqual([a]);
    const resolved = { ...mirror, applyUrl: second.url };
    const [b] = save(resolved);
    expect(b).not.toBe(a);
    expect(save(second, first, resolved)).toEqual([b, a, b]);
    expect(store.mergeSamePostings().merged).toEqual([]);
    expect(store.getJob(a!)?.sightings).toMatchObject([{ url: first.url }]);
    expect(store.getJob(b!)?.sightings).toHaveLength(2);
  });

  it.each([true, false])(
    "keeps same-title requisitions separate through a shared form and a conflicting redirect (form known on arrival=%s)",
    (known) => {
      const store = open();
      const jobs = ["101", "202"].map((id) =>
        jobFixture({
          url: `https://jobs.test/realemployer/jobs/${id}`,
          sourceId: "employer",
          sourceJobId: id,
        }),
      );
      const form = "https://forms.test/intake/shared-42";
      const refresh = jobs.map((job) => ({ ...job, applyUrl: form }));
      const ids = store.saveFoundJobs({
        searchId: null,
        jobs: known ? refresh : jobs,
      }).ids;
      expect(ids[0]).not.toBe(ids[1]);
      expect(
        store.saveFoundJobs({ searchId: null, jobs: refresh }).ids,
      ).toEqual(ids);
      expect(store.stageCounts().found).toBe(2);
      store
        .sql(
          "INSERT INTO listing_card_evidence VALUES (?, 'employer', ?, 'card', 'record')",
        )
        .run(normalizeUrl(jobs[0]!.url), ids[1]!);
      expect(store.mergeSamePostings().merged).toEqual([]);
      expect(
        store.saveFoundJobs({ searchId: null, jobs: refresh }).ids,
      ).toEqual(ids);
      expect(store.findKnownUrls([form])).toEqual([]);
      expect(store.stageCounts().found).toBe(2);
    },
  );

  it("still joins two separate saves when a mirror reveals their common posting", () => {
    const store = open();
    const direct = jobFixture({
      url: "https://jobs.test/realemployer/jobs/101",
      sourceId: "employer",
      sourceJobId: "101",
      location: "Berlin",
    });
    const mirror = jobFixture({
      url: "https://mirror.test/jobs/77",
      sourceId: "mirror",
      sourceJobId: "77",
      location: "Paris",
    });
    const [a, b] = store.saveFoundJobs({
      searchId: null,
      jobs: [direct, mirror],
    }).ids;
    expect(a).not.toBe(b);
    store.moveJobs({ selection: { ids: [a!] }, to: "shortlisted" });
    expect(
      store.saveFoundJobs({
        searchId: null,
        jobs: [{ ...mirror, applyUrl: direct.url }],
      }).ids,
    ).toEqual([a]);
    expect(store.getJob(b!)).toBeNull();
    expect(store.getJob(a!)).toMatchObject({
      stage: "shortlisted",
      sourceCount: 2,
    });
    expect(store.knownListingsByUrl([mirror.url]).get(mirror.url)?.id).toBe(a);
    expect(store.mergeSamePostings().merged).toEqual([]);
  });

  it("reconciles each group of mirrors independently when two openings share a form", () => {
    const store = open();
    const form = "https://forms.test/intake/shared-42";
    const jobs = [
      "Backend Engineer",
      "Designer",
      "Designer",
      "Backend Engineer",
    ].map((title, i) =>
      jobFixture({
        title,
        sourceId: String(i),
        url: `https://board${i}.test/jobs/${i}`,
      }),
    );
    // Legacy rows predate the links to the common form.
    const ids = jobs.map(
      (job, i) =>
        store.saveFoundJobs({
          searchId: null,
          jobs: [{ ...job, company: `Legacy ${i}` }],
        }).ids[0]!,
    );
    store.sql("UPDATE jobs SET company='Real Employer', apply_url=?").run(form);
    store.sql("UPDATE job_sightings SET apply_url=?").run(form);
    expect(store.mergeSamePostings().merged).toHaveLength(2);
    expect(store.mergeSamePostings().merged).toEqual([]);
    expect(
      store.saveFoundJobs({
        searchId: null,
        jobs: jobs.map((job) => ({ ...job, applyUrl: form })),
      }).ids,
    ).toEqual([ids[0], ids[1], ids[1], ids[0]]);
    expect(store.findKnownUrls([form])).toEqual([]);
    expect(store.stageCounts().found).toBe(2);
  });

  it("does not record an ignored cross-employer sourceJobId key in cached posting facts", () => {
    const store = open();
    const [firstId, secondId] = store.saveFoundJobs({
      searchId: "s1",
      jobs: [
        jobFixture({
          company: "Acme Corp",
          url: "https://board-a.example/jobs/100",
          sourceId: "shared-board",
          sourceJobId: "42",
        }),
        jobFixture({
          company: "Beta Labs",
          url: "https://board-a.example/jobs/200",
          sourceId: "shared-board",
          sourceJobId: "42",
        }),
      ],
    }).added as [number, number];
    expect(
      savedPostingFacts(store.sql, firstId).sourceIds.get("shared-board"),
    ).toEqual(new Set(["42"]));
    expect(
      savedPostingFacts(store.sql, secondId).sourceIds.get("shared-board"),
    ).toBeUndefined();
  });

  it("excludes shared onboarding/paywall/error routes and regional non-ID apply portals from posting identity and prior-send ledger matches", () => {
    for (const junk of [
      "https://board.example.test/job-seekers/onboarding/step_3",
      "https://board.example.test/job-seekers/onboarding/step_3?context=paywall&from_listing_id=48706",
      "https://job-boards.greenhouse.test/employer?error=true",
      "https://board.example.test/start/step-333",
    ]) {
      expect(isNonPostingApplyUrl(junk)).toBe(true);
      expect(isSpecificApplyUrl(junk)).toBe(false);
      expect(sanitizeApplyUrl(junk)).toBeNull();
    }
    for (const url of [
      "https://board.example.test/billing/jobs/12345",
      "https://board.example.test/pricing/jobs/12345",
      "https://board.example.test/onboarding/jobs/12345",
      "https://board.example.test/jobs/12345/step_2",
      "https://board.example.test/apply/48273",
    ]) {
      expect(isSpecificApplyUrl(url)).toBe(true);
      expect(sanitizeApplyUrl(url)).toBe(url);
    }
    expect(hasPostingIdentifierSegment("step_3")).toBe(false);
    expect(hasPostingIdentifierSegment("page_2")).toBe(false);
    expect(
      isSpecificApplyUrl("https://careers.northstar.test/apply/europe"),
    ).toBe(false);
    expect(hasUniquePostingTarget("careers.northstar.test/apply/europe")).toBe(
      false,
    );
    expect(hasUniquePostingTarget("forms.test/intake/shared-42")).toBe(false);
    expect(
      hasUniquePostingTarget(
        "job-boards.greenhouse.test/cloudmsg/jobs/7776635",
      ),
    ).toBe(true);
    expect(
      hasUniquePostingTarget(
        "jobs.ashbyhq.test/agency/71b3c435-3520-4eae-b95a-aca9be76739f",
      ),
    ).toBe(true);

    // Northstar /apply/europe (no posting ID, recorded=true) must never collapse
    // a new Data Scientist into a submitted Frontend Engineer.
    expect(
      sameApplyPosting(
        {
          company: "Northstar",
          title: "Frontend Engineer",
          url: "https://board-a.example.test/listings/northstar-frontend",
        },
        {
          company: "Northstar",
          title: "Data Scientist",
          url: "https://board-b.example.test/jobs/northstar-data-scientist",
        },
        "careers.northstar.test/apply/europe",
        true,
      ),
    ).toBe(false);
    expect(
      sameApplyPosting(
        {
          company: "Northstar",
          title: "Frontend Engineer",
          url: "https://board-a.example.test/listings/northstar-frontend",
        },
        {
          company: "Northstar",
          title: "Data Scientist",
          url: "https://board-b.example.test/jobs/northstar-data-scientist",
        },
        "careers.northstar.test/apply/engineering",
        true,
      ),
    ).toBe(false);

    // Shared cross-employer /job-seekers/onboarding/step_3 must never produce
    // spurious prior-send matches across three unrelated employers.
    const store = open();
    const now = Date.now();
    const [empA, empB, empC] = store.saveFoundJobs({
      searchId: "s-onboard",
      jobs: [
        jobFixture({
          company: "Employer Alpha",
          title: "Lead Integration Architect",
          url: "https://board.example.test/remote-jobs/alpha-lead",
          applyUrl: "https://job-boards.greenhouse.test/alpha/jobs/8213813003",
          sourceId: "board",
        }),
        jobFixture({
          company: "Employer Beta",
          title: "Ecosystem Engineer",
          url: "https://board.example.test/remote-jobs/beta-ecosystem",
          applyUrl: null,
          sourceId: "board",
        }),
        jobFixture({
          company: "Employer Gamma",
          title: "Full Stack Engineer",
          url: "https://board.example.test/remote-jobs/gamma-fullstack",
          applyUrl: null,
          sourceId: "board",
        }),
      ],
    }).added as [number, number, number];
    store.setStage([empA], "applied");
    const submittedAppId = (
      store
        .sql(
          `INSERT INTO applications (job_id, mode, state, attempt, queued_at, updated_at, submitted_at)
           VALUES (?, 'autonomous_submit', 'submitted', 1, ?, ?, ?) RETURNING id`,
        )
        .get(empA, now, now, now) as { id: number }
    ).id;
    store
      .sql(
        `INSERT INTO application_details (application_id, attempt, resume_artifact_json, execution_json, review_json, profile_digest)
         VALUES (?, 1, '{}', ?, ?, 'digest')`,
      )
      .run(
        submittedAppId,
        JSON.stringify({
          stepReceipts: [
            {
              kind: "final",
              url: "https://board.example.test/job-seekers/onboarding/step_3",
            },
          ],
        }),
        JSON.stringify({
          pageUrl:
            "https://board.example.test/job-seekers/onboarding/step_3?context=paywall&from_listing_id=48762",
        }),
      );
    expect(
      querySameUrlSendLedgerMatches(
        store,
        {
          urls: [
            "https://board.example.test/remote-jobs/beta-ecosystem",
            "https://board.example.test/job-seekers/onboarding/step_3",
            "https://board.example.test/job-seekers/onboarding/step_3?context=paywall&from_listing_id=48706",
          ],
        },
        (s) => s.trim(),
      ),
    ).toEqual([]);
    expect(
      querySameUrlSendLedgerMatches(
        store,
        {
          urls: [
            "https://board.example.test/remote-jobs/gamma-fullstack",
            "https://board.example.test/job-seekers/onboarding/step_3?context=paywall&from_listing_id=46686&payment_plan=top_access",
          ],
        },
        (s) => s.trim(),
      ),
    ).toEqual([]);
    // The submitted employer's genuine ATS posting URL still matches.
    expect(
      querySameUrlSendLedgerMatches(
        store,
        { urls: ["https://job-boards.greenhouse.test/alpha/jobs/8213813003"] },
        (s) => s.trim(),
      ),
    ).toMatchObject([{ applicationId: submittedAppId, jobId: empA }]);
    expect(store.getJob(empB)?.stage).toBe("found");
    expect(store.getJob(empC)?.stage).toBe("found");
  });

  it("keeps ambiguous shared intake URLs isolated across employers while aligning sameFormEmployer and sameApplyPosting with unique posting targets", () => {
    const sharedIntake = "https://agency.example.test/intake/shared-42";
    const sharedIntakeTarget = normalizeUrl(sharedIntake);
    const regionalApply = "https://careers.example.test/apply/europe";
    const regionalTarget = normalizeUrl(regionalApply);
    const uniquePosting = "https://boards.ats.example.test/jobs/7776635";
    const uniqueTarget = normalizeUrl(uniquePosting);

    // Ambiguous shared intake stays specific enough to record as observed
    // evidence, without counting as a unique posting target.
    expect(isSpecificApplyUrl(sharedIntake)).toBe(true);
    expect(hasUniquePostingTarget(sharedIntakeTarget)).toBe(false);
    expect(hasUniquePostingTarget(regionalTarget)).toBe(false);
    expect(hasUniquePostingTarget(uniqueTarget)).toBe(true);

    // On a shared intake URL, conflicting or unknown employers never match;
    // compatible employer spellings still do.
    expect(
      sameFormEmployer(sharedIntakeTarget, "acme robotics", "globex analytics"),
    ).toBe(false);
    expect(sameFormEmployer(sharedIntakeTarget, "acme robotics", null)).toBe(
      false,
    );
    expect(sameFormEmployer(sharedIntakeTarget, null, null)).toBe(false);
    expect(
      sameFormEmployer(sharedIntakeTarget, "helios", "helios operations"),
    ).toBe(true);

    // A unique posting target identifies one opening regardless of board alias.
    expect(
      sameFormEmployer(uniqueTarget, "recruitco agency", "northwind cloud"),
    ).toBe(true);
    expect(sameFormEmployer(uniqueTarget, null, null)).toBe(true);

    // sameApplyPosting agrees: different employers on /intake/shared-42 never collapse.
    expect(
      sameApplyPosting(
        {
          company: "Acme Robotics",
          title: "Backend Engineer",
          url: "https://board-a.example.test/jobs/1",
        },
        {
          company: "Globex Analytics",
          title: "Backend Engineer",
          url: "https://board-b.example.test/jobs/2",
        },
        sharedIntakeTarget,
        true,
      ),
    ).toBe(false);
    expect(
      sameApplyPosting(
        {
          company: "Helios",
          title: "Backend Engineer",
          url: "https://board-a.example.test/jobs/1",
        },
        {
          company: "Helios Operations Limited",
          title: "Backend Engineer",
          url: "https://board-b.example.test/jobs/2",
        },
        sharedIntakeTarget,
        true,
      ),
    ).toBe(true);
  });

  it("a UUID under a generic form or intake container names the form, not an employer's opening", () => {
    const formUuid = "5f0c2d1e-8a7b-4c3d-9e2f-1a2b3c4d5e6f";
    const postingUuid = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
    const target = (url: string) => normalizeUrl(url);
    for (const container of [
      "forms",
      "form",
      "intake",
      "survey",
      "questionnaire",
      "apply",
    ]) {
      const shared = target(
        `https://agency.example.test/${container}/${formUuid}`,
      );
      expect(isSpecificApplyUrl(`https://${shared}`)).toBe(true);
      expect(hasUniquePostingTarget(shared)).toBe(false);
      // Two explicitly different employers on one shared form never match;
      // spellings of one employer still do.
      expect(sameFormEmployer(shared, "Acme Corp", "Beta Labs")).toBe(false);
      expect(sameFormEmployer(shared, "Acme", "Acme Inc.")).toBe(true);
      expect(sameFormEmployer(shared, "Acme", null)).toBe(false);
      expect(
        sameApplyPosting(
          {
            company: "Acme Corp",
            title: "Backend Engineer",
            url: "https://board-a.example.test/jobs/1",
          },
          {
            company: "Beta Labs",
            title: "Data Engineer",
            url: "https://board-b.example.test/jobs/2",
          },
          shared,
        ),
      ).toBe(false);
    }
    for (const url of [
      `https://agency.example.test/jobs/forms/${formUuid}`,
      `https://agency.example.test/jobs/intake/${formUuid}`,
      `https://agency.example.test/jobs/apply/${formUuid}`,
      `https://agency.example.test/jobs/portal/${formUuid}`,
      `https://agency.example.test/postings/forms/${formUuid}`,
    ]) {
      const nestedShared = target(url);
      expect(isSpecificApplyUrl(`https://${nestedShared}`)).toBe(true);
      expect(hasUniquePostingTarget(nestedShared)).toBe(false);
      expect(sameFormEmployer(nestedShared, "Acme Corp", "Beta Labs")).toBe(
        false,
      );
      expect(sameFormEmployer(nestedShared, "Acme", "Acme Inc.")).toBe(true);
      expect(
        sameApplyPosting(
          {
            company: "Acme Corp",
            title: "Backend Engineer",
            url: "https://board-a.example.test/jobs/1",
          },
          {
            company: "Beta Labs",
            title: "Data Engineer",
            url: "https://board-b.example.test/jobs/2",
          },
          nestedShared,
        ),
      ).toBe(false);
    }
    // Requisition ATS addresses keep identifying one opening.
    for (const url of [
      `https://boards.ats.example.test/jobs/${postingUuid}`,
      `https://boards.ats.example.test/postings/${postingUuid}`,
      `https://boards.ats.example.test/positions/${postingUuid}`,
      `https://jobs.ats.example.test/acme/${postingUuid}`,
      `https://agency.example.test/jobs/7776635/forms/${formUuid}`,
      `https://agency.example.test/forms/${formUuid}?job_id=7776635`,
      `https://agency.example.test/jobs/forms/${formUuid}?job_id=7776635`,
    ]) {
      const unique = target(url);
      expect(hasUniquePostingTarget(unique)).toBe(true);
      expect(
        sameFormEmployer(unique, "RecruitCo Agency", "Northwind Cloud"),
      ).toBe(true);
    }
  });
});
