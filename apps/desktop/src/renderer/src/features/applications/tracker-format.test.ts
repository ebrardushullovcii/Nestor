import { describe, expect, it } from "vitest";

import { getAttemptLabel } from "@renderer/features/job-finder/lib/job-finder-utils";
import {
  describeNext,
  describeSince,
  describeStatus,
  WORK_HINT,
} from "./tracker-format";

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
        text: "Stopped before sending",
        act: false,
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

  it("formats persisted not_sent tracker rows truthfully", () => {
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
      text: "Try again or apply by hand",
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
