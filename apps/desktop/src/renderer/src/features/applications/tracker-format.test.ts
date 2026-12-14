import { AI_ACCESS_MESSAGES, APPLICATION_NOT_SENT_BY_PERSON } from "@nestor/contracts";
import { describe, expect, it } from "vitest";

import { getAttemptLabel } from "@renderer/features/job-finder/lib/job-finder-utils";
import {
  affectsTracker,
  describeDue,
  describeDueTime,
  describeNext,
  describeSince,
  describeStatus,
  MODEL_WAIT_WORDS,
  WORK_HINT,
} from "./tracker-format";
import { formatDate, formatTime } from "@renderer/features/job-finder/lib/format-date";
import { toLocalInput } from "./application-detail";

it("labels only an unknown status date as recorded", () => {
  const row = { status: "rejected", work: null, statusAt: "2026-12-13T12:00:00.000Z" } as const;
  const day = formatDate(row.statusAt);
  expect(describeSince({ ...row, statusAtPrecision: "unknown" })).toBe(`Recorded ${day}`);
  expect(describeSince({ ...row, statusAtPrecision: "day" })).toBe(`Since ${day}`);
  expect(describeSince(row)).toBe(`Since ${day}`);
});

it("refreshes delivery changes immediately while coalescing routine Apply progress", () => {
  const change = { ids: [9], stages: [], searchId: null };
  expect(affectsTracker({ ...change, cause: "application_progress" })).toBe(true);
  expect(affectsTracker({ ...change, cause: "application" })).toBe(true);
  expect(affectsTracker({ ...change, cause: "application", deliveryChanged: true })).toBe("immediate");
});

describe("tracker-format blocked handoff copy", () => {
  it("explains that a blocked application is waiting in Needs you with the link and resume file", () => {
    expect(WORK_HINT.blocked).toContain("Needs you");
    expect(WORK_HINT.blocked).toMatch(/application link/i);
    expect(WORK_HINT.blocked).toMatch(/resume file/i);
    expect(WORK_HINT.blocked).toMatch(/finish in your browser/i);
  });

  it("keeps the Blocked badge label and date line while pointing the next step at Needs you", () => {
    expect(describeStatus({ status: "applying", work: "blocked" })).toEqual({
      label: "Blocked",
      tone: "warning",
    });
    expect(
      describeSince({
        status: "applying",
        work: "blocked",
        statusAt: "2026-11-02T10:00:00.000Z",
      }),
    ).toMatch(/^Blocked /u);
    expect(
      describeNext({
        status: "applying",
        work: "blocked",
        nextAt: null,
        nextTitle: null,
      }),
    ).toEqual({
      text: "Finish in your browser from Needs you",
      act: true,
    });
  });
});

describe("tracker-format unified declined application state", () => {
  it.each([
    "The model finished without sending: Jane requires Canadian residence.",
    "Did not apply: employer requires on-site presence in Berlin.",
  ])(
    "renders legacy ready rows with declined error (%s) as Stopped across status, date, next step, and attempt label",
    (workError) => {
      expect(
        describeStatus({ status: "applying", work: "ready", workError }),
      ).toEqual({
        label: "Stopped",
        tone: "muted",
      });
      expect(
        describeSince({
          status: "applying",
          work: "ready",
          workError,
          statusAt: "2026-12-01T10:00:00.000Z",
        }),
      ).toMatch(/^Stopped /u);
      expect(
        describeNext({
          status: "applying",
          work: "ready",
          workError,
          nextAt: null,
          nextTitle: null,
        }),
      ).toEqual({
        text: "Review details",
        act: true,
      });
      expect(getAttemptLabel("ready", workError)).toBe("Stopped");
    },
  );

  it("keeps genuinely filled ready rows as Ready to send", () => {
    const waitingReason =
      "Send for me filled this form but could not confirm it was ready to send, so it waits for you. Review it and press Send.";
    for (const workError of [null, waitingReason]) {
      expect(
        describeStatus({ status: "applying", work: "ready", workError }),
      ).toEqual({
        label: "Ready to send",
        tone: "warning",
      });
      expect(
        describeSince({
          status: "applying",
          work: "ready",
          workError,
          statusAt: "2026-12-01T10:00:00.000Z",
        }),
      ).toMatch(/^Applying since /u);
      expect(
        describeNext({
          status: "applying",
          work: "ready",
          workError,
          nextAt: null,
          nextTitle: null,
        }),
      ).toEqual({
        text: "Review it and send",
        act: true,
      });
      expect(getAttemptLabel("ready", workError)).toBe("Ready to send");
    }
  });

  it("distinguishes a correction and an AI account pause from an ordinary failed attempt", () => {
    for (const work of ["stopped", "failed"] as const) {
      const corrected = {
        status: "not_sent",
        work,
        workError: APPLICATION_NOT_SENT_BY_PERSON,
      } as const;
      expect(describeStatus(corrected)).toEqual({ label: "Not sent", tone: "neutral" });
    }
    expect(getAttemptLabel("failed", APPLICATION_NOT_SENT_BY_PERSON)).toBe("Not sent");
    const waiting = {
      status: "applying",
      work: "failed",
      workError: AI_ACCESS_MESSAGES.authentication,
    } as const;
    expect(describeStatus(waiting)).toEqual({
      label: "Waiting for AI access",
      tone: "warning",
    });
    expect(getAttemptLabel("failed", waiting.workError)).toBe("Waiting for AI access");
    expect(describeNext({ ...waiting, nextAt: null, nextTitle: null })).toEqual({
      text: "Check AI account",
      act: true,
    });
  });

  it("dates a send by the original attempt when it was reopened or corrected days later", () => {
    const dates = {
      attemptedAt: "2026-12-05T12:00:00.000Z",
      statusAt: "2026-12-13T12:00:00.000Z",
    };
    expect(describeSince({ ...dates, status: "applying", work: "uncertain" })).toBe("Tried Dec 5");
    expect(describeSince({
      ...dates, status: "not_sent", work: "stopped", workError: APPLICATION_NOT_SENT_BY_PERSON,
    })).toBe("Tried Dec 5");
    expect(describeSince({
      statusAt: dates.statusAt, status: "not_sent", work: "stopped", workError: APPLICATION_NOT_SENT_BY_PERSON,
    })).toBe("Marked not sent Dec 13");
    expect(describeSince({
      ...dates, status: "not_sent", work: "failed", workError: APPLICATION_NOT_SENT_BY_PERSON,
    })).toBe("Tried Dec 5");
    expect(describeSince({ status: "applying", work: "uncertain", statusAt: dates.statusAt })).toBe("Since Dec 13");
  });

  it("formats persisted not_sent tracker rows truthfully", () => {
    expect(
      describeStatus({ status: "not_sent", work: "failed", checkedNotSent: true }),
    ).toEqual({ label: "Not sent", tone: "warning" });
    expect(
      describeStatus({
        status: "not_sent",
        work: "failed",
        workError: "Page did not load",
      }),
    ).toEqual({
      label: "Could not apply",
      tone: "critical",
    });
    expect(
      describeSince({
        status: "not_sent",
        work: "failed",
        workError: "Page did not load",
        statusAt: "2026-12-01T10:00:00.000Z",
      }),
    ).toMatch(/^Tried /u);
    expect(
      describeNext({
        status: "not_sent",
        work: "failed",
        workError: "Page did not load",
        nextAt: null,
        nextTitle: null,
      }),
    ).toEqual({
      text: "Review details",
      act: true,
    });
    expect(describeStatus({ status: "not_sent", work: null })).toEqual({
      label: "Not sent",
      tone: "warning",
    });
    expect(
      describeNext({
        status: "not_sent",
        work: null,
        nextAt: null,
        nextTitle: null,
      }),
    ).toBeNull();
  });
});

describe("tracker-format follow-up dates", () => {
  // Local wall-clock times, so these hold in every time zone.
  const at = (day: number, hour: number, minute = 0) =>
    new Date(2026, 11, day, hour, minute).getTime();
  const iso = (ms: number) => new Date(ms).toISOString();

  it("counts calendar days, not 24-hour spans", () => {
    const lateEvening = at(13, 23);
    // Ten hours away but tomorrow morning: rounding said "Today".
    expect(describeDue(iso(at(14, 9)), lateEvening)).toBe("Tomorrow");
    expect(describeDue(iso(at(13, 23, 30)), lateEvening)).toBe("Today");
    const morning = at(13, 8);
    // 38 hours away is still tomorrow: rounding said "In 2 days".
    expect(describeDue(iso(at(14, 22)), morning)).toBe("Tomorrow");
    expect(describeDue(iso(at(16, 7)), morning)).toBe("In 3 days");
  });

  it("says due now only for today, and names the day of an older open one", () => {
    const now = at(13, 12);
    expect(describeDue(iso(at(13, 9)), now)).toBe("Due now");
    expect(describeDue(iso(at(13, 0, 0)), now)).toBe("Due now");
    expect(describeDue(iso(at(12, 23, 59)), now)).toMatch(/^Due (?!now)/u);
    expect(describeDue(iso(at(1, 9)), now)).toMatch(/^Due Dec 1/u);
    expect(describeDue("not a date", now)).toBe("");
  });

  it("keeps the time under the same word Applications uses, so Home reads the same", () => {
    const now = at(13, 12);
    const time = (h: number, m = 0) => formatTime(at(13, h, m));
    // Later today and tomorrow: the word names the day, so only the time.
    expect(describeDue(iso(at(13, 22, 36)), now)).toBe("Today");
    expect(describeDueTime(iso(at(13, 22, 36)), now)).toBe(
      time(22, 36),
    );
    expect(describeDue(iso(at(14, 10)), now)).toBe("Tomorrow");
    expect(describeDueTime(iso(at(14, 10)), now)).toBe(
      time(10),
    );
    // Further out the date joins the time.
    expect(describeDue(iso(at(16, 14, 30)), now)).toBe("In 3 days");
    expect(describeDueTime(iso(at(16, 14, 30)), now)).toMatch(/^Dec 16, /u);
    // Overdue keeps its time under "Due now" or "Due Dec 7".
    expect(describeDue(iso(at(7, 9)), now)).toBe("Due Dec 7");
    expect(describeDueTime(iso(at(7, 9)), now)).toBe(
      time(9),
    );
    expect(describeDueTime(null, now)).toBe("");
    expect(describeDueTime("not a date", now)).toBe("");
  });

  it("turns a quiet Applied row into the person's step, but not one with a reminder set", () => {
    const now = at(13, 12);
    const quiet = {
      status: "applied" as const,
      work: null,
      nextAt: null,
      nextTitle: null,
      statusAt: iso(now - 20 * 86_400_000),
    };
    expect(describeNext(quiet, now)).toEqual({
      text: "No news for 20 days",
      act: true,
    });
    expect(
      describeNext({ ...quiet, statusAt: iso(now - 3 * 86_400_000) }, now),
    ).toEqual({ text: "Waiting for a reply", act: false });
    expect(
      describeNext(
        { ...quiet, nextAt: iso(at(15, 9)), nextTitle: "Chase" },
        now,
      ),
    ).toEqual({ text: "In 2 days: Chase", act: true });
    expect(describeNext({ ...quiet, archivedAt: iso(now) }, now)?.text).toBe(
      "Waiting for a reply",
    );
  });

  it("round-trips a stored time through the edit field in local time", () => {
    const stored = iso(at(14, 9, 30));
    expect(toLocalInput(stored)).toBe("2026-12-14T09:30");
    expect(new Date(toLocalInput(stored)).toISOString()).toBe(stored);
    expect(toLocalInput(null)).toBe("");
  });
});

describe("tracker-format AI request wait", () => {
  it.each(["waiting", "reconnecting"] as const)(
    "keeps the next step accurate while %s",
    (modelWait) => {
      const row = {
        status: "applying",
        work: "running",
        nextAt: null,
        nextTitle: null,
        modelWait,
      } as const;
      expect(describeNext(row)).toEqual({
        text: "Apply continues when AI responds",
        act: false,
      });
      expect(describeNext({ ...row, work: "submitting" })?.text).not.toContain("AI responds");
    },
  );

  it("names the wait only while Apply fills in the form", () => {
    expect(
      describeStatus({
        status: "applying",
        work: "running",
        modelWait: "waiting",
      }),
    ).toEqual({ label: "Waiting for AI", tone: "active" });
    expect(
      describeStatus({
        status: "applying",
        work: "running",
        modelWait: "reconnecting",
      }),
    ).toEqual({ label: "Reconnecting to AI", tone: "active" });
    expect(describeStatus({ status: "applying", work: "running" }).label).toBe(
      "Filling in the form",
    );
    expect(
      describeStatus({
        status: "applying",
        work: "submitting",
        modelWait: "reconnecting",
      }).label,
    ).toBe("Sending");
    expect(
      describeStatus({
        status: "applying",
        work: "uncertain",
        receiptCheckPending: true,
        modelWait: "waiting",
      }).label,
    ).toBe("Receipt check");
    expect(MODEL_WAIT_WORDS.reconnecting.hint).toBe(
      "An AI request failed. Apply is reconnecting to the AI provider.",
    );
    const now = Date.parse("2026-12-14T11:15:00.000Z");
    const scheduled = "2026-12-14T11:20:00.000Z";
    const scheduledNext = describeNext(
      {
        status: "applying",
        work: "uncertain",
        nextAt: null,
        nextTitle: null,
        receiptCheckPending: true,
        receiptCheckAt: scheduled,
      },
      now,
    );
    expect(scheduledNext?.act).toBe(false);
    expect(scheduledNext?.text).toMatch(/^Checks delivery after /u);
    expect(
      describeNext(
        {
          status: "applying",
          work: "uncertain",
          nextAt: null,
          nextTitle: null,
          receiptCheckPending: true,
          receiptCheckAt: "2026-12-14T11:10:00.000Z",
        },
        now,
      ),
    ).toEqual({
      text: "Nestor checks delivery automatically",
      act: false,
    });
  });
});
