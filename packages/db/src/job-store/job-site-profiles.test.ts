import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JobSiteProfileState } from "@nestor/contracts";
import { expect, test } from "vitest";
import { createJobSitesStore, openJobStore } from "./job-store";
import { createApplicationStore } from "./applications";
import { createHomeStore } from "./home";

const stamp = "2026-12-14T00:00:00.000Z";
const profile: JobSiteProfileState = {
  status: "finished",
  startedAt: stamp,
  reportedAt: stamp,
  reviewedAt: null,
  originalFileName: "cv.pdf",
  report: {
    account: "created",
    profile: "partial",
    resume: "uploaded",
    summary: "Your profile needs a phone number.",
    updatedFields: ["Skills"],
    remaining: ["Phone"],
    profileUrl: "https://board.test/people/example",
  },
  error: null,
};

test("a legacy source acquires one reviewable report, without confusing reads with startup recovery", () => {
  const dir = mkdtempSync(join(tmpdir(), "site-profile-"));
  const file = join(dir, "test.sqlite");
  let db = openJobStore(file);
  try {
    const initial = createJobSitesStore(db);
    const id = initial.add({ text: "https://board.test/" }).firstAddedId!;
    const url = initial.get(id)!.url;
    db.sql("DROP INDEX job_sites_profile_steps").run();
    db.sql("ALTER TABLE job_sites DROP COLUMN site_profile_json").run();
    db.close();
    db = openJobStore(file);
    const sites = createJobSitesStore(db);
    expect(sites.get(id)).not.toHaveProperty("siteProfile");
    const changes: string[] = [];
    db.onChange((c) => changes.push(c.cause));
    expect(sites.setSiteProfile(id, url, profile)).toBe(true);
    expect(sites.reviewSiteProfile(id, "2025-01-01T00:00:00.000Z")).toBe(false);
    expect(sites.reviewSiteProfile(id, stamp)).toBe(true);
    const reviewed = sites.get(id)!.siteProfile!;
    expect(reviewed.reviewedAt).toBeTruthy();
    expect(sites.reviewSiteProfile(id, stamp)).toBe(true);
    expect(changes).toEqual(["sites", "sites"]);
    expect(sites.list({ sort: "spend_desc" }).rows[0]?.siteProfile).toEqual(
      reviewed,
    );
    sites.setSiteProfile(id, url, { ...reviewed, status: "running" });
    db.close();
    db = openJobStore(file);
    const again = createJobSitesStore(db);
    expect(again.get(id)?.siteProfile?.status).toBe("running");
    expect(again.interruptSiteProfiles()).toBe(1);
    expect(again.interruptSiteProfiles()).toBe(0);
    expect(again.list().rows[0]?.siteProfile).toEqual({
      ...reviewed,
      status: "stopped",
    });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only an explicit personal step from current standalone setup belongs in Needs you", () => {
  const db = openJobStore(":memory:");
  try {
    const sites = createJobSitesStore(db);
    const id = sites.add({ text: "https://board.test/" }).firstAddedId!;
    const { url, label } = sites.get(id)!;
    const { needsYou } = createApplicationStore(db);
    const home = () => createHomeStore(db).summary({ utcOffsetMinutes: 0 });
    const detail = {
      ...profile,
      reportedDuring: "setup" as const,
      report: { ...profile.report!, personStep: "Add your phone number." },
    };
    const expected = [{
      siteId: id,
      label,
      kind: "details",
      instruction: detail.report.personStep,
      reportedAt: stamp,
    }];
    for (const state of [
      profile,
      { ...detail, reportedDuring: "application" as const },
      { ...detail, status: "stopped" as const },
      { ...detail, status: "failed" as const },
      { ...detail, status: "running" as const },
    ]) {
      sites.setSiteProfile(id, url, state);
      expect(needsYou.counts().siteProfileSteps).toBeUndefined();
      expect(home().needsYou.siteProfiles).toBeUndefined();
    }
    sites.setSiteProfile(id, url, detail);
    expect(needsYou.counts()).toMatchObject({
      siteProfileSteps: expected, blocked: 0, cards: 0, question: 0, sign_in: 0,
    });
    expect(needsYou.list().counts.siteProfileSteps).toEqual(expected);
    expect(home().needsYou).toMatchObject({
      siteProfiles: 1, questions: 0, signIns: 0,
    });
    expect(sites.reviewSiteProfile(id, "2024-01-01T00:00:00.000Z")).toBe(false);
    expect(needsYou.counts().siteProfileSteps).toEqual(expected);
    expect(sites.reviewSiteProfile(id, stamp)).toBe(true);
    expect(needsYou.counts().siteProfileSteps).toBeUndefined();
    expect(sites.get(id)?.siteProfile?.report).toEqual(detail.report);

    // Old setup reports already had an explicit sign-in outcome. Their
    // free-form list of other outstanding details is never classified.
    sites.setSiteProfile(id, url, {
      ...profile,
      report: { ...profile.report!, account: "sign_in_needed", remaining: ["Finish sign-in."] },
    });
    expect(needsYou.counts().siteProfileSteps).toEqual([
      { ...expected[0], kind: "sign_in", instruction: "Finish sign-in." },
    ]);
    sites.update({ id, url: "https://other.test/" });
    expect(needsYou.counts().siteProfileSteps).toBeUndefined();
  } finally {
    db.close();
  }
});

test("Apply reports on the source preserve explicit setup, first creation and exact review identity", () => {
  const db = openJobStore(":memory:");
  try {
    const sites = createJobSitesStore(db);
    const id = sites.add({ text: "https://board.test/" }).firstAddedId!;
    const url = sites.get(id)!.url;
    const original = {
      during: "application" as const,
      report: profile.report!,
      originalFileName: "cv.pdf",
    };
    const created = sites.recordSiteProfile(id, url, original)!;
    expect(created).toMatchObject({
      reportedDuring: "application",
      status: "finished",
      reviewedAt: null,
      originalFileName: "cv.pdf",
    });
    expect(created.creationReportedAt).toBe(created.reportedAt);
    expect(sites.reviewSiteProfile(id, created.reportedAt!)).toBe(true);
    sites.setSiteProfile(id, url, {
      ...sites.get(id)!.siteProfile!,
      startedAt: stamp,
      status: "running",
    });
    const updated = sites.recordSiteProfile(id, url, original)!;
    expect(updated).toMatchObject({
      status: "running",
      startedAt: stamp,
      creationReportedAt: created.reportedAt,
      reviewedAt: null,
    });
    expect(sites.reviewSiteProfile(id, created.reportedAt!)).toBe(false);
    const setup = {
      ...original,
      during: "setup" as const,
      startedAt: stamp,
      report: {
        ...original.report,
        account: "signed_in" as const,
        resume: "already_present" as const,
      },
    };
    expect(sites.recordSiteProfile(id, url, setup)).toMatchObject({
      status: "finished",
      reportedDuring: "setup",
      creationReportedAt: created.reportedAt,
      originalFileName: null,
    });
    expect(sites.recordSiteProfile(id, url, setup)).toBeNull();
    sites.update({ id, url: "https://other.test/jobs" });
    expect(sites.recordSiteProfile(id, url, original)).toBeNull();
    expect(sites.get(id)?.siteProfile).toBeUndefined();
  } finally {
    db.close();
  }
});

test("reports stay with their original source through edits, late replies, removal and undo", () => {
  const db = openJobStore(":memory:");
  try {
    const sites = createJobSitesStore(db);
    const id = sites.add({ text: "https://board.test/" }).firstAddedId!;
    const url = sites.get(id)!.url;
    sites.update({ id, label: "Changed" });
    const edit = sites.takeUndo().undoId!;
    sites.setSiteProfile(id, url, profile);
    sites.undo(edit);
    expect(sites.get(id)?.siteProfile).toEqual(profile);
    sites.update({ id, url: "https://elsewhere.test/" });
    expect(sites.get(id)).not.toHaveProperty("siteProfile");
    expect(sites.setSiteProfile(id, url, profile)).toBe(false);
    sites.undo(sites.takeUndo().undoId!);
    expect(sites.get(id)?.siteProfile).toEqual(profile);
    sites.setSiteProfile(id, url, { ...profile, status: "running" });
    sites.remove(id);
    expect(sites.get(id)).toBeNull();
    expect(sites.setSiteProfile(id, url, profile)).toBe(false);
    sites.undo(sites.takeUndo().undoId!);
    expect(sites.get(id)?.siteProfile).toEqual({
      ...profile,
      status: "stopped",
    });
  } finally {
    db.close();
  }
});
