import type {
  ApplicationDetails,
  ApplicationDocumentRevision,
} from "@nestor/contracts";
import type { IpcMain } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

const routeMocks = vi.hoisted(() => ({
  saveLetterEdit: vi.fn(),
  startJobFinderRuntime: vi.fn(() => Promise.resolve({})),
  noteExplicitUserStart: vi.fn(),
}));
vi.mock("electron", () => ({
  shell: {
    openExternal: vi.fn(),
    openPath: vi.fn(),
    showItemInFolder: vi.fn(),
  },
}));
vi.mock("../services/job-finder/application-store", () => ({
  getApplicationStore: () => ({}),
}));
vi.mock("../services/job-store", () => ({
  getJobStore: () => ({}),
}));
vi.mock("../services/send-guards", () => ({
  getSendGuards: () => ({}),
}));
vi.mock("../services/job-finder/test-api", () => ({
  isDesktopTestApiEnabled: () => false,
}));
vi.mock("../services/applications", () => ({
  getApplicationService: () =>
    Promise.resolve({
      saveLetterEdit: routeMocks.saveLetterEdit,
    }),
}));
vi.mock("../services/job-finder/runtime", () => ({
  startJobFinderRuntime: routeMocks.startJobFinderRuntime,
  noteExplicitUserStart: routeMocks.noteExplicitUserStart,
}));

import { pendingLetterEdit } from "./application-letter-edit";
import {
  executeApplicationStoreCommand,
  registerApplicationStoreRoutes,
} from "./application-store";

const ON_FORM = "Dear team,\n\nThe letter the run put on the form.\n\nSam";
const EDITED = "Dear team,\n\nThe letter Sam corrected.\n\nSam";

function details(
  overrides: Partial<ApplicationDetails["application"]> = {},
  extra: Partial<Pick<ApplicationDetails, "receipt" | "reviewCard">> = {},
): Pick<ApplicationDetails, "application" | "reviewCard" | "receipt"> {
  return {
    application: {
      id: 9,
      jobId: 42,
      mode: "confirm_before_submit",
      title: "Engineer",
      company: "Northfield",
      location: "Remote",
      state: "ready",
      attempt: 1,
      queuedAt: "2026-12-16T09:00:00.000Z",
      updatedAt: "2026-12-16T10:00:00.000Z",
      submittedAt: null,
      error: null,
      ...overrides,
    } as ApplicationDetails["application"],
    reviewCard: {
      letter: { text: ON_FORM, groundedIn: [] },
    } as unknown as ApplicationDetails["reviewCard"],
    receipt: null,
    ...extra,
  };
}

function approved(
  content: string,
  overrides: Partial<ApplicationDocumentRevision> = {},
): ApplicationDocumentRevision {
  return {
    kind: "cover_letter",
    content,
    status: "approved",
    approvedAt: "2026-12-16T11:00:00.000Z",
    ...overrides,
  } as ApplicationDocumentRevision;
}

describe("the letter the next fill or send will use", () => {
  it("is shown when it differs from what the run recorded on the form", () => {
    expect(pendingLetterEdit(details(), approved(EDITED))).toEqual({
      text: EDITED,
      savedAt: "2026-12-16T11:00:00.000Z",
    });
  });

  it("is shown when the form had no letter recorded yet", () => {
    expect(
      pendingLetterEdit(
        details({}, { reviewCard: null }),
        approved(EDITED),
      ),
    ).toMatchObject({ text: EDITED });
  });

  it("disappears once a run puts the same words on the form", () => {
    expect(pendingLetterEdit(details(), approved(`${ON_FORM}\n`))).toBeUndefined();
  });

  it("is never shown on a sent application, whatever was saved later", () => {
    expect(
      pendingLetterEdit(details({ state: "submitted" }), approved(EDITED)),
    ).toBeUndefined();
    expect(
      pendingLetterEdit(
        details({ state: "uncertain", submittedAt: "2026-12-16T12:00:00.000Z" }),
        approved(EDITED),
      ),
    ).toBeUndefined();
    expect(
      pendingLetterEdit(
        details({}, {
          receipt: { outcome: "submitted" } as ApplicationDetails["receipt"],
        }),
        approved(EDITED),
      ),
    ).toBeUndefined();
  });

  it("needs an approved letter", () => {
    expect(pendingLetterEdit(details(), null)).toBeUndefined();
    expect(
      pendingLetterEdit(details(), approved(EDITED, { approvedAt: null })),
    ).toBeUndefined();
  });
});

describe("save-application-letter IPC route", () => {
  beforeEach(() => {
    routeMocks.saveLetterEdit.mockReset();
    routeMocks.startJobFinderRuntime.mockClear();
    routeMocks.noteExplicitUserStart.mockClear();
  });

  it("registers job-finder:save-application-letter, starts runtime without explicit user start, and delegates to saveLetterEdit", async () => {
    const handlers = new Map<
      string,
      (_event: unknown, input: unknown) => Promise<unknown>
    >();
    const ipcMain = {
      handle: vi.fn(
        (
          channel: string,
          listener: (_event: unknown, input: unknown) => Promise<unknown>,
        ) => {
          handlers.set(channel, listener);
        },
      ),
    } as unknown as IpcMain;

    registerApplicationStoreRoutes(ipcMain);
    const handler = handlers.get("job-finder:save-application-letter");
    expect(handler).toBeTypeOf("function");

    routeMocks.saveLetterEdit.mockResolvedValueOnce({ saved: true });
    await expect(
      handler!({}, { id: 9, text: EDITED }),
    ).resolves.toEqual({ saved: true });

    expect(routeMocks.startJobFinderRuntime).toHaveBeenCalledTimes(1);
    expect(routeMocks.noteExplicitUserStart).not.toHaveBeenCalled();
    expect(routeMocks.saveLetterEdit).toHaveBeenCalledExactlyOnceWith(
      9,
      EDITED,
    );
  });

  it("returns refusal reasons and rejects invalid input payloads", async () => {
    routeMocks.saveLetterEdit.mockResolvedValueOnce({
      saved: false,
      reason:
        "This application was already sent, so its letter can no longer change.",
    });

    await expect(
      executeApplicationStoreCommand("save-application-letter", {
        id: 9,
        text: EDITED,
      }),
    ).resolves.toEqual({
      saved: false,
      reason:
        "This application was already sent, so its letter can no longer change.",
    });

    await expect(
      executeApplicationStoreCommand("save-application-letter", {
        id: "not-a-number",
        text: EDITED,
      }),
    ).rejects.toThrow();
    expect(routeMocks.saveLetterEdit).toHaveBeenCalledTimes(1);
  });
});

describe("save-application-letter input and result contract", () => {
  beforeEach(() => {
    routeMocks.saveLetterEdit.mockReset();
  });

  it("hands the service the trimmed words", async () => {
    routeMocks.saveLetterEdit.mockResolvedValueOnce({ saved: true });
    await expect(
      executeApplicationStoreCommand("save-application-letter", {
        id: 9,
        text: `  ${EDITED}\n`,
      }),
    ).resolves.toEqual({ saved: true });
    expect(routeMocks.saveLetterEdit).toHaveBeenCalledExactlyOnceWith(9, EDITED);
  });

  it.each([
    ["an empty letter", { id: 9, text: "   " }],
    ["a letter past 12,000 characters", { id: 9, text: "x".repeat(12_001) }],
    ["no application", { text: EDITED }],
    ["an unknown field", { id: 9, text: EDITED, send: true }],
  ])("rejects %s before reaching the service", async (_label, input) => {
    await expect(
      executeApplicationStoreCommand("save-application-letter", input),
    ).rejects.toThrow();
    expect(routeMocks.saveLetterEdit).not.toHaveBeenCalled();
  });

  it("never passes on a result outside the contract", async () => {
    routeMocks.saveLetterEdit.mockResolvedValueOnce({ saved: true, sent: true });
    await expect(
      executeApplicationStoreCommand("save-application-letter", {
        id: 9,
        text: EDITED,
      }),
    ).rejects.toThrow();
  });
});
