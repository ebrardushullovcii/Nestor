import { type ReplyCheckState } from "@nestor/contracts";
import { useAutomaticReplyChecks } from "./automatic-reply-checks";
import type { ChangeScope } from "./reply-review-types";
import {
  useReplyReviewSession,
  useReplyReviewLoading,
  automaticChecksPausedTogether,
} from "./use-reply-review-session";
import {
  useRememberedReplyMatches,
  useReplyChangeOrder,
  orderedMatchEntries,
  useReplyReviewRowRefs,
  orderedChangeEntries,
} from "./reply-review-rows";

import { replyChangeUndo, replyMatchSettlement } from "./reply-review-commands";

import { PossibleMatches } from "./possible-reply-matches";

import { replyChangeHistory } from "./reply-change-history";

export function useReplyTrackingReview({
  open,
  possibleMatches,
  scope,
  setScope,
  onView,
}: {
  open: boolean;
  possibleMatches: ReplyCheckState["possibleMatches"];
  scope: ChangeScope;
  setScope: (scope: ChangeScope) => void;
  onView: ((jobId: number) => void) | undefined;
}) {
  const mail = useAutomaticReplyChecks(false, open);
  const boards = useAutomaticReplyChecks(true, open);
  const state = useReplyReviewSession({ open });
  const { busy, matchError, showLoading } = state;
  useRememberedReplyMatches({ ...state, open, possibleMatches });

  useReplyChangeOrder({ ...state, open });

  const { undo } = replyChangeUndo(state);

  const { settle } = replyMatchSettlement(state);
  const { matchEntries } = orderedMatchEntries({ ...state, possibleMatches });
  const { registerCard, registerChangeRow } = useReplyReviewRowRefs(state);
  const matchList = (
    <PossibleMatches
      entries={matchEntries}
      busy={busy}
      error={matchError}
      onRegisterCard={registerCard}
      onSettle={(match, jobId) => void settle(match, jobId)}
    />
  );

  const { shownEntries, activeShownCount } = orderedChangeEntries({
    ...state,
    scope,
  });
  const { loading, ready } = useReplyReviewLoading({
    ...state,
    mail,
    boards,
    open,
  });
  const { pausedTogether } = automaticChecksPausedTogether({ mail, boards });
  const { history } = replyChangeHistory({
    ...state,
    loading,
    scope,
    setScope,
    shownEntries,
    registerChangeRow,
    onView,
    undo,
    activeShownCount,
  });

  return {
    open: open && (ready || showLoading),
    matchList,
    history,
    mail,
    boards,
    pausedTogether,
  };
}
