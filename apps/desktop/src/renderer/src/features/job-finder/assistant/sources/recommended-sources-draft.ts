import {
  jobSiteLabel,
  type AssistantMessagePart,
  type JobCommandOutput,
} from "@nestor/contracts";
import { createOpeningDraft, draftField } from "../../job-sites/openings/opening-draft";
import { openingKey } from "../../job-sites/openings/source-openings";
import { restoredReview, watchReview, type ReviewAddress } from "../answers/card-review";

export type RecommendedSourcesPart = Extract<
  AssistantMessagePart,
  { type: "recommended_sources" }
>;
export type SiteMatch = JobCommandOutput<"match_recommended_sites">[number];
type Added = JobCommandOutput<"add_recommended_sites">;
export type SiteBatch = Pick<Added, "added" | "undoId">;

export type ComparedBoard = { url: string; label: string };
export function createRecommendationDraft(
  address: ReviewAddress,
  part: RecommendedSourcesPart,
) {
  const value = restoredReview(part);
  const saved = value?.type === "recommended_sources" ? value : undefined;
  const choices = draftField(new Map(saved?.choices));
  const batches = draftField<SiteBatch[]>(saved?.batches ?? []);
  const boards = new Map(
    part.sources.map((site) => [
      site.url,
      { url: site.url, label: site.label ?? jobSiteLabel(site.url) },
    ]),
  );
  const comparing = draftField<ComparedBoard[] | null>(
    saved?.comparing?.flatMap((url) => boards.get(url) ?? []) ?? null,
  );
  const openings = createOpeningDraft();
  for (const { board, checked, problem, ...row } of saved?.picks ?? []) {
    openings.picks.read().set(openingKey(board, row.url), {
      board,
      checked,
      ...(problem !== undefined ? { problem } : {}),
      row: { ...row, savedJobId: null },
    });
  }
  return {
    conversationId: address.conversationId,
    choices,
    batches,
    busy: draftField(false),
    notice: draftField<string | null>(null),
    comparing,
    openings,
    storage: watchReview(
      part,
      () => ({
        type: "recommended_sources",
        ...address,
        choices: [...choices.read()],
        batches: batches.read(),
        comparing: comparing.read()?.map((site) => site.url) ?? null,
        picks: [...openings.picks.read().values()].flatMap(
          ({ board, checked, row, problem }) =>
            row.url
              ? [
                  {
                    board,
                    checked,
                    problem,
                    title: row.title,
                    location: row.location,
                    postedAt: row.postedAt,
                    url: row.url,
                  },
                ]
              : [],
        ),
      }),
      [choices, batches, comparing, openings.picks],
    ),
  };
}

export type RecommendationDrafts = Map<
  string,
  ReturnType<typeof createRecommendationDraft>
>;
