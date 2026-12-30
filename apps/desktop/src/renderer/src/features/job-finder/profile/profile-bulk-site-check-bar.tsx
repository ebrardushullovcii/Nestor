import { Disclosure } from "@renderer/components/ui/disclosure";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { describeBulkSiteCheck } from "./use-profile-workflow";
import type {
  BulkSiteCheckTarget,
  ProfileWorkflow,
} from "./use-profile-workflow";
import type { NavigateFunction } from "react-router-dom";
import type { EnabledSitesSummary } from "./use-enabled-sites-summary";

export function ProfileBulkSiteCheckBar({
  enabledSites,
  workflow,
  navigate,
}: {
  enabledSites: EnabledSitesSummary;
  workflow: ProfileWorkflow;
  navigate: NavigateFunction;
}) {
  const bulkCheck = workflow.bulkSiteCheck;
  return (
    <section
      aria-label="Bulk site check"
      className="mb-2.5 grid gap-1.5 rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel) px-3 py-1.5 text-(length:--text-small)"
      data-bulk-site-check
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <ProfileSiteCheckSummary
          enabledSites={enabledSites}
          navigate={navigate}
        />
        <ProfileSiteCheckCommand
          enabledSites={enabledSites}
          workflow={workflow}
        />
      </div>
      <ProfileSiteCheckResult bulkCheck={bulkCheck} />
    </section>
  );
}

function ProfileSiteCheckSummary({
  enabledSites,
  navigate,
}: {
  enabledSites: EnabledSitesSummary;
  navigate: NavigateFunction;
}) {
  const blockedNames = siteNames(enabledSites.blocked);
  const unreachableNames = siteNames(enabledSites.unreachable);
  const widespreadSiteOutage =
    enabledSites.total >= 10 &&
    enabledSites.unreachable.length / enabledSites.total >= 0.8;

  const otherAttentionCount = Math.max(
    0,
    enabledSites.blocked.length - enabledSites.unreachable.length,
  );
  const widespreadOutageHint = [
    `${enabledSites.unreachable.length} of ${enabledSites.total} enabled sites couldn't be reached (${unreachableNames}).`,
    otherAttentionCount > 0
      ? `${otherAttentionCount} other enabled ${otherAttentionCount === 1 ? "site needs" : "sites need"} sign-in or setup.`
      : null,
    enabledSites.unguided.length > 0
      ? `${enabledSites.unguided.length} enabled ${enabledSites.unguided.length === 1 ? "site needs" : "sites need"} search rules verified.`
      : "All enabled sites already have saved search rules.",
    "Use the Site filter below to view Needs attention or Unchecked sites.",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-foreground">
      {widespreadSiteOutage ? (
        <>
          <HintTip content={widespreadOutageHint}>
            <span
              className="inline-flex min-w-0 items-center gap-1.5 text-foreground"
              tabIndex={0}
            >
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
              />
              <span className="min-w-0 tabular-nums">
                {`Couldn't reach ${enabledSites.unreachable.length} of ${enabledSites.total} sites — check your connection`}
              </span>
            </span>
          </HintTip>
          {enabledSites.unguided.length > 0 ? (
            <>
              <span aria-hidden="true" className="text-foreground-muted">
                ·
              </span>
              <HintTip
                content={`Enabled sites without verified search rules yet (${enabledSites.unguided.length} of ${enabledSites.total}). Click to filter to these ${enabledSites.unguided.length}.`}
              >
                <button
                  className="inline-flex min-h-6 max-w-full items-center truncate rounded-(--radius-small) text-foreground-soft underline decoration-foreground-muted/60 underline-offset-2 transition-colors hover:text-foreground hover:decoration-foreground focus-ring"
                  data-filter-unchecked-sites
                  onClick={() =>
                    void navigate(
                      "/job-finder/profile?section=sources&show=unchecked",
                    )
                  }
                  type="button"
                >
                  {`${enabledSites.unguided.length} ${enabledSites.unguided.length === 1 ? "needs" : "need"} search rules verified`}
                </button>
              </HintTip>
            </>
          ) : null}
        </>
      ) : (
        <>
          {enabledSites.unguided.length > 0 ? (
            <>
              {enabledSites.total > enabledSites.unguided.length ? (
                <>
                  <span className="shrink-0 text-foreground-soft tabular-nums">
                    {`${enabledSites.total - enabledSites.unguided.length} verified`}
                  </span>
                  <span aria-hidden="true" className="text-foreground-muted">
                    ·
                  </span>
                </>
              ) : null}
              <HintTip
                content={`Enabled sites without verified search rules yet (${enabledSites.unguided.length} of ${enabledSites.total}). Rows showing Verified already have saved rules and aren't in this count. Click to filter to these ${enabledSites.unguided.length}.`}
              >
                <button
                  className="inline-flex min-h-6 max-w-full items-center truncate rounded-(--radius-small) text-foreground underline decoration-foreground-muted/60 underline-offset-2 transition-colors hover:decoration-foreground focus-ring"
                  data-filter-unchecked-sites
                  onClick={() =>
                    void navigate(
                      "/job-finder/profile?section=sources&show=unchecked",
                    )
                  }
                  type="button"
                >
                  {enabledSites.total > enabledSites.unguided.length
                    ? `${enabledSites.unguided.length} need search rules verified`
                    : `${enabledSites.unguided.length} enabled ${enabledSites.unguided.length === 1 ? "site needs" : "sites need"} search rules verified`}
                </button>
              </HintTip>
            </>
          ) : (
            <HintTip content="Every enabled site has saved search rules.">
              <span className="truncate" tabIndex={0}>
                {`All ${enabledSites.total} enabled ${enabledSites.total === 1 ? "site" : "sites"} verified`}
              </span>
            </HintTip>
          )}
          {enabledSites.blocked.length > 0 ? (
            <>
              <span aria-hidden="true" className="text-foreground-muted">
                ·
              </span>
              <HintTip
                content={`Filter list to ${enabledSites.blocked.length} enabled ${enabledSites.blocked.length === 1 ? "site" : "sites"} needing attention (${blockedNames}).`}
              >
                <button
                  className="inline-flex min-h-6 items-center rounded-(--radius-small) text-foreground-soft underline decoration-foreground-muted/60 underline-offset-2 transition-colors hover:text-foreground hover:decoration-foreground focus-ring"
                  data-filter-attention-sites
                  onClick={() =>
                    void navigate(
                      "/job-finder/profile?section=sources&show=needs_attention",
                    )
                  }
                  type="button"
                >
                  {`${enabledSites.blocked.length} ${enabledSites.blocked.length === 1 ? "needs" : "need"} attention`}
                </button>
              </HintTip>
            </>
          ) : null}
        </>
      )}
    </div>
  );
}

function ProfileSiteCheckCommand({
  enabledSites,
  workflow,
}: {
  enabledSites: EnabledSitesSummary;
  workflow: ProfileWorkflow;
}) {
  const bulkCheck = workflow.bulkSiteCheck;
  const widespreadSiteOutage =
    enabledSites.total >= 10 &&
    enabledSites.unreachable.length / enabledSites.total >= 0.8;
  const bulkCheckTargets: readonly BulkSiteCheckTarget[] =
    enabledSites.unguided.length > 0
      ? enabledSites.unguided
      : widespreadSiteOutage
        ? enabledSites.unreachable.map((site) => ({
            id: String(site.id),
            label: site.label,
          }))
        : [];
  const { bulkCheckActionLabel, bulkCheckActionHint } = getBulkSiteCheckCopy(
    enabledSites,
    widespreadSiteOutage,
  );
  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
      {bulkCheck?.running ? (
        <>
          <span
            className="min-w-0 break-words text-xs text-foreground-soft tabular-nums"
            role="status"
          >
            {bulkCheck.stopping
              ? `Stopping the check for ${bulkCheck.currentLabel ?? "this site"}…`
              : `Checking ${Math.min(bulkCheck.completed + 1, bulkCheck.total)} of ${bulkCheck.total}: ${bulkCheck.currentLabel ?? "site"}${bulkCheck.currentMessage ? ` — ${bulkCheck.currentMessage}` : ""}`}
          </span>
          <Button
            disabled={bulkCheck.stopping}
            onClick={workflow.stopBulkSiteCheck}
            size="toolbar"
            variant="outline"
          >
            Stop
          </Button>
        </>
      ) : (
        <HintTip content={bulkCheckActionHint}>
          <Button
            disabled={enabledSites.loading || bulkCheckTargets.length === 0}
            onClick={() => void workflow.checkEnabledSites(bulkCheckTargets)}
            size="toolbar"
            variant="outline"
          >
            {bulkCheckActionLabel}
          </Button>
        </HintTip>
      )}
    </div>
  );
}

function ProfileSiteCheckResult({
  bulkCheck,
}: {
  bulkCheck: ProfileWorkflow["bulkSiteCheck"];
}) {
  return bulkCheck && !bulkCheck.running ? (
    <>
      <p className="text-foreground-soft" role="status">
        {describeBulkSiteCheck(bulkCheck)}
      </p>
      {bulkCheck.results.length > 0 ? (
        <Disclosure summary="Site check details">
          <ul className="grid gap-1 text-xs text-foreground-soft">
            {bulkCheck.results.map((result) => (
              <li key={result.id}>
                {result.label} · {result.outcome}
                {result.message ? ` — ${result.message}` : ""}
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
    </>
  ) : null;
}

function siteNames(sites: EnabledSitesSummary["blocked"]) {
  const firstNames = sites
    .slice(0, 3)
    .map((site) => site.label)
    .join(", ");
  return sites.length > 3
    ? firstNames + " +" + (sites.length - 3) + " more"
    : firstNames;
}
function getBulkSiteCheckCopy(
  enabledSites: EnabledSitesSummary,
  widespreadSiteOutage: boolean,
) {
  const bulkCheckActionLabel =
    enabledSites.unguided.length > 0
      ? `Check ${enabledSites.unguided.length} ${enabledSites.unguided.length === 1 ? "site" : "sites"}`
      : widespreadSiteOutage && enabledSites.unreachable.length > 0
        ? `Retry ${enabledSites.unreachable.length} ${enabledSites.unreachable.length === 1 ? "site" : "sites"}`
        : "All sites verified";
  const bulkCheckActionHint =
    enabledSites.unguided.length > 0
      ? widespreadSiteOutage
        ? `Verify search rules on ${enabledSites.unguided.length} enabled ${enabledSites.unguided.length === 1 ? "site" : "sites"} once your connection is back.`
        : "Verify search rules on enabled sites that don't have saved rules yet."
      : widespreadSiteOutage && enabledSites.unreachable.length > 0
        ? `Re-check ${enabledSites.unreachable.length} unreachable ${enabledSites.unreachable.length === 1 ? "site" : "sites"} once your connection is back.`
        : "All enabled sites already have verified search rules.";

  return { bulkCheckActionLabel, bulkCheckActionHint };
}
