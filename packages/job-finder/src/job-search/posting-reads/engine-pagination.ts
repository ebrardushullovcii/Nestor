import {
  getAiProviderAccessFailure,
  getRejectedModelRequest,
  modelConversationKeys,
} from "@nestor/ai-providers";
import { withTraceScope } from "@nestor/core/run-trace";
import type { collectSource } from "@nestor/browser-agent";
import { decideUndatedPaginationContinuation } from "@nestor/browser-agent";
import { type JobSearchEngine } from "../discovery/engine-contract";
import type { roleScreenGoalsFor } from "../discovery/engine-screening";
import { type SearchModel } from "../discovery/engine-dependencies";

type CollectionInput = Parameters<JobSearchEngine["collectSource"]>[0];

export function undatedPagination(
  input: CollectionInput,
  { client, onUsage }: SearchModel,
  {
    screenGoals,
    postedWithinDays,
  }: {
    screenGoals: ReturnType<typeof roleScreenGoalsFor>;
    postedWithinDays: number | null;
  },
) {
  const { target, signal, settings, context } = input;
  let lastUndatedScreened = 0;
  let lastUndatedRelated = 0;
  let consecutiveZeroNewRelatedChecks = 0;
  return settings.depth === "quick" || postedWithinDays !== null
    ? async (
        step: Parameters<
          NonNullable<
            Parameters<typeof collectSource>[0]["decideUndatedPagination"]
          >
        >[0],
      ) => {
        let screeningYield:
          | Parameters<
              typeof decideUndatedPaginationContinuation
            >[0]["screeningYield"]
          | undefined;
        const liveProgress = input.screeningProgress?.();
        if (liveProgress && liveProgress.screened > 0) {
          const newlyScreened = Math.max(
            0,
            liveProgress.screened - lastUndatedScreened,
          );
          const netNewRelated = Math.max(
            0,
            liveProgress.related - lastUndatedRelated,
          );
          if (newlyScreened > 0) {
            consecutiveZeroNewRelatedChecks =
              netNewRelated === 0 ? consecutiveZeroNewRelatedChecks + 1 : 0;
          }
          lastUndatedScreened = liveProgress.screened;
          lastUndatedRelated = liveProgress.related;
          screeningYield = {
            screened: liveProgress.screened,
            newlyScreenedSinceLastCheck: newlyScreened,
            related: liveProgress.related,
            unrelated: liveProgress.unrelated,
            seen: liveProgress.seen,
            netNewRelatedSinceLastCheck: netNewRelated,
            consecutiveZeroNewRelatedChecks,
          };
        }
        try {
          return await withTraceScope(
            { sourceId: target.id, sourceUrl: target.startingUrl },
            () =>
              decideUndatedPaginationContinuation({
                client,
                conversationKey: modelConversationKeys.listingScreening(
                  context.profile,
                ),
                onUsage,
                signal,
                source: { label: target.label, url: target.startingUrl },
                depth: settings.depth,
                postedWithinDays,
                goals: screenGoals,
                ...(screeningYield ? { screeningYield } : {}),
                ...step,
              }),
          );
        } catch (error) {
          signal.throwIfAborted();
          if (
            getRejectedModelRequest(error) ||
            getAiProviderAccessFailure(error)
          ) {
            throw error;
          }
          return null;
        }
      }
    : undefined;
}
