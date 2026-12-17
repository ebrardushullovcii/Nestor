/**
 * Turning an applying permission off withdraws only the reopenings that
 * permission could have caused. Synthetic employers only.
 */
import type { FoundJob } from "@nestor/contracts";
import { afterEach, expect, it } from "vitest";

import { createApplicationStore } from "./applications";
import {
  approveOriginalResumesForTests,
  openJobStore,
  type JobStore,
} from "./job-store";
import {
  createPreferencesStore,
  readApplyingPermissions,
} from "./preferences-store";
import { createProfileStore } from "./profile-store";

const stores: JobStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.db.isOpen) store.close();
});

const ORIGIN = "https://forms.example.test";
const settled = () => Date.now() + 60_000;

function listing(company: string, i: number): FoundJob {
  return {
    title: `Engineer ${i}`,
    company,
    location: "Remote",
    workModes: ["remote"],
    url: `https://${company.toLowerCase().replace(/\W+/gu, "")}.example.test/jobs/${i}`,
    applyUrl: null,
    sourceId: "replica",
    sourceLabel: "Replica",
    sourceJobId: String(i),
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: "Synthetic listing",
  };
}

it("withdraws only the reopenings a revoked permission could have caused, keeping ones for other facts and direct answers", () => {
  const jobs = openJobStore(":memory:");
  stores.push(jobs);
  const preferences = createPreferencesStore(jobs);
  const applications = createApplicationStore(jobs);
  const { added } = jobs.saveFoundJobs({
    searchId: "search",
    jobs: ["Drafting Co", "Notice Co", "Linked Co"].map(listing),
  });
  approveOriginalResumesForTests(jobs, added);
  applications.applyJobs({ selection: { ids: added } });
  const ask = (app: { id: number; attempt: number }, key: string) => {
    const result = applications.needsYou.request({
      applicationId: app.id,
      attempt: app.attempt,
      fieldKey: key,
      kind: "question",
      key,
      scope: { siteOrigin: ORIGIN },
      prompt: `Question ${key}?`,
      input: "text",
      options: [],
    });
    if (result.status !== "needs_you") throw new Error(result.status);
    return result.task;
  };
  const recheck = (id: number) =>
    jobs
      .sql(
        "SELECT answer_recheck_at IS NOT NULL AS due, answer_recheck_revision AS revision FROM applications WHERE id = ?",
      )
      .get(id) as { due: number; revision: number | null };

  // Drafting Co reads its facts with Represent me off and parks.
  const drafting = applications.claimNext()!;
  ask(drafting, "motivation");
  // Represent me turns on; the model reopens Drafting Co for it.
  preferences.settings.patch({
    fields: { "aiBehavior.applying.representMe": true },
  });
  const onReview = applications.factsRecheck.review(settled())!;
  expect(onReview.considered).toEqual([drafting.id]);
  applications.factsRecheck.record(onReview.revision, onReview.considered, [
    drafting.id,
  ]);

  // Notice Co reads its facts with Represent me already on, then the model
  // reopens it for a new Profile fact.
  const notice = applications.claimNext()!;
  expect(notice.id).not.toBe(drafting.id);
  ask(notice, "notice");
  createProfileStore(jobs).patch({
    fields: { "applicationFacts.noticePeriod": "4 weeks" },
  });
  const noticeReview = applications.factsRecheck.review(settled())!;
  expect(noticeReview.considered).toEqual([notice.id]);
  applications.factsRecheck.record(
    noticeReview.revision,
    noticeReview.considered,
    [notice.id],
  );

  // Linked Co waits on an answer the person linked directly.
  const linked = applications.claimNext()!;
  ask(linked, "linked");
  jobs
    .sql(
      "UPDATE applications SET answer_recheck_at = ?, answer_recheck_revision = NULL WHERE id = ?",
    )
    .run(Date.now(), linked.id);

  expect(recheck(drafting.id)).toEqual({
    due: 1,
    revision: onReview.revision,
  });
  expect(recheck(notice.id)).toEqual({
    due: 1,
    revision: noticeReview.revision,
  });

  // Turning Represent me off withdraws Drafting Co's reopening only.
  preferences.settings.patch({
    fields: { "aiBehavior.applying.representMe": false },
  });
  expect(recheck(drafting.id)).toEqual({ due: 0, revision: null });
  expect(recheck(notice.id)).toEqual({
    due: 1,
    revision: noticeReview.revision,
  });
  expect(recheck(linked.id)).toEqual({ due: 1, revision: null });

  // The withdrawn form goes back to the model with every change it has not
  // read: the new notice period, and no permission change at all.
  const again = applications.factsRecheck.review(settled())!;
  expect(again.considered).toEqual([drafting.id]);
  const unseen = again.changes[again.applications[0]!.changesSince]!;
  expect(unseen).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        fact: "profile.applicationFacts.noticePeriod",
        after: "4 weeks",
      }),
    ]),
  );
  expect(unseen.some((change) => change.fact.startsWith("permissions"))).toBe(
    false,
  );
});

it("withdraws a reopening when the facts its review saw are no longer on record", () => {
  const jobs = openJobStore(":memory:");
  stores.push(jobs);
  const preferences = createPreferencesStore(jobs);
  const applications = createApplicationStore(jobs);
  const { added } = jobs.saveFoundJobs({
    searchId: "search",
    jobs: [listing("Legacy Co", 0)],
  });
  approveOriginalResumesForTests(jobs, added);
  applications.applyJobs({ selection: { ids: added } });
  const app = applications.claimNext()!;
  const result = applications.needsYou.request({
    applicationId: app.id,
    attempt: app.attempt,
    fieldKey: "consent",
    kind: "question",
    key: "consent",
    scope: { siteOrigin: ORIGIN },
    prompt: "May we contact you about future roles?",
    input: "text",
    options: [],
  });
  expect(result.status).toBe("needs_you");
  preferences.settings.patch({
    fields: { "aiBehavior.applying.workHistoryComplete": true },
  });
  const review = applications.factsRecheck.review(settled())!;
  applications.factsRecheck.record(review.revision, review.considered, [
    app.id,
  ]);
  // A file from before permissions were recorded with the facts.
  jobs.sql("UPDATE application_facts_snapshot SET permissions_json = NULL").run();

  preferences.settings.patch({
    fields: { "aiBehavior.applying.workHistoryComplete": false },
  });
  expect(
    jobs
      .sql("SELECT answer_recheck_at FROM applications WHERE id = ?")
      .get(app.id),
  ).toEqual({ answer_recheck_at: null });
});

it("turning pay conversion on reopens waiting forms for review, and turning it off withdraws only the reopenings it caused", () => {
  const jobs = openJobStore(":memory:");
  stores.push(jobs);
  const preferences = createPreferencesStore(jobs);
  const applications = createApplicationStore(jobs);
  // Unset reads as on, as Apply reads it.
  expect(readApplyingPermissions(jobs).convertSalaryCurrency).toBe(true);
  preferences.settings.patch({ fields: { convertSalaryCurrency: false } });
  expect(readApplyingPermissions(jobs).convertSalaryCurrency).toBe(false);

  const { added } = jobs.saveFoundJobs({
    searchId: "search",
    jobs: ["Euro Pay Co", "Notice Co"].map(listing),
  });
  approveOriginalResumesForTests(jobs, added);
  applications.applyJobs({ selection: { ids: added } });
  const ask = (app: { id: number; attempt: number }, key: string) => {
    const result = applications.needsYou.request({
      applicationId: app.id,
      attempt: app.attempt,
      fieldKey: key,
      kind: "question",
      key,
      scope: { siteOrigin: ORIGIN },
      prompt: `Question ${key}?`,
      input: "text",
      options: [],
    });
    if (result.status !== "needs_you") throw new Error(result.status);
  };
  const revision = () =>
    (
      jobs
        .sql("SELECT revision FROM application_facts_revision WHERE id = 1")
        .get() as { revision: number }
    ).revision;
  const recheck = (id: number) =>
    jobs
      .sql(
        "SELECT answer_recheck_at IS NOT NULL AS due, answer_recheck_revision AS revision FROM applications WHERE id = ?",
      )
      .get(id) as { due: number; revision: number | null };

  // Euro Pay Co pauses on a salary in another currency while conversion is off.
  const euro = applications.claimNext()!;
  ask(euro, "salary_eur");
  const before = revision();
  preferences.settings.patch({ fields: { convertSalaryCurrency: true } });
  expect(revision()).toBe(before + 1);
  const onReview = applications.factsRecheck.review(settled())!;
  expect(onReview.considered).toEqual([euro.id]);
  expect(onReview.changes[onReview.applications[0]!.changesSince]).toEqual([
    { fact: "permissions.convertSalaryCurrency", before: false, after: true },
  ]);
  expect(onReview.currentFacts.permissions.convertSalaryCurrency).toBe(true);
  applications.factsRecheck.record(onReview.revision, onReview.considered, [
    euro.id,
  ]);

  // Notice Co reads its facts with conversion on and is reopened for a
  // Profile fact.
  const notice = applications.claimNext()!;
  expect(notice.id).not.toBe(euro.id);
  ask(notice, "notice");
  createProfileStore(jobs).patch({
    fields: { "applicationFacts.noticePeriod": "4 weeks" },
  });
  const noticeReview = applications.factsRecheck.review(settled())!;
  expect(noticeReview.considered).toEqual([notice.id]);
  applications.factsRecheck.record(
    noticeReview.revision,
    noticeReview.considered,
    [notice.id],
  );
  expect(recheck(euro.id)).toEqual({ due: 1, revision: onReview.revision });

  // Conversion off again: Euro Pay Co's unstarted reopening is withdrawn,
  // Notice Co keeps its place.
  preferences.settings.patch({ fields: { convertSalaryCurrency: false } });
  expect(recheck(euro.id)).toEqual({ due: 0, revision: null });
  expect(recheck(notice.id)).toEqual({
    due: 1,
    revision: noticeReview.revision,
  });
});

it("a record of facts saved before pay conversion was recorded compares unchanged while conversion is on", () => {
  const jobs = openJobStore(":memory:");
  stores.push(jobs);
  createPreferencesStore(jobs);
  const applications = createApplicationStore(jobs);
  const { added } = jobs.saveFoundJobs({
    searchId: "search",
    jobs: [listing("Older Co", 0)],
  });
  approveOriginalResumesForTests(jobs, added);
  applications.applyJobs({ selection: { ids: added } });
  const app = applications.claimNext()!;
  const result = applications.needsYou.request({
    applicationId: app.id,
    attempt: app.attempt,
    fieldKey: "notice",
    kind: "question",
    key: "notice",
    scope: { siteOrigin: ORIGIN },
    prompt: "What is your notice period?",
    input: "text",
    options: [],
  });
  expect(result.status).toBe("needs_you");
  // Records written before the field existed.
  jobs
    .sql(
      "UPDATE application_facts_snapshot SET permissions_json = json_remove(permissions_json, '$.convertSalaryCurrency') WHERE permissions_json IS NOT NULL",
    )
    .run();
  createProfileStore(jobs).patch({
    fields: { "applicationFacts.noticePeriod": "4 weeks" },
  });
  const review = applications.factsRecheck.review(settled())!;
  expect(review.considered).toEqual([app.id]);
  const changes = review.changes[review.applications[0]!.changesSince]!;
  expect(changes.some((change) => change.fact.startsWith("permissions"))).toBe(
    false,
  );
});
