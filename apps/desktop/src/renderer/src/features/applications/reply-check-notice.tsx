import type { ReplyCheckAmbiguous, ReplyCheckState } from "@nestor/contracts";
import { AlertCircle, ExternalLink, MailCheck, Settings, X } from "lucide-react";
import { useNavigate } from "react-router-dom";

import { Button } from "@renderer/components/ui/button";

import { ReplyTracking } from "./reply-tracking";

export function ReplyCheckNotice(props: {
  state: ReplyCheckState;
  ambiguous: readonly ReplyCheckAmbiguous[];
  onDismiss: () => void;
  /**
   * Opens the page's persistent Reply tracking dialog. The notice hides while
   * a check runs (turning on automatic checks starts one), so a dialog of its
   * own would close under the person.
   */
  onReview?: () => void;
}) {
  const { state, ambiguous, onDismiss } = props;
  const toReview = state.changesToReview?.count ?? 0;
  const changedNow = state.status === "completed" && state.undoId !== null && state.updatedApplications > 0;
  const changed = changedNow || toReview > 0;
  const errored = state.status === "unavailable" || state.status === "failed";
  const aiUnavailable = state.availability === "ai_unavailable";
  const navigate = useNavigate();
  const earlier = !changedNow && toReview > 0
    ? ` ${toReview} earlier ${toReview === 1 ? "update" : "updates"} from email to review.`
    : "";
  const needsBrowser =
    !aiUnavailable && (state.availability === "signed_out" || state.availability === "unavailable");
  const openBrowser = () => {
    void window.nestor.browser.command({ type: "open" });
  };
  const message =
    errored
      ? `${state.summary ?? state.error ?? "Couldn't check your mailbox right now."}${earlier}`.trim()
      : ambiguous.length > 0
        ? ambiguous
            .map((entry) => `${entry.company}: ${entry.reason}`)
            .join(" · ")
        : `${state.summary ??
          (state.ambiguousCount
            ? `${state.ambiguousCount} ${state.ambiguousCount === 1 ? "email" : "emails"} could match multiple roles and ${state.ambiguousCount === 1 ? "was" : "were"} left unchanged.`
            : state.possibleMatches?.length
              ? "Some replies could match more than one role."
              : "")}${earlier}`.trim();

  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-(--radius-field) border border-(--surface-panel-border) bg-card px-3 py-1.5 text-xs text-foreground-soft"
      data-reply-check-notice
      role="status"
    >
      {changed && !errored ? (
        <MailCheck aria-hidden className="size-3.5 shrink-0 text-primary" />
      ) : (
        <AlertCircle aria-hidden className="size-3.5 shrink-0 text-(--warning-text)" />
      )}
      <p className="min-w-0 flex-1 break-words text-foreground">{message}</p>
      {/* The fix comes first: a check that could not run because AI is
          unavailable leads with the way to AI settings. */}
      {aiUnavailable ? (
        <Button
          onClick={() => void navigate("/job-finder/settings#settings-ai-behavior")}
          size="xs"
          type="button"
          variant="outline"
        >
          <Settings aria-hidden />
          AI settings
        </Button>
      ) : null}
      {changed || state.possibleMatches?.length ? (
        <ReplyTracking
          review
          adjacent={false}
          updates={toReview || (changedNow ? state.updatedApplications : 0)}
          possibleMatches={state.possibleMatches}
          mailboxAvailability={state.availability}
          {...(props.onReview
            ? {
                withDialog: false,
                onOpenChange: (open: boolean) => {
                  if (open) props.onReview?.();
                },
              }
            : {})}
        />
      ) : null}
      {needsBrowser ? (
        <Button
          onClick={openBrowser}
          size="xs"
          type="button"
          variant="outline"
        >
          <ExternalLink aria-hidden />
          Open Browser
        </Button>
      ) : null}
      <Button
        aria-label="Dismiss reply check notice"
        onClick={onDismiss}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <X aria-hidden />
      </Button>
    </div>
  );
}
