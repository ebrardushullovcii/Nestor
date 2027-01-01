import type { JobSite, JobSiteYieldMetrics } from "@nestor/contracts";

import { FitText } from "@renderer/components/ui/fit-text";

import { HintTip } from "@renderer/components/ui/tooltip";

import { ListRowFrame } from "../../lists";

import { describeSiteVerification } from "../details/site-detail-header";
import { SiteIcon } from "./site-icon";
import { SiteStatusMark } from "../details/site-status-mark";
import {
  describeSiteYieldSentHint,
  formatSiteYieldRowCandidates,
} from "../details/profile-site-yield-card";
import { describeSiteProfile, siteSignedOutAt } from "../accounts/site-account-status";

import type { ListRowState } from "../../lists";
/** A source's health in plain human words. Avoids showing "Healthy" when
 * search guidance has not been verified yet so rows never contradict the
 * unverified-sites summary bar above them. When most sites failed together
 * (the same outage the summary bar asks to check the connection for), a
 * failed site reads "Not reached" rather than a wall of "Failed". */
function describeHealth(
  health: string,
  validated: boolean,
  widespreadOutage = false,
  enabled = true,
): string | null {
  if (health === "unknown") return "Not searched yet";
  if (health === "failed" && widespreadOutage) return "Not reached";
  if (health === "healthy")
    return validated ? (enabled ? "Working" : "Healthy") : null;
  const words = health.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What a row's health word means, for its hover hint. */
function describeHealthHint(
  health: string,
  widespreadOutage = false,
): string | null {
  if (health === "failed" && widespreadOutage)
    return "Not reached: the last search couldn't load this site. Most of your sites failed together, which usually means the connection dropped. Check your connection, then check the sites again.";
  switch (health) {
    case "unknown":
      return "Not searched yet: the next search reads this site for the first time.";
    case "healthy":
      return "Working: the last search read this site's jobs normally.";
    case "failed":
      return "Failed: the last search couldn't read this site. Open it to see why, then check it again.";
    case "blocked":
      return "Blocked: the site stopped the last search (for example a security check). Open it to see what it needs.";
    case "needs_sign_in":
      return "Needs sign in: sign in to this site in the Job Finder browser, then check it again.";
    default:
      return null;
  }
}

function comparableSiteLabel(value: string) {
  return value
    .trim()
    .replace(/^https?:\/\//iu, "")
    .replace(/^www\./iu, "")
    .replace(/\/+$/u, "")
    .toLowerCase();
}

function buildStatusCandidates(
  yieldCandidates: string[],
  prefixParts: string[],
  healthLabel: string | null,
) {
  return [
    ...new Set(
      [
        ...yieldCandidates.map((candidate) =>
          [...prefixParts, candidate].join(" · "),
        ),
        ...(prefixParts.length > 0 ? [prefixParts.join(" · ")] : []),
        ...(healthLabel ? [healthLabel] : []),
      ].filter(Boolean),
    ),
  ];
}

function siteListStatus(
  row: JobSite,
  yieldMetrics: JobSiteYieldMetrics | undefined,
  widespreadOutage: boolean,
) {
  const yieldCandidates = formatSiteYieldRowCandidates(yieldMetrics);
  const yieldLine = yieldCandidates[0] ?? null;
  const siteProfile = row.siteProfile
    ? describeSiteProfile(row.siteProfile, row).label
    : null;
  const healthLabel =
    (row.health === "unknown" &&
      (siteProfile || yieldLine || row.lastSearchedAt)) ||
    // "Signed out" already says what the sign-in health would.
    siteSignedOutAt(row.siteProfile, row)
      ? null
      : (describeHealth(
          row.health,
          row.instructionStatus === "validated",
          widespreadOutage,
          row.enabled,
        ) ??
        (!siteProfile && !yieldLine && row.health === "healthy"
          ? "Searched"
          : null));
  const prefixParts = [healthLabel, siteProfile].filter(
    (part): part is string => Boolean(part),
  );
  const statusCandidates = buildStatusCandidates(
    yieldCandidates,
    prefixParts,
    healthLabel,
  );
  const fullStatusLine = statusCandidates[0] ?? "";
  // The whole line (D3) and what its words mean.
  const statusHint = [
    fullStatusLine ? `${fullStatusLine}.` : null,
    healthLabel ? describeHealthHint(row.health, widespreadOutage) : null,
    yieldCandidates.length > 0
      ? `Last ${yieldMetrics?.windowDays ?? 30} days: the dollar figure is AI spend on this site, and good matches are its jobs scoring 65 or more.`
      : null,
    describeSiteYieldSentHint(yieldMetrics),
  ]
    .filter(Boolean)
    .join(" ");
  const statusNode = fullStatusLine ? (
    <HintTip content={statusHint}>
      <span className="flex min-w-0 flex-1">
        {statusCandidates.length > 1 ? (
          <FitText
            candidates={statusCandidates}
            className="text-inherit"
            keepShortest
            title={null}
          />
        ) : (
          <span className="truncate">{fullStatusLine}</span>
        )}
      </span>
    </HintTip>
  ) : (
    ""
  );

  return { statusNode, fullStatusLine };
}

export function ProfileSiteListRow({
  row,
  state,
  yieldMetrics,
  widespreadOutage,
  onActivate,
  onToggle,
}: {
  row: JobSite;
  state: ListRowState;
  yieldMetrics: JobSiteYieldMetrics | undefined;
  widespreadOutage: boolean;
  onActivate: (id: number) => void;
  onToggle: (id: number, shift: boolean) => void;
}) {
  const verification = describeSiteVerification(row);
  const { statusNode, fullStatusLine } = siteListStatus(
    row,
    yieldMetrics,
    widespreadOutage,
  );

  const normalizedUrl = comparableSiteLabel(row.url);
  const normalizedLabel = comparableSiteLabel(row.label);
  const redundantUrl =
    normalizedUrl === normalizedLabel ||
    (normalizedUrl === `${normalizedLabel}/jobs` &&
      normalizedLabel.includes("/"));
  return (
    <ListRowFrame
      {...state}
      id={row.id}
      title={row.label}
      titleLead={<SiteIcon url={row.url} />}
      meta={redundantUrl ? "" : row.url}
      status={statusNode}
      nameParts={{
        badge: row.enabled ? "On" : "Off",
        status: fullStatusLine || null,
        trailing: verification?.listLabel ?? null,
      }}
      trailing={
        verification ? (
          <HintTip content={verification.hint}>
            <span className="inline-flex min-w-0">
              <SiteStatusMark tone={verification.tone}>
                {verification.listLabel}
              </SiteStatusMark>
            </span>
          </HintTip>
        ) : undefined
      }
      badge={
        <HintTip
          content={
            row.enabled
              ? "On: searches include this site. Select it and use Turn off to skip it."
              : "Off: searches skip this site. Select it and use Turn on to include it."
          }
        >
          <SiteStatusMark tone={row.enabled ? "positive" : "muted"}>
            {row.enabled ? "On" : "Off"}
          </SiteStatusMark>
        </HintTip>
      }
      onActivate={onActivate}
      onToggle={onToggle}
    />
  );
}
