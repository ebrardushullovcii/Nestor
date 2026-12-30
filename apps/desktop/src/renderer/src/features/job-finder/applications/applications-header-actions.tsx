import type { useApplicationsReplyTracking } from "./use-applications-reply-tracking";

import { HintTip } from "@renderer/components/ui/tooltip";
import { Download, ListChecks, Loader2, MailCheck } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { NO_SELECTION, SELECTING, plural } from "../lists";
import { ActionMenu } from "../shared/action-menu";
import { useEffectWhileKeptRouteShown } from "../shared/kept-route-visibility";
import { ReplyTracking } from "../replies/reply-tracking";
import { NO_FILTER } from "./application-list-filter";
import type {
  Layout,
  useApplicationsView,
} from "./application-view-preferences";

import type { useApplicationsSelection } from "./use-applications-selection";

export function ApplicationsHeaderActions({
  view,
  replies,
  selectionState,
  counts,
  handleActivate,
  exportCsv,
}: {
  view: ReturnType<typeof useApplicationsView>;
  replies: ReturnType<typeof useApplicationsReplyTracking>;
  selectionState: ReturnType<typeof useApplicationsSelection>;
  counts: { dueCount: number; hasSentApplications: boolean };
  handleActivate: (id: number) => void;
  exportCsv: () => Promise<void>;
}) {
  const { prefs, filter, setFilter, setPrefs } = view;
  const {
    replyCheck,
    replyTracking,
    replyScope,
    setReplyScope,
    setReplyTracking,
  } = replies;
  const { activeId, setSelection, setActiveId, setSheetOpen } = selectionState;
  const { dueCount, hasSentApplications } = counts;
  const [actionsOpen, setActionsOpen] = useState(false);
  useEffectWhileKeptRouteShown(() => () => setActionsOpen(false), []);
  return (
    <>
      {dueCount > 0 && !filter.due ? (
        <Button
          className="max-w-52"
          onClick={() => setFilter({ ...NO_FILTER, due: true, sort: "next" })}
          size="toolbar"
          title={`Follow up on ${plural(dueCount, "application")}`}
          // With an application open, its own action leads.
          variant={activeId === null ? "primary" : "soft"}
        >
          <span className="truncate">
            Follow up on {plural(dueCount, "application")}
          </span>
        </Button>
      ) : null}
      <div className="inline-flex items-center gap-1">
        {hasSentApplications ? (
          <HintTip content="Check mailbox for employer replies">
            <Button
              aria-busy={replyCheck.isRunning || undefined}
              data-check-replies
              disabled={replyCheck.isRunning}
              onClick={() => void replyCheck.checkReplies()}
              size="toolbar"
              variant="ghost"
            >
              {replyCheck.isRunning ? (
                <Loader2 aria-hidden className="animate-spin" />
              ) : (
                <MailCheck aria-hidden />
              )}
              {replyCheck.isRunning ? "Checking replies…" : "Check replies"}
            </Button>
          </HintTip>
        ) : null}
        <ReplyTracking
          adjacent={hasSentApplications}
          possibleMatches={replyCheck.state.possibleMatches}
          mailboxAvailability={replyCheck.state.availability}
          mailboxStatus={replyCheck.state.status}
          updates={replyCheck.state.changesToReview?.count ?? 0}
          open={replyTracking !== null}
          scope={replyScope}
          onScopeChange={setReplyScope}
          reviewSource={
            replyTracking === "board" || replyTracking === "mailbox"
              ? replyTracking
              : undefined
          }
          onOpenChange={(open) => setReplyTracking(open ? "settings" : null)}
          onView={(jobId) => {
            setReplyTracking(null);
            setSelection(NO_SELECTION);
            if (prefs.layout === "board") {
              setActiveId(jobId);
              setSheetOpen(true);
            } else {
              handleActivate(jobId);
            }
          }}
        />
      </div>
      <ActionMenu
        label="Application actions"
        onOpenChange={setActionsOpen}
        open={actionsOpen}
        title="Application actions"
        actions={[
          {
            label: "Export",
            icon: Download,
            title: "Export CSV",
            onSelect: () => void exportCsv(),
            restoreFocus: true,
          },
        ]}
      />
      {prefs.layout === "board" ? (
        // Bulk work across stages happens in the list: Select on
        // the board opens the list in select mode, filters kept.
        <Button
          onClick={() => {
            setPrefs((p) => ({ ...p, layout: "list" }));
            setSelection(SELECTING);
          }}
          size="toolbar"
          title="Select applications to move several at once (opens the list)"
          variant="ghost"
        >
          <ListChecks aria-hidden />
          <span className="sr-only xl:not-sr-only">Select</span>
        </Button>
      ) : null}
      <SegmentedControl<Layout>
        label="Show as"
        onValueChange={(layout) => {
          if (layout === "board" && filter.archived) {
            setFilter((f) => ({ ...f, archived: false }));
          }
          setPrefs((p) => ({ ...p, layout }));
        }}
        options={[
          { value: "list", label: "List" },
          { value: "board", label: "Board" },
        ]}
        value={prefs.layout}
      />
    </>
  );
}
