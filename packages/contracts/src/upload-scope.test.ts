import { describe, expect, it } from "vitest";
import {
  APPLICATION_TRAILING_STEP_SEGMENTS,
  normalizedPostingScopeSegments,
  postingScopesOverlap,
} from "./upload-scope";

describe("upload-scope", () => {
  it("strips expanded trailing multi-step application segments while preserving posting identity", () => {
    for (const segment of [
      "profile",
      "experience",
      "questions",
      "screening",
      "preview",
      "summary",
      "review",
      "attachments",
      "disclosures",
      "apply-manually",
      "submit-profile",
    ]) {
      expect(APPLICATION_TRAILING_STEP_SEGMENTS.has(segment)).toBe(true);
      expect(normalizedPostingScopeSegments(`/acme/job-42/${segment}`)).toEqual(
        ["acme", "job-42"],
      );
    }
    expect(
      normalizedPostingScopeSegments("/acme/job-42/apply/profile/preview"),
    ).toEqual(["acme", "job-42"]);
    // Keeps at least the leading segment for single-segment routes.
    expect(normalizedPostingScopeSegments("/apply")).toEqual(["apply"]);
  });

  it("matches overlapping posting scopes across multi-step routes and isolates sibling postings", () => {
    expect(
      postingScopesOverlap(
        "https://ats.example.test/acme/job-42/profile",
        "https://ats.example.test/acme/job-42/preview",
      ),
    ).toBe(true);
    expect(
      postingScopesOverlap(
        "https://ats.example.test/acme/job-42/experience",
        "https://ats.example.test/acme/job-42/summary",
      ),
    ).toBe(true);
    expect(
      postingScopesOverlap(
        "https://ats.example.test/acme/job-42/questions",
        "https://ats.example.test/acme/job-99/preview",
      ),
    ).toBe(false);
    expect(
      postingScopesOverlap(
        "https://ats.example.test/acme/job-42/profile",
        "https://other.example.test/acme/job-42/profile",
      ),
    ).toBe(false);
    // Undefined URLs or root paths remain open/matching; invalid or non-HTTP(S) schemes return false.
    expect(
      postingScopesOverlap(undefined, "https://ats.example.test/a/b"),
    ).toBe(true);
    expect(
      postingScopesOverlap("https://ats.example.test/a/b", undefined),
    ).toBe(true);
    expect(
      postingScopesOverlap(
        "https://ats.example.test/",
        "https://ats.example.test/acme/job-42/apply",
      ),
    ).toBe(true);
    expect(
      postingScopesOverlap("not-a-url", "https://ats.example.test/a"),
    ).toBe(false);
    expect(postingScopesOverlap("file:///a/b", "file:///a/b/apply")).toBe(
      false,
    );
    // Single-segment isolation, trailing slashes, and mixed casing.
    expect(
      postingScopesOverlap(
        "https://ats.example.test/acme/apply/",
        "https://ats.example.test/acme/job-42/apply",
      ),
    ).toBe(false);
    expect(
      postingScopesOverlap(
        "https://ats.example.test/Jobs/Apply/",
        "https://ats.example.test/jobs/profile",
      ),
    ).toBe(true);
  });
});
