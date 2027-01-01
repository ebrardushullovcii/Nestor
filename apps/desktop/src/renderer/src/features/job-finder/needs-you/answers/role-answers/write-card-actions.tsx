import { Button } from "@renderer/components/ui/button";
import { ArrowRight } from "lucide-react";
import { itemDetailsRoute } from "../../../shared/triage-format";
import { CardExits } from "../../workbench/cards/triage-card-exits";
import type { useWriteCardDraft } from "./use-write-card-draft";
import type { WriteCardProps } from "./write-card-props";

export function WriteCardActions({
  props,
  card,
}: {
  props: Pick<WriteCardProps, "busy" | "item" | "onDecline" | "onSkip">;
  card: Pick<
    ReturnType<typeof useWriteCardDraft>,
    | "navigate"
    | "task"
    | "onPage"
    | "applicationId"
    | "confirmation"
    | "working"
    | "draft"
  >;
}) {
  const {
    navigate,
    task,
    onPage,
    applicationId,
    confirmation,
    working,
    draft,
  } = card;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        onClick={() =>
          void navigate(
            itemDetailsRoute(task.id, onPage ? applicationId : undefined),
          )
        }
        size="sm"
        variant="ghost"
      >
        Details
        <ArrowRight />
      </Button>
      {!confirmation ? (
        <CardExits
          disabled={props.busy || !!working || draft.saving}
          onDecline={
            !onPage && task.kind === "question" ? props.onDecline : undefined
          }
          onSkip={props.onSkip}
          waiting={props.item.waiting}
        />
      ) : null}
    </div>
  );
}
