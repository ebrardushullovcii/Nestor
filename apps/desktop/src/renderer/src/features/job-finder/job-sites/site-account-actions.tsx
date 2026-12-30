import { useNavigate } from "react-router-dom";

import { Button } from "@renderer/components/ui/button";

import { JOB_FINDER_SETTINGS_AI_HREF } from "../shared/job-finder-route-hrefs";

/** What searches last recorded about signing in to the site. */

import type { useSiteAccount } from "./use-site-account";
import type { presentSiteAccount } from "./present-site-account";

export function SiteAccountActions({
  account,
  display,
}: {
  account: ReturnType<typeof useSiteAccount>;
  display: ReturnType<typeof presentSiteAccount>;
}) {
  const { running } = account;
  const { pending, setup, open, stop } = account.actions;
  const {
    setupLabel,
    openLabel,
    needsAiSettings,
    aiFailure,
    aiConnectedSince,
    personStepFirst,
  } = display;
  const setupButton =
    aiFailure === "ai_not_connected" && !aiConnectedSince ? null : (
      <Button
        type="button"
        size="compact"
        variant="outline"
        disabled={running}
        pending={pending === "setup"}
        onClick={() => {
          void setup();
        }}
      >
        {setupLabel}
      </Button>
    );
  const openButton = (
    <Button
      type="button"
      size="compact"
      variant="outline"
      pending={pending === "open"}
      onClick={() => {
        void open();
      }}
    >
      {openLabel}
    </Button>
  );

  return (
    <div className="flex min-w-0 flex-wrap gap-2">
      {needsAiSettings ? <OpenAiSettingsButton /> : null}
      {personStepFirst ? openButton : null}
      {setupButton}
      {running ? (
        <Button
          type="button"
          size="compact"
          variant="outline"
          pending={pending === "stop"}
          onClick={() => {
            void stop();
          }}
        >
          Stop
        </Button>
      ) : null}
      {personStepFirst ? null : openButton}
    </div>
  );
}

export function SiteAccountReview({
  account,
  remindsInNeedsYou,
}: {
  account: ReturnType<typeof useSiteAccount>;
  remindsInNeedsYou: boolean;
}) {
  const {
    report,
    reportedAt,
    reviewed,
    actions: { pending, markReviewed },
  } = account;
  if (!report || !reportedAt || reviewed) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <span className="min-w-0 text-xs text-foreground-muted">
        Not reviewed yet
      </span>
      <Button
        type="button"
        size="xs"
        variant="outline"
        pending={pending === "review"}
        onClick={() => {
          void markReviewed(reportedAt);
        }}
      >
        Mark reviewed
      </Button>
      {remindsInNeedsYou ? (
        <p
          className="basis-full text-xs text-foreground-muted"
          data-testid="site-account-reminder"
        >
          Mark reviewed clears this reminder from Needs you.
        </p>
      ) : null}
    </div>
  );
}

/** Settings › AI, where an AI account is connected or its access restored. */
function OpenAiSettingsButton() {
  const navigate = useNavigate();
  return (
    <Button
      type="button"
      size="compact"
      variant="secondary"
      onClick={() => {
        void navigate(JOB_FINDER_SETTINGS_AI_HREF);
      }}
    >
      Open Settings
    </Button>
  );
}

/** Keep the next action beside the outstanding fields, above the review. */
