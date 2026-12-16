import { afterEach, expect, test } from "vitest";
import { createApplicationStore } from "./applications";
import { createJobSitesStore } from "./job-sites";
import { approveOriginalResumesForTests, openJobStore } from "./job-store";
import { createSourceAccessStore } from "./source-access";

const store = openJobStore(":memory:");
afterEach(() => store.db.exec("DELETE FROM job_sites; DELETE FROM needs_you;"));
test("one access item per site survives repeated searches and failed retries; only verified success closes it", () => {
  const sites = createJobSitesStore(store),
    access = createSourceAccessStore(store),
    inbox = createApplicationStore(store).needsYou;
  const a = sites.add({
    text: "https://jobs.example.test/team-a",
  }).firstAddedId!;
  const b = sites.add({
    text: "https://jobs.example.test/team-b",
  }).firstAddedId!;
  const id = access.request(a, "Open the site and sign in, then Retry.");
  for (let i = 0; i < 10; i++)
    expect(access.request(a, "Open the site and sign in, then Retry.")).toBe(
      id,
    );
  access.request(b, "Check access, then Retry.");
  expect(inbox.list().rows).toHaveLength(2);
  expect(inbox.list().rows[0]).toMatchObject({
    id,
    kind: "sign_in",
    source: { id: a, url: "https://jobs.example.test/team-a" },
  });
  expect(access.pending(a)).toBe(true);
  expect(access.complete(a)).toBe(true);
  expect(inbox.list().rows).toHaveLength(1);
  expect(access.request(a, "Your session expired. Sign in again.")).toBe(id);
  expect(inbox.list().rows).toHaveLength(2);
});
test("editing a URL or removing a site retires its old access item without touching application tickets", () => {
  const sites = createJobSitesStore(store),
    access = createSourceAccessStore(store),
    inbox = createApplicationStore(store).needsYou;
  const id = sites.add({ text: "https://jobs.example.test/old" }).firstAddedId!;
  access.request(id, "Sign in.");
  sites.update({ id, url: "https://jobs.example.test/new" });
  expect(access.pending(id)).toBe(false);
  expect(inbox.list().rows).toHaveLength(0);
  access.request(id, "Check new site.");
  expect(inbox.list().rows[0]?.source?.url).toBe(
    "https://jobs.example.test/new",
  );
  sites.remove(id);
  expect(inbox.list().rows).toHaveLength(0);
});
test("Needs you lists application items and site sign-ins as separate groups", () => {
  const sites = createJobSitesStore(store),
    access = createSourceAccessStore(store),
    inbox = createApplicationStore(store).needsYou;
  const site = sites.add({
    text: "https://jobs.example.test/gated",
  }).firstAddedId!;
  const sign = access.request(site, "Sign in.")!;
  const { added } = store.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        title: "Engineer",
        company: "Employer",
        location: "Remote",
        workModes: ["remote"],
        url: "https://apply.example.test/1",
        applyUrl: null,
        sourceId: "board",
        sourceLabel: "Board",
        sourceJobId: "1",
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Synthetic job",
      },
    ],
  });
  approveOriginalResumesForTests(store, added);
  const applications = createApplicationStore(store);
  applications.applyJobs({ selection: { ids: added } });
  const running = applications.claimNext()!;
  const blocked = inbox.request({
    applicationId: running.id,
    attempt: running.attempt,
    fieldKey: "login",
    key: "login",
    scope: { siteOrigin: "https://apply.example.test" },
    prompt: "Sign in to continue",
    kind: "sign_in",
    input: "text",
    options: [],
  });
  if (blocked.status !== "needs_you") throw new Error("Missing item");
  expect(inbox.list({ group: "sites" })).toMatchObject({
    rows: [{ id: sign, source: { id: site } }],
    total: 1,
  });
  expect(inbox.list({ group: "applications" })).toMatchObject({
    rows: [{ id: blocked.task.id }],
    total: 1,
  });
  expect(inbox.list().rows).toHaveLength(2);
});

test("auto-resolves open source-access cards when site health becomes healthy or sign_in_state becomes signed_in", () => {
  const sites = createJobSitesStore(store),
    access = createSourceAccessStore(store),
    inbox = createApplicationStore(store).needsYou;
  const siteA = sites.add({
    text: "https://jobs.example.test/healthy-again",
  }).firstAddedId!;
  const siteB = sites.add({
    text: "https://jobs.example.test/signed-in-again",
  }).firstAddedId!;

  access.request(siteA, "Sign in to view jobs.");
  access.request(siteB, "Sign in to view jobs.");
  expect(access.pending(siteA)).toBe(true);
  expect(access.pending(siteB)).toBe(true);
  expect(inbox.list({ group: "sites" }).total).toBe(2);

  sites.record(siteA, { health: "healthy" });
  expect(access.pending(siteA)).toBe(false);
  expect(access.pending(siteB)).toBe(true);
  expect(inbox.list({ group: "sites" }).total).toBe(1);

  sites.record(siteB, { signInState: "signed_in" });
  expect(access.pending(siteB)).toBe(false);
  expect(inbox.list({ group: "sites" }).total).toBe(0);
});

test("supports per-source captcha verification tickets separately from sign_in with exact counts and clear-on-healthy", () => {
  const sites = createJobSitesStore(store),
    access = createSourceAccessStore(store),
    inbox = createApplicationStore(store).needsYou;
  const siteA = sites.add({
    text: "https://jobs.example.test/protected-a",
  }).firstAddedId!;
  const siteB = sites.add({
    text: "https://jobs.example.test/auth-b",
  }).firstAddedId!;

  const captchaId = access.request(
    siteA,
    "Protected A: Finish the Cloudflare verification check.",
    "captcha",
  );
  // Repeated requests for the same source reuse the single per-source ticket.
  expect(
    access.request(
      siteA,
      "Protected A: Finish the Cloudflare verification check.",
      "captcha",
    ),
  ).toBe(captchaId);
  const signInId = access.request(siteB, "Auth B: Sign in to view jobs.");

  expect(access.pending(siteA)).toBe(true);
  expect(access.pendingKind(siteA)).toBe("captcha");
  expect(access.pendingKind(siteB)).toBe("sign_in");

  expect(inbox.counts()).toMatchObject({
    sign_in: 1,
    captcha: 1,
    cards: 2,
  });
  expect(inbox.list({ group: "sites", kind: "captcha" }).rows).toMatchObject([
    { id: captchaId, kind: "captcha", source: { id: siteA } },
  ]);
  expect(inbox.list({ group: "sites", kind: "sign_in" }).rows).toMatchObject([
    { id: signInId, kind: "sign_in", source: { id: siteB } },
  ]);

  // Recording signed_in while still blocked must NOT clear a captcha ticket.
  sites.record(siteA, { health: "blocked", signInState: "signed_in" });
  expect(access.pendingKind(siteA)).toBe("captcha");
  expect(inbox.counts()).toMatchObject({ sign_in: 1, captcha: 1 });

  // Transitioning an open ticket from captcha to sign_in keeps counts exact.
  expect(access.request(siteA, "Protected A: Now sign in.", "sign_in")).toBe(
    captchaId,
  );
  expect(access.pendingKind(siteA)).toBe("sign_in");
  expect(inbox.counts()).toMatchObject({ sign_in: 2, captcha: 0 });

  // Transitioning back to captcha and clearing via healthy updates counts cleanly.
  expect(
    access.request(siteA, "Protected A: Security check again.", "captcha"),
  ).toBe(captchaId);
  expect(inbox.counts()).toMatchObject({ sign_in: 1, captcha: 1 });

  sites.record(siteA, { health: "healthy", signInState: "not_required" });
  expect(access.pending(siteA)).toBe(false);
  expect(access.pendingKind(siteA)).toBeNull();
  expect(inbox.counts()).toMatchObject({ sign_in: 1, captcha: 0 });
});
