import { describe, expect, it } from "vitest";
import {
  employerApplyTarget,
  isSpecificApplyUrl,
  normalizeUrl,
  offBoardPortalPostingKey,
} from "./found-jobs";

describe("offBoardPortalPostingKey and portal campaign URLs", () => {
  const listingA = "https://board-a.test/jobs/role-1";
  const listingB = "https://board-b.test/jobs/role-2";

  it("returns null for bare utm_campaign and bare campaign on a generic off-board portal", () => {
    const bareUtm =
      "https://careers.co/apply?utm_source=board_a&utm_campaign=senior_fullstack";
    const bareCampaign = "https://careers.co/apply?campaign=senior_fullstack";

    expect(offBoardPortalPostingKey(listingA, bareUtm)).toBeNull();
    expect(isSpecificApplyUrl(bareUtm)).toBe(false);
    expect(employerApplyTarget(listingA, bareUtm)).toBeNull();

    expect(offBoardPortalPostingKey(listingA, bareCampaign)).toBeNull();
    expect(isSpecificApplyUrl(bareCampaign)).toBe(false);
    expect(employerApplyTarget(listingA, bareCampaign)).toBeNull();

    // Shared URL normalization must preserve distinct ?campaign= values on listing URLs.
    expect(normalizeUrl("https://board.test/jobs?campaign=req42")).not.toBe(
      normalizeUrl("https://board.test/jobs?campaign=req43"),
    );
  });

  it("ignores generic placeholder values in posting params", () => {
    expect(
      offBoardPortalPostingKey(
        listingA,
        "https://careers.co/apply?role=general&utm_campaign=spring",
      ),
    ).toBeNull();
    expect(
      offBoardPortalPostingKey(listingA, "https://careers.co/apply?job=apply"),
    ).toBeNull();
  });

  it("extracts matching keys for explicit posting identifier params regardless of marketing params", () => {
    const keyA = offBoardPortalPostingKey(
      listingA,
      "https://careers.co/apply?utm_source=board_a&utm_campaign=q4&role=senior_fullstack",
    );
    const keyB = offBoardPortalPostingKey(
      listingB,
      "https://careers.co/apply?utm_source=board_b&utm_campaign=spring&role=senior_fullstack",
    );
    expect(keyA).not.toBeNull();
    expect(keyA).toBe(keyB);

    const jobIdA = offBoardPortalPostingKey(
      listingA,
      "https://careers.co/apply?job_id=42&utm_campaign=alpha",
    );
    const jobIdB = offBoardPortalPostingKey(
      listingB,
      "https://careers.co/apply?job_id=42&campaign=beta",
    );
    expect(jobIdA).not.toBeNull();
    expect(jobIdA).toBe(jobIdB);

    expect(
      offBoardPortalPostingKey(
        listingA,
        "https://careers.co/apply?opening=eng-payments",
      ),
    ).toBe(
      offBoardPortalPostingKey(
        listingB,
        "https://careers.co/apply?opening=eng-payments&utm_campaign=other",
      ),
    );
  });

  it("extracts matching keys when corroborating path or SPA hash posting IDs are present alongside utm_campaign", () => {
    const hashA = offBoardPortalPostingKey(
      listingA,
      "https://careers.co/apply?utm_campaign=q4#/jobs/req-4201",
    );
    const hashB = offBoardPortalPostingKey(
      listingB,
      "https://careers.co/apply?utm_campaign=spring#/jobs/req-4201",
    );
    expect(hashA).not.toBeNull();
    expect(hashA).toBe(hashB);

    const pathA = offBoardPortalPostingKey(
      listingA,
      "https://careers.co/jobs/req-4201/apply?utm_campaign=q4",
    );
    const pathB = offBoardPortalPostingKey(
      listingB,
      "https://careers.co/jobs/req-4201?utm_campaign=spring",
    );
    expect(pathA).not.toBeNull();
    expect(pathA).toBe(pathB);
  });
});
