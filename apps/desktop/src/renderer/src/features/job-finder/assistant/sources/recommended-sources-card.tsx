import { jobSiteLabel } from "@nestor/contracts";
import { useEffect, useState } from "react";
import { useDraftField } from "../../job-sites/openings/opening-draft";
import {
  useOpeningActions,
  useSourcePreviews,
} from "../../job-sites/openings/source-openings";
import { useAssistant } from "../../shared/tools/assistant-provider";
import { describeFailure } from "../../shared/notices/describe-failure";
import type { AssistantPartActions } from "../parts/assistant-part-actions";
import { ReviewStorageWarning, type ReviewAddress } from "../answers/card-review";

import { recommendationChoices } from "./recommended-source-choices";
import {
  createRecommendationDraft,
  type RecommendedSourcesPart,
} from "./recommended-sources-draft";

import {
  RecommendedSourceActions,
  RecommendedSourceBatch,
} from "./recommended-source-actions";
import { RecommendedSourceComparison } from "./recommended-source-comparison";
import { RecommendedSourceRow } from "./recommended-source-row";
import { useRecommendedComparison } from "./use-recommended-comparison";
import { useRecommendedMatches } from "./use-recommended-matches";

export function RecommendedSourcesCard({
  address,
  cardId,
  part,
  actions,
}: {
  cardId: string;
  address: ReviewAddress;
  part: RecommendedSourcesPart;
  actions: AssistantPartActions;
}) {
  const assistant = useAssistant();
  const cache = actions.recommendationDrafts;
  const [draft] = useState(
    () => cache?.get(cardId) ?? createRecommendationDraft(address, part),
  );
  useEffect(() => {
    cache?.set(cardId, draft);
  }, [cache, cardId, draft]);
  const [selection, setSelection] = useDraftField(draft.choices);
  const [batches, setBatches] = useDraftField(draft.batches);
  const [busy, setBusy] = useDraftField(draft.busy);
  const [notice, setNotice] = useDraftField(draft.notice);
  const [comparing, setComparing] = useDraftField(draft.comparing);
  const previews = useSourcePreviews(true, draft.openings.completed);

  const matches = useRecommendedMatches(part);
  const { saved, knownJobs, mounted, sync } = matches;
  const reviewChoices = recommendationChoices(part, saved, selection);
  const { choices, checked, selected } = reviewChoices;
  const compare = () => {
    const sites = checked.map(({ site }) => ({
      url: site.url,
      label: site.label ?? jobSiteLabel(site.url),
    }));
    setComparing(sites);
    setNotice(null);
    void previews.check(
      sites.filter((site) => !previews.results.has(site.url)),
    );
  };
  const perform = async (action: string, operation: () => Promise<void>) => {
    if (draft.busy.read()) return;
    setBusy(true);
    setNotice(null);
    try {
      await operation();
    } catch (error) {
      setNotice(describeFailure(error, { action }).userMessage);
    } finally {
      setBusy(false);
    }
  };
  const openRoute = (route: string) => {
    if (mounted.current) actions.onOpenRoute(route);
  };
  const opening = useOpeningActions(
    perform,
    setNotice,
    openRoute,
    draft.openings,
  );
  const { add, undo } = recommendedSourceWrites({
    selected,
    summary: part.summary,
    perform,
    setBatches,
    setNotice,
    sync,
  });

  useRecommendedComparison(comparing, draft, setNotice);
  if (comparing)
    return (
      <RecommendedSourceComparison
        summary={part.summary}
        storage={draft.storage}
        comparing={comparing}
        review={{
          assistant,
          busy,
          notice,
          opening,
          previews,
          perform,
          setComparing,
          setNotice,
        }}
      />
    );
  return (
    <section
      aria-label="Suggested job sites"
      data-assistant-recommended-sources
      className="grid min-w-0 gap-3 surface-panel-shell rounded-(--radius-panel) border border-(--surface-panel-border) p-3 text-sm"
    >
      <p className="font-medium wrap-anywhere">{part.summary}</p>
      <ReviewStorageWarning storage={draft.storage} />
      <ul className="grid min-w-0 divide-y divide-(--surface-panel-border)">
        {choices.map((choice, index) => (
          <RecommendedSourceRow
            key={choice.key + index}
            choice={choice}
            choices={choices}
            editing={{
              busy,
              opening,
              knownJobs,
              setSelection,
              disabled: !saved || matches.loadError,
            }}
          />
        ))}
      </ul>

      <RecommendedSourceActions
        matches={matches}
        choices={reviewChoices}
        review={{ busy, compare, add, setSelection }}
      />
      {batches.map((batch) => (
        <RecommendedSourceBatch
          key={batch.added[0]!.id}
          batch={batch}
          matches={matches}
          actions={actions}
          review={{ busy, undo, perform, setNotice, openRoute }}
        />
      ))}
      {notice && (
        <p className="text-xs wrap-anywhere" role="status">
          {notice}
        </p>
      )}
    </section>
  );
}

import { recommendedSourceWrites } from "./recommended-source-writes";
