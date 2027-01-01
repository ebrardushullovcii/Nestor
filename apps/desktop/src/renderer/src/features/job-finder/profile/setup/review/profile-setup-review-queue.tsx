import { cn } from "@renderer/lib/cn";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { useEffect, useState } from "react";
import type { ProfileSetupReviewActionOptions } from "@nestor/contracts";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@renderer/components/ui/card";
import { ScrollArea } from "@renderer/components/ui/scroll-area";
import {
  getReviewItemEditHint,
  isEmptyImportSuggestionItem,
} from "../profile-setup-screen-helpers";
import type { SetupReviewQueueProps } from "./profile-setup-review-queue-types";
import { ProfileSetupReviewRow } from "./profile-setup-review-row";

export function ProfileSetupReviewQueueCard(props: SetupReviewQueueProps) {
  const [pendingReviewAction, setPendingReviewAction] = useState<{
    action: "confirm" | "dismiss" | "clear_value";
    selectedConflictChoiceId?: string;
    reviewItemId: string;
  } | null>(null);
  const resumeImportCandidateById = new Map(
    props.latestResumeImportReviewCandidates.map((candidate) => [
      candidate.id,
      candidate,
    ]),
  );
  // Suggestions that suggest nothing (stored by older imports) are not cards.
  const shownItems = props.items.filter(
    (item) =>
      !isEmptyImportSuggestionItem(
        item,
        item.sourceCandidateId
          ? resumeImportCandidateById.get(item.sourceCandidateId)
          : null,
      ),
  );
  // The same "edit this in <step>" sentence used to repeat above every row.
  // One deduplicated list per queue says the same thing without the noise.
  const queueEditHints = Array.from(
    new Set(
      shownItems
        .map((item) => getReviewItemEditHint(item, props.profile))
        .filter((hint): hint is string => Boolean(hint)),
    ),
  );
  const isPendingReviewActionStillPending = pendingReviewAction
    ? props.isReviewItemPending(pendingReviewAction.reviewItemId)
    : false;

  useEffect(() => {
    if (!pendingReviewAction || isPendingReviewActionStillPending) {
      return;
    }

    setPendingReviewAction(null);
  }, [isPendingReviewActionStillPending, pendingReviewAction]);

  const isReviewActionPending = (
    reviewItemId: string,
    action?: "confirm" | "dismiss" | "clear_value",
    selectedConflictChoiceId?: string,
  ) =>
    props.isReviewItemPending(reviewItemId) &&
    pendingReviewAction?.reviewItemId === reviewItemId &&
    (!action || pendingReviewAction.action === action) &&
    (!selectedConflictChoiceId ||
      pendingReviewAction.selectedConflictChoiceId ===
        selectedConflictChoiceId);

  const applyReviewAction = (
    reviewItemId: string,
    action: "confirm" | "dismiss" | "clear_value",
    options?: ProfileSetupReviewActionOptions,
  ) => {
    setPendingReviewAction(
      options?.selectedConflictChoiceId
        ? {
            action,
            reviewItemId,
            selectedConflictChoiceId: options.selectedConflictChoiceId,
          }
        : { action, reviewItemId },
    );
    props.onApplyReviewAction(reviewItemId, action, options);
  };

  // A card whose only content is "nothing to confirm" is a box that says
  // nothing; the step editor already has the room.
  const optionalItems = shownItems.filter(
    (item) => item.severity === "optional",
  );
  const requiredItems = shownItems.filter(
    (item) => item.severity !== "optional",
  );
  const queue = { props, isReviewActionPending, applyReviewAction };
  if (shownItems.length === 0) {
    return null;
  }

  return (
    <Card
      className={cn(
        "min-h-0 flex-1 overflow-hidden scroll-mt-4 sm:scroll-mt-[4rem] xl:scroll-mt-[4rem]",
        props.compact && "rounded-none border-0 bg-transparent",
      )}
      id="profile-setup-review-queue"
      tabIndex={-1}
    >
      <CardHeader className={cn("gap-2 pb-3", props.compact && "px-0 pt-0")}>
        {/* The stepper chip above owns the count for this step; this card
            owns the items themselves and never restates the number. */}
        <CardTitle>{props.title ?? "Still to confirm on this step"}</CardTitle>
        <CardDescription>
          {props.description ??
            "Review the imported suggestions and fill in any required details."}
        </CardDescription>
      </CardHeader>
      <CardContent
        className={cn(
          "flex min-h-0 flex-1 flex-col gap-3 pt-0",
          props.compact && "px-0 pb-0",
        )}
      >
        {!props.compact && queueEditHints.length > 0 ? (
          <div
            className="grid gap-1 rounded-(--radius-field) bg-(--surface-well) p-3 text-sm leading-6 text-foreground-soft"
            data-profile-setup-review-queue-edit-hint
          >
            {queueEditHints.map((hint) => (
              <p key={hint}>{hint}</p>
            ))}
          </div>
        ) : null}
        {shownItems.length === 0 ? null : (
          <ScrollArea className="min-h-0 flex-1">
            <div
              className={`grid gap-3 pr-4 ${props.compact && requiredItems.length > 1 ? "md:grid-cols-2" : ""}`}
            >
              {[requiredItems, optionalItems].map((items, groupIndex) => {
                const cards = items.map((item) => (
                  <ProfileSetupReviewRow
                    key={item.id}
                    item={item}
                    queue={queue}
                    candidateById={resumeImportCandidateById}
                    requiredCount={requiredItems.length}
                  />
                ));
                return groupIndex === 0 ? (
                  <div className="contents" key="required">
                    {cards}
                  </div>
                ) : items.length > 0 ? (
                  <Disclosure
                    className="md:col-span-2"
                    contentClassName="pt-3 grid gap-3"
                    key="optional"
                    summary={`${items.length} optional suggestion${items.length === 1 ? "" : "s"}`}
                  >
                    {cards}
                  </Disclosure>
                ) : null;
              })}
            </div>
          </ScrollArea>
        )}
      </CardContent>
    </Card>
  );
}
