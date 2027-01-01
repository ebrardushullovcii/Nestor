import { Button } from "@renderer/components/ui/button";
import { ArrowLeft } from "lucide-react";
import { CheckedOpenings } from "../../job-sites/openings/checked-openings";
import type {
  useOpeningActions,
  useSourcePreviews,
} from "../../job-sites/openings/source-openings";
import type { useAssistant } from "../../shared/tools/assistant-provider";
import { openUrlInJobFinderBrowser } from "../../shared/navigation/open-outside-links";
import { ReviewStorageWarning } from "../answers/card-review";

import type { createRecommendationDraft } from "./recommended-sources-draft";
import { type ComparedBoard } from "./recommended-sources-draft";

export function RecommendedSourceComparison({
  summary,
  storage,
  comparing,
  review,
}: {
  summary: string;
  storage: ReturnType<typeof createRecommendationDraft>["storage"];
  comparing: ComparedBoard[];
  review: {
    assistant: ReturnType<typeof useAssistant>;
    busy: boolean;
    notice: string | null;
    opening: ReturnType<typeof useOpeningActions>;
    previews: ReturnType<typeof useSourcePreviews>;
    perform: (action: string, operation: () => Promise<void>) => Promise<void>;
    setComparing: (sites: ComparedBoard[] | null) => void;
    setNotice: (notice: string | null) => void;
  };
}) {
  const {
    assistant,
    busy,
    notice,
    opening,
    previews,
    perform,
    setComparing,
    setNotice,
  } = review;
  const unchecked = comparing.filter((site) => !previews.results.has(site.url));
  return (
    <section
      aria-label="Suggested job sites"
      data-assistant-recommended-sources
      className="grid min-w-0 gap-1 surface-panel-shell rounded-(--radius-panel) border border-(--surface-panel-border) p-3 text-sm"
    >
      <p className="line-clamp-1 font-medium" title={summary}>
        {summary}
      </p>
      <ReviewStorageWarning storage={storage} />
      {notice && (
        <p className="text-xs wrap-anywhere" role="status">
          {notice}
        </p>
      )}
      <CheckedOpenings
        siteActions={
          <div className="flex flex-wrap items-center gap-1">
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                previews.stop();
                setComparing(null);
              }}
            >
              <ArrowLeft aria-hidden /> Back to sites
            </Button>
            {previews.waiting ? (
              <Button size="xs" variant="ghost" onClick={previews.stop}>
                Stop checking
              </Button>
            ) : (
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  void previews.check(unchecked.length ? unchecked : comparing)
                }
              >
                {unchecked.length ? "Continue checking" : "Check again"}
              </Button>
            )}
          </div>
        }
        onAsk={
          assistant
            ? (pairs) =>
                assistant.openWith({
                  text: [
                    "Compare these specific openings with my profile. Check the requirements and hiring locations, explain the differences and flag any uncertainty. Leave my jobs and sites unchanged.",
                    ...Array.from(pairs, ([board, urls]) =>
                      [board, ...urls.map((url) => "- " + url)].join("\n"),
                    ),
                  ].join("\n"),
                })
            : undefined
        }
        sites={comparing}
        results={previews.results}
        opening={opening}
        busy={busy}
        checking={previews.waiting}
        visit={openUrlInJobFinderBrowser}
        perform={perform}
        setNotice={setNotice}
      />
    </section>
  );
}
