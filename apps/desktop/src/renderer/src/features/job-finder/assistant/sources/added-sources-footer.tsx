import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { ExternalLink, Search } from "lucide-react";
import { TECHNICAL_DETAILS_LABEL } from "../../shared/notices/describe-failure";
import { sourceReviewHref } from "../../shared/navigation/job-finder-route-hrefs";
import type { AssistantPartActions } from "../parts/assistant-part-actions";
import type { AddedSourcesPart, useAddedSources } from "./use-added-sources";

export function AddedSourcesFooter({
  part,
  actions,
  review,
}: {
  part: AddedSourcesPart;
  actions: AssistantPartActions;
  review: ReturnType<typeof useAddedSources>;
}) {
  const {
    state: { undone, note },
    rows: { removingIds },
    search: { starting, undoBusy, searchIds, searchAdded },
  } = review;
  return (
    <>
      {part.added.length ? (
        <div className="flex flex-wrap items-center gap-2">
          {!undone && searchIds.length ? (
            <Button
              disabled={undoBusy || removingIds.size > 0}
              pending={starting}
              onClick={() => void searchAdded()}
              size="toolbar"
              type="button"
            >
              <Search aria-hidden="true" />
              Search{" "}
              {searchIds.length === 1
                ? "this site"
                : `these ${searchIds.length} sites`}
            </Button>
          ) : null}
          <button
            className="text-left text-xs font-medium text-(--link) hover:underline focus-ring"
            onClick={() => actions.onOpenRoute(sourceReviewHref(part.added))}
            type="button"
          >
            Review saved jobs in Found · All dates
          </button>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:underline"
          onClick={() =>
            actions.onOpenRoute("/job-finder/profile?section=sources")
          }
          type="button"
        >
          <ExternalLink aria-hidden="true" className="size-3" />
          Open Job sites
        </button>
        <p
          aria-live="polite"
          className={cn("text-xs text-muted-foreground", !note && "sr-only")}
        >
          {typeof note === "string" ? note : note?.userMessage}
        </p>
        {note && typeof note !== "string" && note.technicalDetails ? (
          <details className="min-w-0 text-xs text-muted-foreground">
            <summary className="cursor-pointer">
              {TECHNICAL_DETAILS_LABEL}
            </summary>
            <p className="whitespace-pre-wrap break-words">
              {note.technicalDetails}
            </p>
          </details>
        ) : null}
      </div>
    </>
  );
}
