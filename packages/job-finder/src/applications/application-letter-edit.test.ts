import {
  JobDetailSchema,
  type ApplicationRow,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { describe, expect, test, vi } from "vitest";

import { createSeed } from "../test-fixtures";
import { saveApplicationLetterEdit } from "./application-letter-edit";

/**
 * A correction the person makes to an unsent letter becomes the job's approved
 * letter, the one the next fill or send reads back. Nothing is sent, and a
 * sent application's letter never changes afterwards.
 */

const seed = createSeed();
const posting = seed.savedJobs[0]!;
const job = JobDetailSchema.parse({
  ...posting,
  id: 42,
  url: posting.canonicalUrl,
  applyUrl: null,
  workModes: posting.workMode,
  stage: "shortlisted",
  stageChangedAt: posting.discoveredAt,
  stageNote: null,
  fitScore: null,
  fitSummary: null,
  searchId: null,
  sourceLabel: "Employer",
  sourceCount: 1,
  seenAt: posting.discoveredAt,
  foundAt: posting.discoveredAt,
  seniority: null,
  employmentType: null,
  salary: null,
  facts: {},
  fit: null,
  sightings: [],
});

function row(overrides: Partial<ApplicationRow> = {}): ApplicationRow {
  return {
    id: 9,
    jobId: 42,
    mode: "confirm_before_submit",
    title: job.title,
    company: job.company,
    location: job.location,
    state: "ready",
    attempt: 3,
    queuedAt: "2026-12-16T09:00:00.000Z",
    updatedAt: "2026-12-16T10:00:00.000Z",
    submittedAt: null,
    error: null,
    ...overrides,
  } as ApplicationRow;
}

function run(
  overrides: Partial<Parameters<typeof saveApplicationLetterEdit>[0]> = {},
) {
  const save = vi.fn(() => Promise.resolve({} as never));
  return {
    save,
    result: saveApplicationLetterEdit({
      row: row(),
      job,
      receipt: null,
      text: "  Dear team,\n\nMy own words.\n\nSam  ",
      save,
      ...overrides,
    }),
  };
}

describe("saving the person's letter for an unsent application", () => {
  test("stores the trimmed words as this job's approved letter, keyed the way Apply reads it back", async () => {
    const { save, result } = run();
    expect(await result).toEqual({ saved: true });
    expect(save).toHaveBeenCalledTimes(1);
    const [input] = save.mock.calls[0] as unknown as [
      Parameters<NonNullable<Parameters<typeof saveApplicationLetterEdit>[0]["save"]>>[0],
    ];
    expect(input.text).toBe("Dear team,\n\nMy own words.\n\nSam");
    // Apply reads getApprovedText(job.id as text, "application_<id>").
    expect(input.job.id).toBe("42");
    expect(input.applicationRecord).toEqual({
      id: "application_9",
      jobId: "42",
    });
    expect(input).not.toHaveProperty("profile");
  });

  test.each([
    ["the row is submitted", { row: row({ state: "submitted" }) }],
    [
      "the row has a send time",
      { row: row({ state: "uncertain", submittedAt: "2026-12-16T11:00:00.000Z" }) },
    ],
    [
      "the ledger confirmed the send",
      { receipt: { outcome: "submitted" } as SubmissionOutcomeRecord },
    ],
  ])("refuses once %s", async (_label, overrides) => {
    const { save, result } = run(overrides);
    expect(await result).toMatchObject({
      saved: false,
      reason: expect.stringMatching(/already sent/u) as unknown,
    });
    expect(save).not.toHaveBeenCalled();
  });

  test.each(["running", "submitting"] as const)(
    "waits while Apply is %s, since that run already read its letter",
    async (state) => {
      const { save, result } = run({ row: row({ state }) });
      expect(await result).toMatchObject({ saved: false });
      expect(save).not.toHaveBeenCalled();
    },
  );

  test("a missing application or job, empty text or no letter storage saves nothing", async () => {
    expect(await run({ row: null }).result).toMatchObject({ saved: false });
    expect(await run({ job: null }).result).toMatchObject({ saved: false });
    expect(await run({ text: "   " }).result).toMatchObject({ saved: false });
    expect(await run({ save: undefined }).result).toMatchObject({
      saved: false,
    });
  });

  test("a stopped, failed or waiting draft can still be corrected", async () => {
    for (const state of ["stopped", "failed", "needs_you", "uncertain"] as const) {
      expect(await run({ row: row({ state }) }).result).toEqual({ saved: true });
    }
  });
});

test("a refused save comes back as the reason, never as a thrown error", async () => {
  const refusal = Object.assign(
    new Error("The approved document could not be added to candidate assets."),
    { name: "ApplicationDocumentLibraryError" },
  );
  expect(
    await run({ save: vi.fn(() => Promise.reject(refusal)) }).result,
  ).toEqual({ saved: false, reason: refusal.message });
  expect(
    await run({
      save: vi.fn(() => Promise.reject(new Error("EACCES: /private/path"))),
    }).result,
  ).toEqual({ saved: false, reason: "The letter wasn’t saved. Try again." });
});
