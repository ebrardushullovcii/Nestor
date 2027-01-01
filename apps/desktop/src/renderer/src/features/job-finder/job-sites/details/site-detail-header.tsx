import { siteDay, siteDateTime } from "./site-date";
import type { BadgeTone } from "../../shared/job-finder-types";
import type { JobSite } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";

import { HintTip } from "@renderer/components/ui/tooltip";

import { openUrlInJobFinderBrowser } from "../../shared/navigation/open-outside-links";
import { ActionMenu, type MenuAction } from "../../shared/tools/action-menu";
import { SiteStatusMark } from "./site-status-mark";

/**
 * Concise Site Check verification badge shared by the Job sites list row and
 * the above-the-fold detail header so verified sites stand out from unchecked
 * Healthy sites.
 *
 * A green "Verified" next to "Failed" read as a contradiction: the guidance
 * was verified once, but the site's latest search did not work. When the
 * site's health says it is failing, blocked or signed out, the badge only
 * says the guidance is saved, in a neutral tone, and the health line beside
 * it carries the problem.
 */
export function describeSiteVerification(
  site: Pick<JobSite, "instructionStatus" | "lastVerifiedAt"> &
    Partial<Pick<JobSite, "health">>,
): {
  listLabel: string;
  detailLabel: string;
  /** What the badge means, for its hover and focus hint. */
  hint: string;
  tone: BadgeTone;
} | null {
  const verifiedDate = site.lastVerifiedAt
    ? siteDay(new Date(site.lastVerifiedAt))
    : null;
  const healthNeedsAttention =
    site.health === "failed" ||
    site.health === "blocked" ||
    site.health === "needs_sign_in";
  switch (site.instructionStatus) {
    case "validated":
      if (healthNeedsAttention) {
        return {
          listLabel: verifiedDate
            ? `Guidance saved · ${verifiedDate}`
            : "Guidance saved",
          detailLabel: verifiedDate
            ? `Search guidance saved · ${verifiedDate}`
            : "Search guidance saved",
          hint: "Saved site-reading rules make future searches here faster and cheaper. The last search hit a problem, so check the site again once it works.",
          tone: "neutral",
        };
      }
      return {
        listLabel: verifiedDate ? `Verified · ${verifiedDate}` : "Verified",
        detailLabel: verifiedDate
          ? `Guidance ready · Verified ${verifiedDate}`
          : "Guidance ready · Verified",
        hint: `Saved site-reading rules${verifiedDate ? `, verified by a site check on ${verifiedDate}` : ""}. Future searches follow them, so they read this site faster and use less AI. The date is when they were last verified, not a fresh check: check the site again to verify them against the site as it is today. Sites counted as unchecked have no verified rules yet.`,
        tone: "positive",
      };
    case "draft":
      return {
        listLabel: "Draft guidance",
        detailLabel: "Draft guidance saved",
        hint: "Draft site-reading rules from a site check. Once verified, future searches follow them and run faster and cheaper.",
        tone: "active",
      };
    case "stale":
    case "unsupported":
      return {
        listLabel: "Needs review",
        detailLabel: "Guidance needs review",
        hint: "The saved site-reading rules no longer match this site. Check the site again to refresh them.",
        tone: "warning",
      };
    case "missing":
      return null;
  }
}

export function SiteDetailHeader({
  site,
  checking,
  onCheck,
  onRemove,
}: {
  site: JobSite;
  checking: boolean;
  onCheck: () => void;
  onRemove: () => void;
}) {
  const verification = describeSiteVerification(site);
  const actions: MenuAction[] = [
    { label: "Remove", onSelect: onRemove, destructive: true },
  ];
  return (
    <header className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 border-b border-(--surface-panel-border) px-4 py-3">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="min-w-0 break-words font-display text-lg font-semibold">
          {site.label}
        </h2>
        {/* The separator is its own spaced item, so a wrapped or long
              address never runs into it ("arbeitnow.com/· Last"). */}
        <p className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-xs text-foreground-muted">
          <span className="min-w-0 break-all text-sm text-foreground-soft">
            {site.url}
          </span>
          {site.lastSearchedAt ? (
            <>
              <span aria-hidden="true">·</span>
              <span className="whitespace-nowrap">
                Last searched {siteDateTime(site.lastSearchedAt)}
              </span>
            </>
          ) : null}
        </p>
        {verification ? (
          <HintTip content={verification.hint}>
            <span className="inline-flex shrink-0">
              <SiteStatusMark tone={verification.tone}>
                {verification.detailLabel}
              </SiteStatusMark>
            </span>
          </HintTip>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="soft"
          onClick={() => openUrlInJobFinderBrowser(site.url)}
        >
          Open site
        </Button>
        <Button
          type="button"
          size="sm"
          variant="soft"
          onClick={() => onCheck()}
          pending={checking}
        >
          Check site
        </Button>
        <ActionMenu label="More site actions" actions={actions} />
      </div>
    </header>
  );
}
