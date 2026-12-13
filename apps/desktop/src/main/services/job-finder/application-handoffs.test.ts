import { expect, test, vi } from "vitest";
import {
  DEFAULT_APPLICATION_APPLY_MODE,
  NeedsYouTaskSchema,
  type ApplicationRow,
} from "@nestor/contracts";
import { createApplicationHandoffs } from "./application-handoffs";

test.each(["captcha", "mfa", "sign_in", "other"])(
  "a retained form and a reopened %s at the same employer each keep their own tab until continuation",
  async (kind) => {
    const browser = {
      retainedApplicationTab: vi.fn(() => "form"),
      setApplicationHandoff: vi.fn(),
      reopenParkedTab: vi.fn((_url: string, id: string | null) => id ?? "new"),
      closeParkedTab: vi.fn(),
      claimApplicationHandoff: vi.fn(() => Promise.resolve(true)),
    };
    const now = new Date().toISOString();
    const rows: ApplicationRow[] = [1, 2].map((id) => ({
      id,
      jobId: id,
      title: "Role " + id,
      company: "Example",
      location: "",
      attempt: 1,
      state: "needs_you",
      mode: DEFAULT_APPLICATION_APPLY_MODE,
      queuedAt: now,
      updatedAt: now,
      submittedAt: null,
      error: null,
    }));
    const url = "https://example.test/apply";
    const tasks = rows.map((row) =>
      NeedsYouTaskSchema.parse({
        id: row.id + 10,
        kind,
        key: kind,
        scope: {},
        prompt: "Complete verification",
        input: "text",
        options: [],
        openedAt: now,
        // The second task has only the recorded last visit after a restart.
        ...(row.id === 1 ? { pageUrl: url } : {}),
      }),
    );
    const { present, reconcile, claimReopened } = createApplicationHandoffs(
      browser,
      {
        getApplication: (id) => rows.find((row) => row.id === id) ?? null,
        needsYou: { accessForApplication: (id) => [tasks[id - 1]!] },
      },
    );
    present({
      application: rows[0]!,
      task: tasks[0]!,
      pageKey: "application_1_attempt_1",
    });
    expect(browser.retainedApplicationTab).toHaveBeenCalledExactlyOnceWith(
      "application_1_attempt_1",
    );
    expect(browser.setApplicationHandoff).toHaveBeenCalledExactlyOnceWith(
      "form",
      expect.objectContaining({
        title: "Role 1 · Example",
        handoff: { id: 11, source: false, applicationId: 1 },
      }),
    );
    const lost = {
      application: rows[1]!,
      task: tasks[1]!,
      pageKey: "application_2_attempt_1",
      reopenUrl: url,
    };
    present(lost);
    present(lost);
    expect(browser.reopenParkedTab).toHaveBeenCalledWith(
      url,
      "application-handoff-12-2",
      expect.objectContaining({
        handoff: { id: 12, source: false, applicationId: 2 },
      }),
    );
    rows[0]!.attempt++;
    reconcile();
    expect(browser.setApplicationHandoff).toHaveBeenLastCalledWith(
      "form",
      null,
    );
    expect(browser.closeParkedTab).not.toHaveBeenCalled();
    rows[1]!.state = "running";
    rows[1]!.attempt++;
    reconcile();
    expect(browser.closeParkedTab).not.toHaveBeenCalled();
    expect(await claimReopened(rows[1]!, 11, "application_2_attempt_2")).toBe(
      false,
    );
    expect(await claimReopened(rows[1]!, 12, "application_2_attempt_2")).toBe(
      true,
    );
    expect(browser.claimApplicationHandoff).toHaveBeenCalledExactlyOnceWith(
      "application-handoff-12-2",
      12,
      "application_2_attempt_2",
    );
    expect(await claimReopened(rows[1]!, 12, "application_2_attempt_2")).toBe(
      false,
    );
  },
);
