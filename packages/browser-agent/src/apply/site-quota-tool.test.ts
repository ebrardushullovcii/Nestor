import { describe, expect, it } from "vitest";
import { getApplyToolDefinitions, parseApplyProposal } from "./apply-tools";
import { sanitizeSiteQuotaReached } from "./post-verification-attachments";

describe("siteQuotaReached tool contract", () => {
  it("advertises platform/employer/unknown scope, employer, resetKind, resetAt, and >336h cooldownHours", () => {
    const finishTool = getApplyToolDefinitions().find(
      (def) => def.function.name === "finish",
    );
    const props = (
      finishTool?.function.parameters as {
        properties?: Record<
          string,
          { properties?: Record<string, unknown>; required?: string[] }
        >;
      }
    )?.properties?.siteQuotaReached;
    expect(props?.required).toEqual(["origin", "quote", "scope", "resetKind"]);
    expect(props?.properties?.scope).toMatchObject({
      enum: ["platform", "employer", "unknown"],
    });
    expect(props?.properties?.resetKind).toMatchObject({
      enum: ["observed_reset", "rolling_window", "unknown"],
    });
    expect(props?.properties?.cooldownHours).toMatchObject({
      minimum: 1,
      maximum: 87600,
    });
  });

  it("parses employer-scoped 90-day rolling windows and explicit observed resets, and rejects resetAt on rolling/unknown limits", () => {
    const employer90d = parseApplyProposal(
      "finish",
      JSON.stringify({
        outcome: "declined",
        reason: "Alpha Corp limit reached",
        siteQuotaReached: {
          origin: "https://ats.example.test",
          quote: "Alpha Corp allows 2 applications in 90 days.",
          scope: "employer",
          employer: "Alpha Corp",
          resetKind: "rolling_window",
          cooldownHours: 2160,
          resetHint: "2 applications in 90 days",
        },
      }),
    );
    expect(employer90d.ok).toBe(true);
    if (employer90d.ok && employer90d.proposal.tool === "finish") {
      expect(employer90d.proposal.siteQuotaReached).toMatchObject({
        scope: "employer",
        employer: "Alpha Corp",
        resetKind: "rolling_window",
        cooldownHours: 2160,
      });
    }

    const explicitReset = parseApplyProposal(
      "finish",
      JSON.stringify({
        outcome: "declined",
        reason: "Platform weekly cap",
        siteQuotaReached: {
          origin: "https://board.example.test",
          quote: "Resets Monday Dec 21, 2026 at 00:00 UTC.",
          scope: "platform",
          resetKind: "observed_reset",
          resetAt: "2026-12-21T00:00:00Z",
          resetHint: "Resets Monday Dec 21, 2026 at 00:00 UTC",
        },
      }),
    );
    expect(explicitReset.ok).toBe(true);

    const rollingWithFabricatedResetAt = parseApplyProposal(
      "finish",
      JSON.stringify({
        outcome: "declined",
        reason: "Rolling limit",
        siteQuotaReached: {
          origin: "https://board.example.test",
          quote: "10 applications per week.",
          scope: "platform",
          resetKind: "rolling_window",
          resetAt: "2026-12-20T00:00:00Z",
          cooldownHours: 168,
        },
      }),
    );
    expect(rollingWithFabricatedResetAt.ok).toBe(false);

    const unknownWithResetAt = parseApplyProposal(
      "finish",
      JSON.stringify({
        outcome: "declined",
        reason: "Unknown reset",
        siteQuotaReached: {
          origin: "https://board.example.test",
          quote: "Application limit reached.",
          scope: "unknown",
          resetKind: "unknown",
          resetAt: "2026-12-20T00:00:00Z",
        },
      }),
    );
    expect(unknownWithResetAt.ok).toBe(false);
  });

  it("sanitizes employer, quote, and resetHint without dropping structured scope/reset fields", () => {
    const sanitized = sanitizeSiteQuotaReached({
      quota: {
        origin: "https://ats.example.test/alpha/jobs/1",
        quote: "Alpha Corp limit: 2 in 90 days",
        scope: "employer",
        employer: "Alpha Corp",
        resetKind: "rolling_window",
        cooldownHours: 2160,
        resetHint: "2 applications in 90 days",
      },
      primaryOrigin: "https://ats.example.test",
      startingUrl: "https://ats.example.test/alpha/jobs/1",
      sanitizeText: (s) => s.trim(),
    });
    expect(sanitized).toMatchObject({
      origin: "https://ats.example.test",
      scope: "employer",
      employer: "Alpha Corp",
      resetKind: "rolling_window",
      cooldownHours: 2160,
    });
  });
});
