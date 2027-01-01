import { type TrackerReplySource } from "@nestor/contracts";
import { useState } from "react";
import { useEffectWhileKeptRouteShown } from "../shared/layout/kept-route-visibility";
import { type ChangeScope } from "../replies/reply-tracking";
import { useBoardCheckNoticeRow } from "./board/board-check-notice";
import { useReplyCheckNoticeRows } from "../replies/reply-check-notice";
import { useReplyCheck } from "../replies/use-reply-check";

export function useApplicationsReplyTracking({
  hasSentApplications,
  searchParams,
  navigationKey,
}: {
  hasSentApplications: boolean;
  searchParams: URLSearchParams;
  navigationKey: string;
}) {
  const replyCheck = useReplyCheck(hasSentApplications);
  const [replyTracking, setReplyTracking] = useState<
    "settings" | TrackerReplySource | null
  >(null);
  // Returning from a role should keep the same history, even after its last Undo.
  const [replyScope, setReplyScope] = useState<ChangeScope>("all");
  const reviewChanges = (source: TrackerReplySource) => {
    setReplyScope(source);
    setReplyTracking(source);
  };
  const boardNotice = useBoardCheckNoticeRow(hasSentApplications, () =>
    reviewChanges("board"),
  );
  const replyNotices = useReplyCheckNoticeRows({
    ambiguous: replyCheck.ambiguous,
    onDismiss: replyCheck.dismissNotice,
    onReview: () => reviewChanges("mailbox"),
    onRetry: () => void replyCheck.checkReplies(),
    state: replyCheck.state,
  });
  const reviewReplies = searchParams.get("review") === "replies";
  useEffectWhileKeptRouteShown(() => {
    if (reviewReplies) {
      setReplyScope("mailbox");
      setReplyTracking("mailbox");
    }
  }, [reviewReplies, navigationKey]);

  return {
    replyCheck,
    replyTracking,
    replyScope,
    setReplyScope,
    setReplyTracking,
    boardNotice,
    replyNotices,
  };
}
