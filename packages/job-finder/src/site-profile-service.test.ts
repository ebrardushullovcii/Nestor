import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import { runSiteProfileAgent } from "@nestor/browser-agent";
import type * as BrowserAgent from "@nestor/browser-agent";
import { createJobSitesStore } from "@nestor/db/job-store";
import type {
  ApplyRawPageHands,
  JobSiteProfileReport,
} from "@nestor/contracts";
import { createSiteProfileService } from "./site-profile-service";
import { createTestJobStore } from "./job-sites.test-support";
import {
  createSeededRepository,
  createSeed,
  createAgentAiClient,
  createBrowserRuntime,
} from "./profile-service.test-support";
import { createJobCommandRunner } from "./job-commands";

vi.mock("@nestor/browser-agent", async (importOriginal) => ({
  ...(await importOriginal<typeof BrowserAgent>()),
  runSiteProfileAgent: vi.fn(),
}));

const report: JobSiteProfileReport = {
  account: "created",
  profile: "partial",
  resume: "uploaded",
  summary: "Please review the profile.",
  remaining: ["Location"],
  updatedFields: ["Headline", "Resume"],
  profileUrl: null,
};
const agent = vi.mocked(runSiteProfileAgent);
function heldReport() {
  let resolve!: (value: JobSiteProfileReport) => void;
  const promise = new Promise<JobSiteProfileReport>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function setup(ready = true, beforeClaim?: Promise<void>) {
  agent.mockReset().mockResolvedValue(report);
  const store = createTestJobStore();
  const sites = createJobSitesStore(store);
  const id = sites.add({ text: "https://site.test/jobs" }).firstAddedId!;
  const seed = createSeed();
  const dir = mkdtempSync(join(tmpdir(), "site-profile-"));
  const pdf = Buffer.from("%PDF-fixture");
  const original = join(dir, "on-disk-name.pdf");
  writeFileSync(original, pdf);
  seed.profile.baseResume.storagePath = original;
  seed.profile.baseResume.sha256 = createHash("sha256")
    .update(pdf)
    .digest("hex");
  seed.profile.applicationIdentity.preferredEmail = "preferred@example.test";
  const repository = await createSeededRepository(seed, store);
  const base = createAgentAiClient();
  const aiClient = {
    ...base,
    getStatus: () => ({ ...base.getStatus(), ready }),
  };
  const runtime = createBrowserRuntime();
  const openSession = vi.fn(runtime.openSession.bind(runtime));
  const kept: boolean[] = [];
  const signals: AbortSignal[] = [];
  const withTaskPage: NonNullable<
    BrowserSessionRuntime["withTaskPage"]
  > = async (options, run) => {
    signals.push(options.signal);
    await beforeClaim;
    options.signal.throwIfAborted();
    options.onTab?.("profile-tab");
    const { value, keepOpen } = await run(
      {} as ApplyRawPageHands,
      options.signal,
    );
    kept.push(keepOpen);
    return { value, tabId: keepOpen ? "profile-tab" : null };
  };
  const service = createSiteProfileService({
    store,
    repository,
    browser: { openSession, withTaskPage },
    aiClient,
  });
  const getService = vi.fn(() => Promise.resolve(service));
  const run = createJobCommandRunner({ store, siteProfiles: getService });
  const current = () => sites.get(id)?.siteProfile;
  return {
    id,
    sites,
    store,
    service,
    run,
    getService,
    current,
    original,
    pdf,
    kept,
    signals,
    openSession,
    close() {
      service.shutdown();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("one explicit setup reuses the intended address and verified original and hands off exactly the right tab", async () => {
  const f = await setup();
  try {
    const { id, run } = f;
    expect((await run("get_site", { id }))?.siteProfile).toBeUndefined();
    expect(f.getService).not.toHaveBeenCalled();
    await run("open_site_profile", { id });
    expect(f.openSession).toHaveBeenCalledWith(
      "target_site",
      expect.objectContaining({
        purpose: "manual",
        targetUrl: "https://site.test/jobs",
      }),
    );
    expect(agent).not.toHaveBeenCalled();
    const waiting = heldReport();
    agent.mockReturnValueOnce(waiting.promise);
    const started = await run("setup_site_profile", { id });
    expect(await run("setup_site_profile", { id })).toEqual(started);
    await vi.waitFor(() => expect(agent).toHaveBeenCalledOnce());
    const input = agent.mock.calls[0]![0];
    expect(input.intendedEmail).toBe("preferred@example.test");
    expect(input.resume).toMatchObject({
      name: "alex-vanguard.pdf",
      mimeType: "application/pdf",
    });
    expect(await input.resume!.loadBytes()).toEqual(f.pdf);
    writeFileSync(f.original, "changed");
    await expect(input.resume!.loadBytes()).rejects.toThrow("changed");
    await run("open_site_profile", { id });
    expect(f.openSession).toHaveBeenLastCalledWith(
      "target_site",
      expect.objectContaining({ tabId: "profile-tab" }),
    );
    waiting.resolve(report);
    await vi.waitFor(() => expect(f.current()?.status).toBe("finished"));
    const prior = f.current()!;
    expect(prior.report).toEqual(report);
    expect(prior.intendedEmail).toBe(input.intendedEmail);
    expect(prior.reviewedAt).toBeNull();
    expect(prior.creationReportedAt).toBe(prior.reportedAt);
    expect(prior.originalFileName).toBe("alex-vanguard.pdf");
    expect(f.kept).toEqual([true]);
    await run("open_site_profile", { id });
    expect(f.openSession).toHaveBeenLastCalledWith(
      "target_site",
      expect.objectContaining({ tabId: "profile-tab" }),
    );
    const reviewed = { id, reportedAt: prior.reportedAt! };
    expect(await run("review_site_profile", reviewed)).toBe(true);
    expect(f.current()?.reviewedAt).toBeTruthy();
    agent.mockResolvedValueOnce({
      ...report,
      account: "signed_in",
      profile: "unchanged",
      resume: "already_present",
      remaining: [],
      profileUrl: "https://site.test/people/example",
    });
    await run("setup_site_profile", { id });
    await vi.waitFor(() => expect(f.current()?.status).toBe("finished"));
    expect(f.kept).toEqual([true, false]);
    expect(f.current()?.reviewedAt).toBeNull();
    expect(f.current()?.creationReportedAt).toBe(prior.reportedAt);
    expect(await run("review_site_profile", reviewed)).toBe(false);
    await run("open_site_profile", { id });
    expect(f.openSession).toHaveBeenLastCalledWith(
      "target_site",
      expect.objectContaining({
        tabId: null,
        targetUrl: "https://site.test/people/example",
      }),
    );
    expect(
      f.store.sql("SELECT count(*) AS n FROM applications").get(),
    ).toMatchObject({ n: 0 });
  } finally {
    f.close();
  }
});

test.each(["stop", "edit", "delete", "shutdown"])(
  "%s cancels only this task and discards a late result",
  async (action) => {
    const f = await setup();
    try {
      const { id } = f;
      const waiting = heldReport();
      agent.mockReturnValueOnce(waiting.promise);
      f.service.start(id);
      await vi.waitFor(() => expect(agent).toHaveBeenCalledOnce());
      if (action === "stop") {
        expect(await f.run("stop_site_profile", { id })).toBe(true);
        expect(await f.run("stop_site_profile", { id })).toBe(false);
      } else if (action === "edit")
        f.sites.update({ id, url: "https://different.test/" });
      else if (action === "delete") f.sites.remove(id);
      else f.service.shutdown();
      expect(f.signals[0]?.aborted).toBe(true);
      waiting.resolve(report);
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (action === "edit" || action === "delete")
        expect(f.current()).toBeUndefined();
      else
        expect(f.current()).toMatchObject({ status: "stopped", report: null });
    } finally {
      f.close();
    }
  },
);

test("provider failures do not erase a prior report, leak an internal address or ask for a personal fact", async () => {
  const f = await setup();
  try {
    f.service.start(f.id);
    await vi.waitFor(() => expect(f.current()?.status).toBe("finished"));
    const prior = f.current()!;
    agent.mockRejectedValueOnce(new Error("private-context.test/internal"));
    f.service.start(f.id);
    await vi.waitFor(() => expect(f.current()?.status).toBe("failed"));
    expect(f.current()).toMatchObject({ report, reportedAt: prior.reportedAt });
    expect(f.current()?.error).not.toContain("private-context");
    expect(f.current()?.failure).toBeNull();
  } finally {
    f.close();
  }
});

test.each(["claim", "stop"] as const)(
  "Watch waits for its own tab or cancellation while the browser is starting (%s)",
  async (action) => {
    let release!: () => void;
    const opening = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = await setup(true, opening);
    try {
      const waiting = heldReport();
      agent.mockReturnValueOnce(waiting.promise);
      f.service.start(f.id);
      const opened = f.service.open(f.id);
      await vi.waitFor(() => expect(f.signals).toHaveLength(1));
      expect(f.openSession).not.toHaveBeenCalled();
      if (action === "stop") {
        f.service.stop(f.id);
        expect(await opened).toBe(false);
        release();
        expect(f.openSession).not.toHaveBeenCalled();
        expect(agent).not.toHaveBeenCalled();
      } else {
        release();
        expect(await opened).toBe(true);
        expect(f.openSession).toHaveBeenCalledExactlyOnceWith("target_site", {
          tabId: "profile-tab",
          targetUrl: null,
          purpose: "manual",
        });
        waiting.resolve(report);
        await vi.waitFor(() => expect(f.current()?.status).toBe("finished"));
      }
    } finally {
      release();
      f.close();
    }
  },
);

test("a bad final report leaves setup retryable instead of stuck running", async () => {
  const f = await setup();
  try {
    agent.mockResolvedValueOnce({ ...report, summary: "" });
    f.service.start(f.id);
    await vi.waitFor(() => expect(f.current()?.status).toBe("failed"));
    expect(f.current()?.error).toContain("save the setup report");
    f.service.start(f.id);
    await vi.waitFor(() => expect(f.current()?.status).toBe("finished"));
  } finally {
    f.close();
  }
});

test("manual sign-in is available when no AI is configured", async () => {
  const f = await setup(false);
  try {
    f.service.start(f.id);
    await vi.waitFor(() => expect(f.current()?.status).toBe("failed"));
    expect(f.current()?.error).toContain("Settings");
    // The card offers Settings for this reason instead of a retry that fails again.
    expect(f.current()?.failure).toBe("ai_not_connected");
    expect(await f.service.open(f.id)).toBe(true);
    expect(f.openSession).toHaveBeenCalledOnce();
    expect(f.signals).toHaveLength(0);
  } finally {
    f.close();
  }
});
