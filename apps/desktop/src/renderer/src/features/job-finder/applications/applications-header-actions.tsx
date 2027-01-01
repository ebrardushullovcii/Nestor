import type { useApplicationsReplyTracking } from "./use-applications-reply-tracking";

import { HintTip } from "@renderer/components/ui/tooltip";
import { Loader2, MailCheck } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { NO_SELECTION, SELECTING } from "../lists";
import { ApplicationViewMenu } from "./list/application-view-menu";
import type { useSavedApplicationViews } from "./list/use-applications-filters";
import { ReplyTracking } from "../replies/reply-tracking";
import type {
  Layout,
  useApplicationsView,
} from "./list/application-view-preferences";

import type { useApplicationsSelection } from "./list/use-applications-selection";

export function ApplicationsHeaderActions({
  view,
  replies,
  selectionState,
  hasSentApplications,
  saved,
  handleActivate,
  exportCsv,
}: {
  view: ReturnType<typeof useApplicationsView>;
  replies: ReturnType<typeof useApplicationsReplyTracking>;
  selectionState: ReturnType<typeof useApplicationsSelection>;
  hasSentApplications: boolean;
  saved: ReturnType<typeof useSavedApplicationViews>;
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
  const { setSelection, setActiveId, setSheetOpen } = selectionState;
  return (
    <>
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
      <div className="inline-flex items-center rounded-(--radius-button) bg-foreground/8">
        {hasSentApplications ? (
          <HintTip content="Check mailbox for employer replies">
            <Button
              aria-busy={replyCheck.isRunning || undefined}
              data-check-replies
              disabled={replyCheck.isRunning}
              onClick={() => void replyCheck.checkReplies()}
              size="toolbar"
              className="rounded-r-none border-r-background"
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
      <ApplicationViewMenu
        view={view}
        {...saved}
        exportCsv={exportCsv}
        selectApplications={
          prefs.layout === "board"
            ? () => {
                setPrefs((current) => ({ ...current, layout: "list" }));
                setSelection(SELECTING);
              }
            : undefined
        }
      />
    </>
  );
}
