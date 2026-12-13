// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type {
  DesktopProfileWorkflowBridge,
  ProfileSetupState,
  ProfileWorkflowResult,
} from "@nestor/contracts";
import {
  describeBulkSiteCheck,
  useProfileWorkflow,
} from "./use-profile-workflow";

afterEach(cleanup);

const result = (currentStep: ProfileSetupState["currentStep"]) =>
  ({
    state: {
      profileSetupState: {
        status: "in_progress",
        currentStep,
        completedAt: null,
        lastResumedAt: null,
        reviewItems: [],
      },
      latestResumeImportRun: null,
      latestResumeImportReviewCandidates: [],
      resumeImportActive: false,
    },
    message: null,
  }) as ProfileWorkflowResult;

function install(bridge: Partial<DesktopProfileWorkflowBridge>) {
  const cancel = vi.fn();
  Object.assign(window, {
    nestor: {
      jobs: { onChange: () => () => undefined },
      profileWorkflow: {
        run: () => Promise.resolve(result("essentials")),
        importResume: () => new Promise(() => undefined),
        cancelImportResume: cancel,
        checkSite: () => new Promise(() => undefined),
        ...bridge,
      },
    },
  });
  return cancel;
}

test("a read that started before a step ends never undoes the step", async () => {
  let releaseSave: (() => void) | null = null;
  let releaseSlowRead: (() => void) | null = null;
  let reads = 0;
  install({
    run: (command) => {
      if (command.type === "save_setup_state")
        return new Promise((resolve) => {
          releaseSave = () => resolve(result("background"));
        });
      reads++;
      // The second read starts while the save runs and answers after it.
      if (reads === 2)
        return new Promise((resolve) => {
          releaseSlowRead = () => resolve(result("essentials"));
        });
      return Promise.resolve(result(reads === 1 ? "essentials" : "background"));
    },
  });
  const { result: hook } = renderHook(() => useProfileWorkflow());
  await waitFor(() =>
    expect(hook.current.state?.profileSetupState.currentStep).toBe(
      "essentials",
    ),
  );
  const save = hook.current.saveSetupState(
    result("background").state.profileSetupState,
  );
  void hook.current.refresh();
  await act(async () => {
    releaseSave?.();
    await save;
  });
  expect(hook.current.state?.profileSetupState.currentStep).toBe("background");
  await act(async () => {
    releaseSlowRead?.();
    await Promise.resolve();
  });
  expect(hook.current.state?.profileSetupState.currentStep).toBe("background");
});

test("leaving while the file picker is open cancels it; an import already reading goes on", () => {
  const cancel = install({});
  const first = renderHook(() => useProfileWorkflow());
  void first.result.current.importResume();
  first.unmount();
  expect(cancel).toHaveBeenCalledOnce();

  const readingCancel = install({
    importResume: (onProgress) => {
      onProgress({
        stage: "reading_document",
        message: "Reading",
        occurredAt: "2026-10-26T12:00:00.000Z",
      });
      return new Promise(() => undefined);
    },
  });
  const second = renderHook(() => useProfileWorkflow());
  void second.result.current.importResume();
  second.unmount();
  expect(readingCancel).not.toHaveBeenCalled();
});

test("a burst of changes while a read runs costs one more read, not one each", async () => {
  const listeners: ((change: { cause: string }) => void)[] = [];
  const pendingReads: (() => void)[] = [];
  const run = vi.fn(
    () =>
      new Promise<ProfileWorkflowResult>((resolve) => {
        pendingReads.push(() => resolve(result("essentials")));
      }),
  );
  install({ run });
  Object.assign(window.nestor.jobs, {
    onChange: (listener: (typeof listeners)[number]) => {
      listeners.push(listener);
      return () => undefined;
    },
  });
  renderHook(() => useProfileWorkflow());
  expect(run).toHaveBeenCalledOnce();

  for (let i = 0; i < 10; i += 1) listeners[0]?.({ cause: "profile_activity" });
  expect(run).toHaveBeenCalledOnce();
  await act(() => {
    pendingReads.shift()?.();
    return Promise.resolve();
  });
  await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
  await act(() => {
    pendingReads.shift()?.();
    return Promise.resolve();
  });
  expect(run).toHaveBeenCalledTimes(2);
});

test("checkEnabledSites runs sequentially, tracks failures, and respects stopBulkSiteCheck", async () => {
  const resolvers: ((cancelled?: boolean) => void)[] = [];
  const checked: string[] = [];
  install({
    cancelSiteCheck: () => resolvers.shift()?.(true),
    checkSite: (targetId, onProgress) => {
      checked.push(targetId);
      onProgress({
        runId: `run-${targetId}`,
        targetId,
        phase: "site_structure_mapping",
        waitReason: "waiting_on_page",
        timestamp: "2026-12-01T10:00:00.000Z",
        elapsedMs: 100,
        lastActivityAt: "2026-12-01T10:00:00.000Z",
        message: `Scanning ${targetId}`,
        technicalDetail: null,
        currentUrl: null,
        stepCount: 1,
        jobsFound: 0,
      });
      if (targetId === "2") {
        return Promise.reject(new Error("Site blocked by CAPTCHA"));
      }
      return new Promise((resolve) => {
        resolvers.push((cancelled) =>
          resolve({
            ...result("essentials"),
            outcome: cancelled
              ? "skipped"
              : targetId === "1"
                ? "validated"
                : "draft",
          }),
        );
      });
    },
  });

  const { result: hook } = renderHook(() => useProfileWorkflow());
  await waitFor(() => expect(hook.current.state).not.toBeNull());

  const runPromise = hook.current.checkEnabledSites([
    { id: "1", label: "Site One" },
    { id: "2", label: "Site Two" },
    { id: "3", label: "Site Three" },
  ]);

  await waitFor(() =>
    expect(hook.current.bulkSiteCheck).toMatchObject({
      running: true,
      total: 3,
      completed: 0,
      currentLabel: "Site One",
      currentMessage: "Scanning 1",
    }),
  );
  expect(checked).toEqual(["1"]);

  // Request stop while Site One is still in flight — Site Two and Site Three must not start.
  act(() => {
    hook.current.stopBulkSiteCheck();
  });
  expect(hook.current.bulkSiteCheck?.stopping).toBe(true);

  await act(async () => {
    await runPromise;
  });

  expect(checked).toEqual(["1"]);
  expect(hook.current.bulkSiteCheck).toMatchObject({
    running: false,
    stopped: true,
    completed: 1,
    counts: { validated: 0, draft: 0, blocked: 0, failed: 0, skipped: 3 },
  });
  expect(describeBulkSiteCheck(hook.current.bulkSiteCheck!)).toContain(
    "Stopped. 0 of 3 sites checked.",
  );

  // Running again without stopping checks all three and records Site Two's failure.
  const secondRun = hook.current.checkEnabledSites([
    { id: "1", label: "Site One" },
    { id: "2", label: "Site Two" },
    { id: "3", label: "Site Three" },
  ]);
  await waitFor(() => expect(checked).toEqual(["1", "1"]));
  await act(async () => {
    resolvers.shift()?.();
    await Promise.resolve();
  });
  await waitFor(() => expect(checked).toEqual(["1", "1", "2", "3"]));
  await act(async () => {
    resolvers.shift()?.();
    await secondRun;
  });
  expect(hook.current.bulkSiteCheck).toMatchObject({
    running: false,
    stopped: false,
    completed: 3,
    counts: { validated: 1, draft: 1, blocked: 0, failed: 1, skipped: 0 },
  });
  expect(hook.current.bulkSiteCheck?.results).toMatchObject([
    { label: "Site One", outcome: "validated" },
    { label: "Site Two", outcome: "failed" },
    { label: "Site Three", outcome: "draft" },
  ]);
  expect(describeBulkSiteCheck(hook.current.bulkSiteCheck!)).toBe(
    "Checked 3 sites. 1 validated · 1 draft only · 0 blocked · 1 failed · 0 skipped",
  );
  expect(hook.current.message).toBeNull();
});

test("bulk summary counts returned replay failures and excludes cancelled checks from sites checked", async () => {
  install({
    checkSite: (targetId) => {
      const checked = result("essentials");
      if (targetId === "1")
        return Promise.resolve({ ...checked, outcome: "validated" });
      if (targetId === "8")
        return Promise.resolve({ ...checked, outcome: "skipped" });
      return Promise.resolve({
        ...checked,
        outcome: "failed",
        message: "Replay recorded no posting samples.",
      });
    },
  });
  const { result: hook } = renderHook(() => useProfileWorkflow());
  await waitFor(() => expect(hook.current.state).not.toBeNull());
  await act(() =>
    hook.current.checkEnabledSites(
      Array.from({ length: 8 }, (_, index) => ({
        id: String(index + 1),
        label: `Site ${index + 1}`,
      })),
    ),
  );
  expect(describeBulkSiteCheck(hook.current.bulkSiteCheck!)).toBe(
    "Checked 7 sites. 1 validated · 0 draft only · 0 blocked · 6 failed · 1 skipped",
  );
  expect(hook.current.bulkSiteCheck?.results[1]).toMatchObject({
    outcome: "failed",
    message: "Replay recorded no posting samples.",
  });
});

test("defers workflow reads during an in-flight resume import and surfaces refused uploads in importError", async () => {
  const listeners: ((change: { cause: string }) => void)[] = [];
  const run = vi.fn(() => Promise.resolve(result("background")));
  let finishImport!: (value: ProfileWorkflowResult) => void;
  let rejectImport!: (reason: Error) => void;
  let attempt = 0;
  install({
    run,
    importResume: () => {
      attempt++;
      return new Promise<ProfileWorkflowResult>((resolve, reject) => {
        finishImport = resolve;
        rejectImport = reject;
      });
    },
  });
  Object.assign(window.nestor.jobs, {
    onChange: (listener: (typeof listeners)[number]) => {
      listeners.push(listener);
      return () => undefined;
    },
  });

  const { result: hook } = renderHook(() => useProfileWorkflow());
  await waitFor(() => expect(hook.current.state).not.toBeNull());
  expect(run).toHaveBeenCalledTimes(1);

  // Attempt 1: valid replacement — mid-import profile_activity notifications
  // must NOT trigger profileWorkflow.run({ type: "read" }), which would call
  // refreshProfileSetup() and bump profile_revision mid-import.
  let importPromise!: Promise<ProfileWorkflowResult | null>;
  act(() => {
    importPromise = hook.current.importResume();
  });
  act(() => {
    listeners[0]?.({ cause: "profile_activity" });
    listeners[0]?.({ cause: "profile" });
    listeners[0]?.({ cause: "profile_activity" });
  });
  expect(run).toHaveBeenCalledTimes(1);

  await act(async () => {
    finishImport({ ...result("targeting"), message: "Imported." });
    await importPromise;
  });
  // Exactly one post-import refresh runs once the import finishes.
  expect(run).toHaveBeenCalledTimes(2);
  expect(hook.current.importError).toBeNull();

  // Attempt 2: malformed PDF rejected before a run is created — refusal is
  // preserved in importError even if another workflow command runs, and clears
  // when a new import starts.
  let failedImport!: Promise<ProfileWorkflowResult | null>;
  act(() => {
    failedImport = hook.current.importResume();
  });
  await act(async () => {
    rejectImport(
      new Error(
        "p19-cv-export-error.pdf could not be opened as a PDF; it looks damaged or incomplete. Your current resume is unchanged.",
      ),
    );
    await failedImport;
  });
  expect(attempt).toBe(2);
  expect(hook.current.importError).toMatch(/could not be opened|damaged|incomplete/i);

  // An unrelated saveSetupState clears generic message but must not erase importError.
  await act(async () => {
    await hook.current.saveSetupState(result("essentials").state.profileSetupState);
  });
  expect(hook.current.importError).toMatch(/could not be opened|damaged|incomplete/i);

  // Starting another import clears the previous refusal immediately.
  act(() => {
    void hook.current.importResume();
  });
  expect(hook.current.importError).toBeNull();
});
