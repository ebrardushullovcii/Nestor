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

    // A sign-in outcome without its own step reads as a sign-in. Its list of
    // outstanding labels ("Sign-in") is never shown as the instruction.
    sites.setSiteProfile(id, url, {
      ...profile,
      report: { ...profile.report!, account: "sign_in_needed", remaining: ["Sign-in"] },
    });
    expect(needsYou.counts().siteProfileSteps).toEqual([
      { ...expected[0], kind: "sign_in", instruction: "Sign in on the job site to continue setup." },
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

test("a page on a host with a reported account finds that one saved site, never a guess between several", () => {
  const db = openJobStore(":memory:");
  try {
    const sites = createJobSitesStore(db);
    sites.add({
      text: [
        "https://www.board.test/jobs",
        "https://shared.test/acme",
        "https://shared.test/beta",
        "https://noaccount.test/",
        "https://quiet.test/",
      ].join("\n"),
    });
    const byUrl = (url: string) =>
      sites.list().rows.find((row) => row.url === url)!;
    const record = (url: string, account: "created" | "not_required" = "created") =>
      sites.setSiteProfile(byUrl(url).id, url, {
        ...profile,
        report: { ...profile.report!, account },
      });
    record("https://www.board.test/jobs");
    record("https://shared.test/acme");
    record("https://shared.test/beta");
    record("https://noaccount.test/", "not_required");
    // Scheme, www and the posting's own path do not matter on a single site.
    expect(
      sites.findAccountSiteForUrl("http://board.test/jobs/view/42?ref=x")?.url,
    ).toBe("https://www.board.test/jobs");
    // Several sites on one host: only the one whose path holds the page.
    expect(
      sites.findAccountSiteForUrl("https://shared.test/beta/jobs/7")?.url,
    ).toBe("https://shared.test/beta");
    expect(sites.findAccountSiteForUrl("https://shared.test/other/1")).toBeNull();
    // No account to reuse, no profile report at all, or another host.
    expect(sites.findAccountSiteForUrl("https://noaccount.test/jobs/1")).toBeNull();
    expect(sites.findAccountSiteForUrl("https://quiet.test/jobs/1")).toBeNull();
    expect(sites.findAccountSiteForUrl("https://elsewhere.test/jobs/1")).toBeNull();
    expect(sites.findAccountSiteForUrl("not a url")).toBeNull();
  } finally {
    db.close();
  }
});

test("recordSiteProfile updates signInState to signed_in when an account is created or signed in", () => {
  const db = openJobStore(":memory:");
  try {
    const sites = createJobSitesStore(db);
    const id = sites.add({ text: "https://landing.test/jobs" }).firstAddedId!;
    const url = sites.get(id)!.url;
    db.sql("UPDATE job_sites SET sign_in_state = 'not_required' WHERE id = ?").run(id);
    expect(sites.get(id)?.signInState).toBe("not_required");
    sites.setSiteProfile(id, url, {
      status: "running",
      startedAt: "2026-12-16T00:00:00.000Z",
      reportedAt: null,
      reviewedAt: null,
      creationReportedAt: null,
      originalFileName: null,
      report: null,
      error: null,
    });
    const saved = sites.recordSiteProfile(id, url, {
      during: "setup",
      startedAt: "2026-12-16T00:00:00.000Z",
      originalFileName: "resume.pdf",
      report: {
        ...profile.report!,
        account: "created",
      },
    });
    expect(saved?.report?.account).toBe("created");
    expect(sites.get(id)?.signInState).toBe("signed_in");
  } finally {
    db.close();
  }
});

test("Needs attention lists the same site setups the rows warn about, beside search problems", () => {
  const db = openJobStore(":memory:");
  try {
    const sites = createJobSitesStore(db);
    const urls = [
      "https://step.test/",
      "https://stepreviewed.test/",
      "https://signin.test/",
      "https://failed.test/",
      "https://partial.test/",
      "https://ready.test/",
      "https://running.test/",
      "https://blocked.test/",
      "https://plain.test/",
    ];
    sites.add({ text: urls.join("\n") });
    const id = (url: string) =>
      sites.list().rows.find((row) => row.url === url)!.id;
    const ready = {
      ...profile,
      report: { ...profile.report!, profile: "saved" as const, remaining: [] },
    };
    const set = (url: string, state: JobSiteProfileState) =>
      sites.setSiteProfile(id(url), url, state);
    set("https://step.test/", {
      ...ready,
      report: { ...ready.report, personStep: "Enter the emailed code." },
    });
    set("https://stepreviewed.test/", {
      ...ready,
      reviewedAt: "2026-12-14T00:05:00.000Z",
      report: { ...ready.report, personStep: "Enter the emailed code." },
    });
    set("https://signin.test/", {
      ...ready,
      report: { ...ready.report, account: "sign_in_needed" },
    });
    set("https://failed.test/", {
      ...ready,
      status: "failed",
      failure: "ai_not_connected",
      error: "Connect your AI account in Settings, then try again.",
    });
    set("https://partial.test/", profile);
    set("https://ready.test/", ready);
    set("https://running.test/", {
      ...ready,
      status: "running",
      report: { ...ready.report, account: "sign_in_needed" },
    });
    sites.record(id("https://blocked.test/"), { health: "blocked" });
    const page = sites.list({ filter: "needs_attention" });
    const expected = [
      "https://blocked.test/",
      "https://failed.test/",
      "https://partial.test/",
      "https://signin.test/",
      "https://step.test/",
    ];
    expect(page.rows.map((row) => row.url).sort()).toEqual(expected);
    expect(page.counts.needs_attention).toBe(expected.length);
    expect(page.total).toBe(expected.length);
    expect(sites.counts().needs_attention).toBe(expected.length);
    // Bulk changes under this filter touch the same sites.
    expect(
      sites.setEnabled({
        text: "",
        filter: "needs_attention",
        enabled: false,
        selection: { all: true, except: [] },
      }),
    ).toBe(expected.length);
  } finally {
    db.close();
  }
});
