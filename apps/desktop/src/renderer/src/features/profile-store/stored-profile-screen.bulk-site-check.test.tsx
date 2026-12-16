// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import {
  createJobSitesStore,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { createJobCommandRunner } from "@nestor/job-finder/job-commands";
import type {
  JobCommandName,
  JobSiteProfileState,
  ProfileWorkflowResult,
} from "@nestor/contracts";
import { ToastProvider } from "@renderer/components/ui/toast";
import { StoredProfileScreen } from "./stored-profile-screen";

let store: JobStore;

const WORKFLOW_RESULT: ProfileWorkflowResult = {
  state: {
    profileSetupState: {
      status: "completed",
      currentStep: "essentials",
      completedAt: "2026-12-01T00:00:00.000Z",
      lastResumedAt: null,
      reviewItems: [],
    },
    latestResumeImportRun: null,
    latestResumeImportReviewCandidates: [],
    resumeImportActive: false,
  },
  siteInstructions: [],
  message: null,
};

beforeEach(() => {
  store = openJobStore(":memory:");
  Element.prototype.scrollIntoView = vi.fn();
  window.scrollTo = vi.fn();
});

afterEach(() => {
  cleanup();
  store.close();
});

test("Job sites section summarizes unguided and blocked sites and runs Check all enabled sites over unguided sites only", async () => {
  const sites = createJobSitesStore(store);
  sites.add({
    text: [
      "https://validated.example.test/jobs",
      "https://missing-a.example.test/jobs",
      "https://blocked-b.example.test/jobs",
      "https://replay.example.test/jobs",
      "https://disabled-c.example.test/jobs",
    ].join("\n"),
  });
  const rows = sites.list({ text: "", filter: "all", limit: 25 }).rows;
  const validated = rows.find((r) => r.url.includes("validated"))!;
  const missingA = rows.find((r) => r.url.includes("missing-a"))!;
  const blockedB = rows.find((r) => r.url.includes("blocked-b"))!;
  const replay = rows.find((r) => r.url.includes("replay"))!;
  const disabledC = rows.find((r) => r.url.includes("disabled-c"))!;
  sites.record(validated.id, {
    health: "healthy",
    instructionStatus: "validated",
    validatedInstructionId: "inst-1",
  });
  sites.record(missingA.id, {
    health: "healthy",
    instructionStatus: "missing",
  });
  sites.record(blockedB.id, {
    health: "blocked",
    instructionStatus: "missing",
  });
  sites.update({ id: disabledC.id, enabled: false });

  const checkedIds: string[] = [];
  const runJobCommand = createJobCommandRunner({ store });
  Object.defineProperty(window, "nestor", {
    configurable: true,
    value: {
      jobs: {
        run: (name: JobCommandName, input: unknown) =>
          runJobCommand(name, input),
        onChange: (listener: Parameters<JobStore["onChange"]>[0]) =>
          store.onChange(listener),
      },
      profileWorkflow: {
        run: vi.fn(() => Promise.resolve(WORKFLOW_RESULT)),
        importResume: vi.fn(() => new Promise(() => undefined)),
        cancelImportResume: vi.fn(),
        checkSite: vi.fn((targetId: string) => {
          checkedIds.push(targetId);
          const blocked = targetId === String(blockedB.id);
          if (targetId === String(replay.id)) {
            sites.record(replay.id, {
              health: "failed",
              instructionStatus: "draft",
              draftInstructionId: `inst-${targetId}`,
              staleReason: "Replay recorded no posting samples.",
            });
            return Promise.resolve({
              ...WORKFLOW_RESULT,
              outcome: "failed",
              message: "Replay recorded no posting samples.",
            });
          }
          if (!blocked)
            sites.record(Number(targetId), {
              health: "healthy",
              instructionStatus: "validated",
              validatedInstructionId: `inst-${targetId}`,
            });
          return Promise.resolve({
            ...WORKFLOW_RESULT,
            outcome: blocked ? "blocked" : "validated",
            message: blocked ? "Sign in first." : "Saved validated guidance.",
          });
        }),
      },
    },
  });

  const router = createMemoryRouter(
    [
      {
        path: "/job-finder/profile",
        element: <StoredProfileScreen />,
      },
    ],
    { initialEntries: ["/job-finder/profile?section=sources"] },
  );

  render(
    <ToastProvider>
      <RouterProvider router={router} />
    </ToastProvider>,
  );

  const bar = await screen.findByRole("region", { name: "Bulk site check" });
  await waitFor(() =>
    expect(bar.textContent).toContain(
      "Nestor hasn’t verified how to search 3 of 4 enabled sites yet.",
    ),
  );
  expect(bar.textContent).toContain("1 site needs attention");
  expect(bar.textContent).toContain(blockedB.label);

  fireEvent.click(
    within(bar).getByRole("button", { name: "Check 3 sites" }),
  );

  await waitFor(() =>
    expect([...checkedIds].sort()).toEqual(
      [String(missingA.id), String(blockedB.id), String(replay.id)].sort(),
    ),
  );
  const summary =
    "Checked 3 sites. 1 validated · 0 draft only · 1 blocked · 1 failed · 0 skipped";
  const status = await within(bar).findByText(summary);
  expect(status).toBe(within(bar).getByRole("status"));
  expect(screen.getAllByText(summary)).toEqual([status]);
  await waitFor(() =>
    expect(bar.textContent).toContain("2 sites need attention"),
  );
  fireEvent.click(within(bar).getByText("Site check details"));
  expect(
    within(bar).getByText(
      `${replay.label} · failed — Replay recorded no posting samples.`,
    ),
  ).toBeTruthy();
  expect(
    within(bar).getByText(`${blockedB.label} · blocked — Sign in first.`),
  ).toBeTruthy();
});

test("Job sites banner counts site setups that wait on the person, as their rows do", async () => {
  const sites = createJobSitesStore(store);
  sites.add({
    text: [
      "https://step.example.test/jobs",
      "https://signin.example.test/jobs",
      "https://ready.example.test/jobs",
    ].join("\n"),
  });
  const rows = sites.list({ text: "", filter: "all", limit: 25 }).rows;
  const byHost = (host: string) => rows.find((r) => r.url.includes(host))!;
  const stamp = "2026-12-14T09:05:00.000Z";
  const state = (report: Partial<NonNullable<JobSiteProfileState["report"]>>) =>
    ({
      status: "finished",
      startedAt: stamp,
      reportedAt: stamp,
      reportedDuring: "setup",
      reviewedAt: null,
      originalFileName: null,
      error: null,
      report: {
        account: "created",
        profile: "saved",
        resume: "uploaded",
        summary: "Saved the profile.",
        updatedFields: [],
        remaining: [],
        profileUrl: null,
        ...report,
      },
    }) satisfies JobSiteProfileState;
  for (const row of rows)
    sites.record(row.id, {
      health: "healthy",
      instructionStatus: "validated",
      validatedInstructionId: `inst-${row.id}`,
    });
  const step = byHost("step.example");
  const signIn = byHost("signin.example");
  const ready = byHost("ready.example");
  sites.setSiteProfile(
    step.id,
    step.url,
    state({ personStep: "Enter the code the board emailed you." }),
  );
  sites.setSiteProfile(
    signIn.id,
    signIn.url,
    state({ account: "sign_in_needed", remaining: ["Sign-in"] }),
  );
  sites.setSiteProfile(ready.id, ready.url, state({}));

  const runJobCommand = createJobCommandRunner({ store });
  Object.defineProperty(window, "nestor", {
    configurable: true,
    value: {
      jobs: {
        run: (name: JobCommandName, input: unknown) =>
          runJobCommand(name, input),
        onChange: (listener: Parameters<JobStore["onChange"]>[0]) =>
          store.onChange(listener),
      },
      profileWorkflow: {
        run: vi.fn(() => Promise.resolve(WORKFLOW_RESULT)),
        importResume: vi.fn(() => new Promise(() => undefined)),
        cancelImportResume: vi.fn(),
        checkSite: vi.fn(),
      },
    },
  });
  const router = createMemoryRouter(
    [{ path: "/job-finder/profile", element: <StoredProfileScreen /> }],
    { initialEntries: ["/job-finder/profile?section=sources"] },
  );
  render(
    <ToastProvider>
      <RouterProvider router={router} />
    </ToastProvider>,
  );
  const bar = await screen.findByRole("region", { name: "Bulk site check" });
  await waitFor(() =>
    expect(bar.textContent).toContain(
      `2 sites need attention (${signIn.label}, ${step.label})`,
    ),
  );
  expect(bar.textContent).not.toContain(ready.label);
});
