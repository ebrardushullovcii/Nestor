import { expect, test } from "vitest";
import {
  canReclaimWaitingForm,
  measureWaitingFormMemory,
  waitingFormsHaveCapacity,
  waitingFormsOverBudget,
  WAITING_FORM_MEMORY_BUDGET,
} from "./waiting-form-memory";

const recordedAt = "2026-10-05T10:00:00Z";
test("records every retained tab's process memory in bytes and counts shared renderers once", () => {
  const memory = measureWaitingFormMemory({
    recordedAt,
    tabs: [
      { tabId: "one", processId: 1, backgroundThrottled: true },
      { tabId: "two", processId: 1, backgroundThrottled: true },
      { tabId: "three", processId: 2, backgroundThrottled: false },
    ],
    processes: [
      { pid: 1, memory: { workingSetSize: 100 * 1024 } },
      { pid: 2, memory: { workingSetSize: 50 * 1024 } },
      { pid: 3, memory: { workingSetSize: 999999 } },
    ],
  });
  expect(memory.tabs.map((tab) => tab.processBytes)).toEqual([
    100 * 1024 * 1024,
    100 * 1024 * 1024,
    50 * 1024 * 1024,
  ]);
  expect(memory.totalBytes).toBe(150 * 1024 * 1024);
  expect(memory.measurementComplete).toBe(true);
  expect(waitingFormsHaveCapacity(memory)).toBe(true);
});

test("unknown memory stays unmeasured, never a measured zero", () => {
  const memory = measureWaitingFormMemory({
    recordedAt,
    tabs: [{ tabId: "one", processId: 0, backgroundThrottled: true }],
    processes: [],
  });
  expect(memory.tabs[0]?.processBytes).toBeNull();
  expect(memory.measurementComplete).toBe(false);
  expect(waitingFormsHaveCapacity(memory)).toBe(false);
});

test("waiting forms over the budget have no capacity and are over budget", () => {
  const measure = (bytes: number) =>
    measureWaitingFormMemory({
      recordedAt,
      tabs: [{ tabId: "one", processId: 1, backgroundThrottled: true }],
      processes: [{ pid: 1, memory: { workingSetSize: bytes / 1024 } }],
    });
  expect(waitingFormsHaveCapacity(measure(WAITING_FORM_MEMORY_BUDGET))).toBe(
    true,
  );
  expect(
    waitingFormsHaveCapacity(measure(WAITING_FORM_MEMORY_BUDGET + 1024)),
  ).toBe(false);
  expect(measure(WAITING_FORM_MEMORY_BUDGET + 1024).overBudget).toBe(true);
});

test("reclamation protects post-send verification, uncertain sends, live blockers, and unrecoverable paused tabs while bounding recoverable inactive pages", () => {
  expect(
    canReclaimWaitingForm({
      state: "ready",
      sendOutcome: null,
      hasPostSendVerification: false,
      hasUnrecoverableBlocker: false,
      hasRecoverableState: true,
    }),
  ).toBe(true);
  expect(
    canReclaimWaitingForm({
      state: "paused",
      sendOutcome: null,
      hasPostSendVerification: false,
      hasUnrecoverableBlocker: false,
      hasRecoverableState: true,
    }),
  ).toBe(true);
  // Paused tab without durable recoverable state cannot be reclaimed.
  expect(
    canReclaimWaitingForm({
      state: "paused",
      sendOutcome: null,
      hasRecoverableState: false,
    }),
  ).toBe(false);
  // Paused tab with a live blocker (sign-in, CAPTCHA, MFA, upload repair) cannot be reclaimed.
  expect(
    canReclaimWaitingForm({
      state: "paused",
      sendOutcome: null,
      hasUnrecoverableBlocker: true,
      hasRecoverableState: true,
    }),
  ).toBe(false);
  // Post-send verification and uncertain/submitted send tabs cannot be reclaimed.
  expect(
    canReclaimWaitingForm({
      state: "paused",
      hasPostSendVerification: true,
      hasRecoverableState: true,
    }),
  ).toBe(false);
  expect(
    canReclaimWaitingForm({
      state: "ready",
      sendOutcome: "outcome_uncertain",
      hasRecoverableState: true,
    }),
  ).toBe(false);
  expect(
    canReclaimWaitingForm({
      state: "ready",
      sendOutcome: "submitted",
      hasRecoverableState: true,
    }),
  ).toBe(false);
});

test("includes unique cross-origin OOPIF subframe processes in waiting-form memory without double-counting shared PIDs", () => {
  const memory = measureWaitingFormMemory({
    recordedAt,
    tabs: [
      {
        tabId: "lever",
        processId: 10,
        subframeProcessIds: [10, 11, 12],
        backgroundThrottled: true,
      },
      {
        tabId: "workable",
        processId: 20,
        subframeProcessIds: [11, 21],
        backgroundThrottled: true,
      },
    ],
    processes: [
      { pid: 10, memory: { workingSetSize: 150 * 1024 } },
      { pid: 11, memory: { workingSetSize: 180 * 1024 } },
      { pid: 12, memory: { workingSetSize: 120 * 1024 } },
      { pid: 20, memory: { workingSetSize: 150 * 1024 } },
      { pid: 21, memory: { workingSetSize: 140 * 1024 } },
    ],
  });
  expect(memory.tabs.map((tab) => tab.processBytes)).toEqual([
    (150 + 180 + 120) * 1024 * 1024,
    (150 + 180 + 140) * 1024 * 1024,
  ]);
  // Unique PIDs: 10, 11, 12, 20, 21 => 740 MiB (> 600 MiB default budget).
  expect(memory.totalBytes).toBe((150 + 180 + 120 + 150 + 140) * 1024 * 1024);
  expect(memory.overBudget).toBe(true);
  expect(waitingFormsHaveCapacity(memory)).toBe(false);
});

test("waitingFormsOverBudget catches partial metrics that already exceed budget without false positives on unknown memory", () => {
  const partialOverBudget = measureWaitingFormMemory({
    recordedAt,
    tabs: [
      { tabId: "measured-a", processId: 1, backgroundThrottled: true },
      { tabId: "measured-b", processId: 2, backgroundThrottled: true },
      { tabId: "unmeasured-c", processId: 99, backgroundThrottled: true },
    ],
    processes: [
      { pid: 1, memory: { workingSetSize: 350 * 1024 } },
      { pid: 2, memory: { workingSetSize: 350 * 1024 } },
    ],
  });
  expect(partialOverBudget.measurementComplete).toBe(false);
  expect(partialOverBudget.overBudget).toBe(true);
  expect(waitingFormsOverBudget(partialOverBudget)).toBe(true);

  const unknownOnly = measureWaitingFormMemory({
    recordedAt,
    tabs: [{ tabId: "unmeasured", processId: 99, backgroundThrottled: true }],
    processes: [],
  });
  expect(unknownOnly.measurementComplete).toBe(false);
  expect(unknownOnly.overBudget).toBe(false);
  expect(waitingFormsOverBudget(unknownOnly)).toBe(false);

  const underBudget = measureWaitingFormMemory({
    recordedAt,
    tabs: [{ tabId: "small", processId: 1, backgroundThrottled: true }],
    processes: [{ pid: 1, memory: { workingSetSize: 200 * 1024 } }],
  });
  expect(waitingFormsOverBudget(underBudget)).toBe(false);
});
