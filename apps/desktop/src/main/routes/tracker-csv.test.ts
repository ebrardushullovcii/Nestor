import type { SentApplication, TrackerRow } from "@nestor/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { trackerCsv } from "./tracker-csv";

const row: TrackerRow = {
  id: 1,
  title: "Frontend Engineer",
  company: "Dusk Acorn Collective",
  location: "Remote, Europe",
  status: "interview",
  lane: "sent",
  reason: "sent",
  live: false,
  statusAt: "2026-10-25T23:30:00.000Z",
  work: null,
  workError: null,
  appliedAt: "2026-10-25T08:00:00.000Z",
  nextAt: "2026-10-26T14:00:00.000Z",
  nextTitle: "Design systems interview",
  tags: [],
};

const sent: SentApplication = {
  jobId: 1,
  status: "rejected",
  furthestStep: "interview",
  record: {
    applicationId: 7,
    attempt: 2,
    sentAt: "2026-10-25T08:00:00.000Z",
    recordedAt: "2026-10-25T08:00:01.000Z",
    capture: "send",
    sentBy: "app",
    company: "Dusk Acorn Collective",
    title: "Frontend Engineer",
    listingUrl: "https://board.example.test/jobs/1",
    fit: {
      score: 82,
      short: "Strong React, light on design",
      summary:
        "Strong React background, with less design-system work than asked.",
      scoredAt: "2026-10-24T08:00:00.000Z",
      scorerVersion: 29,
    },
    postedAt: "2026-10-21T23:30:00.000Z",
    postingAgeDays: 3,
    foundOn: "board.example.test/jobs",
    sentTo: "jobs.example.test",
    resume: {
      level: "tailored",
      fileName: "resume-tailored.pdf",
      sha256: "a".repeat(64),
      basis: "send_ledger",
    },
  },
};

/** The columns before the send record's, which every row fills. */
const TRACKER_CELLS =
  'Dusk Acorn Collective,Frontend Engineer,"Remote, Europe",Interview,2026-10-26,2026-10-25,Design systems interview,2026-10-26 15:00 +01:00,';

describe("Applications CSV", () => {
  const zone = process.env.TZ;
  beforeEach(() => {
    process.env.TZ = "Europe/Berlin";
  });
  afterEach(() => {
    process.env.TZ = zone;
  });

  it("distinguishes the recording day from a known status day", () => {
    const [, recorded, known] = trackerCsv([
      { ...row, statusAtPrecision: "unknown" },
      { ...row, statusAtPrecision: "day" },
    ]).split("\r\n");
    expect(recorded).toContain(",Interview,Recorded 2026-10-26,");
    expect(known).toContain(",Interview,2026-10-26,");
  });

  it("says where an application that was not sent stands, in the row's own words", () => {
    const [, waiting, ended] = trackerCsv([
      { ...row, status: "applying", lane: "needs_you", reason: "question", live: true },
      { ...row, status: "not_sent", lane: "not_sent", reason: "failed" },
    ]).split("\r\n");
    expect(waiting).toContain(",Needs you,2026-10-26,");
    expect(ended).toContain(",Could not apply,2026-10-26,");
  });

  it("writes days and appointment times as the person sees them, with the offset", () => {
    const [, line] = trackerCsv([row]).split("\r\n");
    // 23:30 UTC is already the 26th in Berlin; 14:00 UTC is 15:00 there.
    expect(line!.startsWith(TRACKER_CELLS)).toBe(true);
  });

  it("adds how far each sent application got and what was true when it was sent", () => {
    const [header, line] = trackerCsv([row], new Map([[1, sent]])).split(
      "\r\n",
    );
    expect(header).toBe(
      "Company,Job,Location,Status,Status since,Applied,Next,Next on,Tags,Furthest step,Sent at,Sent by,Fit when sent,Fit reason when sent,Fit scorer version,Posted,Posting age when sent (days),Found on,Sent to,Resume level,Resume file,Resume SHA-256,Resume file known from,Send facts recorded",
    );
    // A rejection now, an interview at its furthest; the listing's day is the
    // 22nd in Berlin.
    expect(line).toBe(
      `${TRACKER_CELLS},Interview,2026-10-25 09:00 +01:00,Nestor,82,"Strong React, light on design",29,2026-10-22,3,board.example.test/jobs,jobs.example.test,Tailored,resume-tailored.pdf,${"a".repeat(64)},The send itself,At send`,
    );
  });

  it("leaves a fact that was not recorded blank, and every send column for one never sent", () => {
    const unknown: SentApplication = {
      ...sent,
      furthestStep: "applied",
      record: {
        ...sent.record,
        capture: "backfill",
        sentBy: null,
        fit: null,
        postedAt: null,
        postingAgeDays: null,
        sentTo: null,
        resume: null,
      },
    };
    const [, backfilled, unsent] = trackerCsv(
      [row, { ...row, id: 2 }],
      new Map([[1, unknown]]),
    ).split("\r\n");
    expect(backfilled).toBe(
      `${TRACKER_CELLS},Applied,2026-10-25 09:00 +01:00,,,,,,,board.example.test/jobs,,,,,,Later`,
    );
    expect(unsent).toBe(`${TRACKER_CELLS},,,,,,,,,,,,,,,`);
  });
});
