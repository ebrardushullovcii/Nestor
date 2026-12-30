import type { ReactNode } from "react";
import type { ReplyCheckAmbiguous, ReplyCheckState } from "@nestor/contracts";
import {
  AlertCircle,
  ExternalLink,
  MailCheck,
  RotateCw,
  Settings,
  X,
} from "lucide-react";
import { useNavigate } from "react-router-dom";

import { Button } from "@renderer/components/ui/button";

import { NoticeStack, type NoticeRow } from "../shared/notice-stack";
import { ReplyTracking } from "./reply-tracking";

type ReplyCheckNoticeProps = {
  state: ReplyCheckState;
  ambiguous: readonly ReplyCheckAmbiguous[];
  onDismiss: () => void;
  /**
   * Opens the page's persistent Reply tracking dialog. The notice hides while
   * a check runs (turning on automatic checks starts one), so a dialog of its
   * own would close under the person.
   */
  onReview?: () => void;
  /** Runs the reply check again; offered beside a check that failed. */
  onRetry?: () => void;
};

/** The reply check's notices folded into one status bar (C3). */
export function ReplyCheckNotice(props: ReplyCheckNoticeProps) {
  return <NoticeStack rows={useReplyCheckNoticeRows(props)} />;
}

/** The reply check's notices, as rows of the screen's single status bar. */
export function useReplyCheckNoticeRows(
  props: ReplyCheckNoticeProps,
): NoticeRow[] {
  const { state, ambiguous, onDismiss } = props;
  const toReview = state.changesToReview?.count ?? 0;
  const changedNow =
    state.status === "completed" &&
    state.undoId !== null &&
    state.updatedApplications > 0;
  const changed = changedNow || toReview > 0;
  const errored = state.status === "unavailable" || state.status === "failed";
  const aiUnavailable = state.availability === "ai_unavailable";
  const navigate = useNavigate();
  const earlier =
    !changedNow && toReview > 0
      ? ` ${toReview} earlier ${toReview === 1 ? "update" : "updates"} from email to review.`
      : "";
  const needsBrowser =
    !aiUnavailable &&
    (state.availability === "signed_out" ||
      state.availability === "unavailable");
  const openBrowser = () => {
    void window.nestor.browser.command({ type: "open" });
  };
  const reviewControl = replyReviewControl({
    state,
    changed,
    changedNow,
    toReview,
    onReview: props.onReview,
  });

  const dismissButton = (
    <Button
      aria-label="Dismiss reply check notice"
      onClick={onDismiss}
      size="icon-xs"
      type="button"
      variant="ghost"
    >
      <X aria-hidden />
    </Button>
  );

  const aiSettings = (
    <Button
      onClick={() => void navigate("/job-finder/settings#settings-ai-behavior")}
      size="xs"
      type="button"
      variant="outline"
    >
      <Settings aria-hidden />
      AI settings
    </Button>
  );

  if (errored || aiUnavailable)
    return replyCheckErrorRows({
      aiUnavailable,
      toReview,
      changedNow,
      state,
      aiSettings,
      needsBrowser,
      openBrowser,
      props,
      dismissButton,
      reviewControl,
    });

  const { message, useConcise, fullMessage } = replyCheckMessage({
    ambiguous,
    state,
    earlier,
    changedNow,
    toReview,
  });

  return [
    {
      key: "reply-check",
      priority: changed ? 1 : 2,
      attrs: { "data-reply-check-notice": true },
      icon: changed ? (
        <MailCheck aria-hidden className="size-3.5 shrink-0 text-primary" />
      ) : (
        <AlertCircle
          aria-hidden
          className="size-3.5 shrink-0 text-(--warning-text)"
        />
      ),
      message,
      ...(useConcise ? { messageTitle: fullMessage } : {}),
      actions: (
        <>
          {aiUnavailable ? aiSettings : null}
          {reviewControl}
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
        </>
      ),
      dismiss: dismissButton,
    },
  ];
}

function replyCheckErrorRows({
  aiUnavailable,
  toReview,
  changedNow,
  state,
  aiSettings,
  needsBrowser,
  openBrowser,
  props,
  dismissButton,
  reviewControl,
}: {
  aiUnavailable: boolean;
  toReview: number;
  changedNow: boolean;
  state: ReplyCheckState;
  aiSettings: ReactNode;
  needsBrowser: boolean;
  openBrowser: () => void;
  props: ReplyCheckNoticeProps;
  dismissButton: ReactNode;
  reviewControl: ReactNode;
}): NoticeRow[] {
  // AI being unavailable overrides the notice the same way a failed check
  // does: only the way to fix it, never review actions inside the error.
  // A check that could not run is its own problem, with only the ways to
  // fix it. Earlier email updates waiting for review are unrelated to it,
  // so they keep their own row and their own Review action instead of
  // reading as part of the error ("AI is unavailable … 16 earlier updates
  // from email to review [Review changes]").
  const pending = toReview || (changedNow ? state.updatedApplications : 0);
  const pendingMessage =
    pending > 0
      ? `${pending} ${toReview > 0 ? "earlier " : ""}${pending === 1 ? "update" : "updates"} from email to review.`
      : state.possibleMatches?.length
        ? "Some earlier replies could match more than one role."
        : null;
  const rows: NoticeRow[] = [
    {
      key: "reply-check-error",
      priority: 0,
      attrs: {
        "data-reply-check-notice": true,
        "data-reply-check-notice-kind": "error",
      },
      icon: (
        <AlertCircle
          aria-hidden
          className="size-3.5 shrink-0 text-(--warning-text)"
        />
      ),
      message: (
        state.summary ??
        state.error ??
        (aiUnavailable
          ? "AI is unavailable, so replies can't be checked right now."
          : "Couldn't check your mailbox right now.")
      ).trim(),
      // The fix comes first: a check that could not run because AI is
      // unavailable leads with the way to AI settings.
      actions: (
        <>
          {aiUnavailable ? aiSettings : null}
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
          {props.onRetry ? (
            <Button
              onClick={props.onRetry}
              size="xs"
              type="button"
              variant="ghost"
            >
              <RotateCw aria-hidden />
              Retry
            </Button>
          ) : null}
        </>
      ),
      dismiss: dismissButton,
    },
  ];
  if (pendingMessage && reviewControl)
    rows.push({
      key: "reply-check-pending",
      priority: 2,
      attrs: { "data-reply-check-notice-kind": "pending-updates" },
      icon: (
        <MailCheck aria-hidden className="size-3.5 shrink-0 text-primary" />
      ),
      message: pendingMessage,
      actions: reviewControl,
    });
  return rows;
}

function replyCheckMessage({
  ambiguous,
  state,
  earlier,
  changedNow,
  toReview,
}: {
  ambiguous: readonly ReplyCheckAmbiguous[];
  state: ReplyCheckState;
  earlier: string;
  changedNow: boolean;
  toReview: number;
}) {
  const fullMessage =
    ambiguous.length > 0
      ? ambiguous
          .map((entry) => `${entry.company}: ${entry.reason}`)
          .join(" · ")
      : `${
          state.summary ??
          (state.ambiguousCount
            ? `${state.ambiguousCount} ${state.ambiguousCount === 1 ? "email" : "emails"} could match multiple roles and ${state.ambiguousCount === 1 ? "was" : "were"} left unchanged.`
            : state.possibleMatches?.length
              ? "Some replies could match more than one role."
              : "")
        }${earlier}`.trim();

  // Keep the Applications top bar concise (one crisp sentence): when the
  // check narrative is long and there are actionable updates or possible
  // matches to review, lead with those counts and keep the full narrative on
  // hover.
  const possibleCount = state.possibleMatches?.length ?? 0;
  const conciseParts = [
    changedNow
      ? `Updated ${state.updatedApplications} ${state.updatedApplications === 1 ? "application" : "applications"} from email`
      : null,
    possibleCount > 0
      ? `Match ${possibleCount} ${possibleCount === 1 ? "reply" : "replies"} to the right role`
      : null,
    !changedNow && toReview > 0
      ? `${toReview} earlier email ${toReview === 1 ? "update" : "updates"} to review`
      : null,
  ].filter(Boolean);
  const useConcise =
    ambiguous.length === 0 &&
    conciseParts.length > 0 &&
    fullMessage.length > 95;
  const message = useConcise ? `${conciseParts.join(" · ")}.` : fullMessage;

  return { message, useConcise, fullMessage };
}

function replyReviewControl({
  state,
  changed,
  changedNow,
  toReview,
  onReview,
}: {
  state: ReplyCheckState;
  changed: boolean;
  changedNow: boolean;
  toReview: number;
  onReview: (() => void) | undefined;
}) {
  const hasReviewWork = changed || Boolean(state.possibleMatches?.length);

  return hasReviewWork ? (
    <ReplyTracking
      review
      adjacent={false}
      updates={toReview || (changedNow ? state.updatedApplications : 0)}
      possibleMatches={state.possibleMatches}
      mailboxAvailability={state.availability}
      {...(onReview
        ? {
            withDialog: false,
            onOpenChange: (open: boolean) => {
              if (open) onReview?.();
            },
          }
        : {})}
    />
  ) : null;
}
