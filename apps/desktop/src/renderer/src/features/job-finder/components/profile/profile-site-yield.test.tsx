// @vitest-environment jsdom
import {
  createAiUsageStore,
  createJobSitesStore,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { createJobCommandRunner } from "@nestor/job-finder/job-commands";
import type { JobCommandName } from "@nestor/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ProfileJobSourcesTab } from "./profile-job-sources-tab";
import { MemoryRouter } from "react-router-dom";

vi.mock("@renderer/components/ui/toast", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

let store: JobStore;

beforeEach(() => {
  store = openJobStore(":memory:");
  const run = createJobCommandRunner({ store });
  const usage = createAiUsageStore(store);
  Object.defineProperty(window, "nestor", {
    configurable: true,
    value: {
      jobs: {
        run: (name: JobCommandName, input: unknown) => run(name, input),
        onChange: (listener: Parameters<JobStore["onChange"]>[0]) =>
          store.onChange(listener),
      },
      ai: {
        getSiteYieldMetrics: (input?: { windowDays?: number }) =>
          Promise.resolve(usage.siteYieldMetrics(input)),
      },
    },
  });
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  store.close();
  Reflect.deleteProperty(window, "nestor");
});

const props = {
  isSourceDebugPending: () => false,
  isSourceInstructionPending: () => false,
  onRunSourceDebug: vi.fn(),
  onSaveSourceInstructionArtifact: vi.fn(),
  sourceInstructionArtifacts: [],
};

test("shows 30-day spend, fit >= 65 count, cost per fit, and submit conversion on Job sites rows and detail card", async () => {
  const sites = createJobSitesStore(store);
  const usage = createAiUsageStore(store);
  const nowMs = Date.now();

  sites.add({
    text: "https://zero-yield.example.test/jobs\nhttps://direct-board.example.test/jobs",
  });
  const rows = sites.list().rows;
  const zeroYield = rows.find((r) => r.url.includes("zero-yield"))!;
  const direct = rows.find((r) => r.url.includes("direct-board"))!;

  usage.record({
    requestId: "u-zero",
    attempt: 1,
    createdAt: nowMs - 1_000,
    purpose: "search",
    provider: "https://opencode.ai",
    model: "deepseek-v4.1-flash",
    inputTokens: 1_000_000,
    cachedInputTokens: 0,
    outputTokens: 100_000,
    reasoningTokens: 50_000,
    estimatedCostUsd: 1.47,
    siteId: zeroYield.id,
    status: "ok",
  });

  usage.record({
    requestId: "u-direct",
    attempt: 1,
    createdAt: nowMs - 1_000,
    purpose: "fit_batch",
    provider: "https://opencode.ai",
    model: "deepseek-v4.1-flash",
    inputTokens: 100_000,
    cachedInputTokens: 50_000,
    outputTokens: 10_000,
    reasoningTokens: 5_000,
    estimatedCostUsd: 0.12,
    siteId: direct.id,
    status: "ok",
  });

  const saved = store.saveFoundJobs({
    searchId: null,
    jobs: [1, 2, 3].map((n) => ({
      title: `Backend Engineer ${n}`,
      company: `Direct Employer ${n}`,
      location: "Remote",
      workModes: ["remote"],
      url: `https://direct-board.example.test/jobs/${n}`,
      applyUrl: null,
      sourceId: String(direct.id),
      sourceLabel: direct.label,
      sourceJobId: `job-${n}`,
      postedAt: null,
      salaryText: null,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      seniority: null,
      employmentType: null,
      summary: null,
      description: "Strong match",
    })),
  });
  store.setFit(
    saved.ids.map((id) => ({
      id,
      score: 78,
      summary: "Strong fit",
      reasons: [],
      gaps: [],
    })),
  );
  store.setStage(saved.ids.slice(0, 2), "resume");
  store
    .sql(
      `INSERT INTO applications (job_id, mode, state, queued_at, updated_at, submitted_at)
       VALUES (?, 'autonomous_submit', 'submitted', ?, ?, ?)`,
    )
    .run(saved.ids[0]!, nowMs - 2_000, nowMs - 1_000, nowMs - 1_000);
  store
    .sql(
      `INSERT INTO applications (job_id, mode, state, queued_at, updated_at, submitted_at)
       VALUES (?, 'autonomous_submit', 'needs_you', ?, ?, NULL)`,
    )
    .run(saved.ids[1]!, nowMs - 2_000, nowMs - 1_000);

  const { container } = render(
    <MemoryRouter>
      <ProfileJobSourcesTab {...props} />
    </MemoryRouter>,
  );

  await waitFor(() => {
    const directRow = container.querySelector(
      `[data-list-row-id="${direct.id}"]`,
    );
    expect(directRow?.textContent).toContain("$0.12");
    expect(directRow?.textContent).toContain("3 fit ≥ 65");
    expect(directRow?.textContent).toContain("1/2 sent (50%)");
  });

  // Sort by 30d spend surfaces the $1.47 zero-yield burner first.
  fireEvent.change(screen.getByLabelText("Site sort"), {
    target: { value: "spend_desc" },
  });
  await waitFor(() => {
    const orderedIds = [
      ...container.querySelectorAll("[data-list-row-id]"),
    ].map((el) => Number(el.getAttribute("data-list-row-id")));
    expect(orderedIds).toEqual([zeroYield.id, direct.id]);
  });

  // Detail card and row for the zero-yield burner use plain English, never literal ∞.
  const zeroYieldRow = container.querySelector(
    `[data-list-row-id="${zeroYield.id}"]`,
  );
  expect(zeroYieldRow?.textContent).toContain("No matches ≥ 65 yet");
  expect(zeroYieldRow?.textContent).not.toContain("∞");
  expect((await screen.findByTestId("site-yield-spend")).textContent).toBe(
    "$1.47",
  );
  expect(screen.getByTestId("site-yield-fit65").textContent).toBe("0");
  expect(screen.getByTestId("site-yield-cost-per-fit").textContent).toBe(
    "No matches ≥ 65 yet",
  );
  expect(
    screen.getByTestId("site-yield-cost-per-fit").textContent,
  ).not.toContain("∞");
  expect(screen.getByTestId("site-yield-submit-rate").textContent).toBe("—");
  const link = screen.getByRole("link", {
    name: "Review saved jobs in Found · All dates",
  });
  expect(link.getAttribute("href")).toBe(
    `/job-finder/discovery?source=${zeroYield.id}&sourceLabel=${encodeURIComponent(zeroYield.label)}`,
  );
});
