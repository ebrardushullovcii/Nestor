import { jobSiteLabel, siteComparisonKey } from "@nestor/contracts";
import type {
  RecommendedSourcesPart,
  SiteMatch,
} from "./recommended-sources-draft";

export function recommendationChoices(
  part: RecommendedSourcesPart,
  saved: Map<string, SiteMatch> | null,
  selection: ReadonlyMap<string, boolean>,
) {
  // A board can be suggested through more than one address. Keep every
  // example visible, with just one selection for the underlying site.
  const labels = new Map<string, string>();
  const choices = part.sources.map((site) => {
    const urlKey = siteComparisonKey(site.url);
    const match = saved?.get(urlKey);
    const key = match?.identity ?? urlKey;
    const aliasOf = labels.get(key);
    if (!aliasOf) labels.set(key, site.label ?? jobSiteLabel(site.url));
    return {
      site,
      key,
      aliasOf,
      current: match?.saved,
      picked: selection.get(key) ?? match?.saved?.enabled ?? true,
    };
  });
  const boards = choices.filter(({ aliasOf }) => !aliasOf);
  const checked = boards.filter(({ picked }) => picked);
  const selected = checked.filter(({ current }) => !current);

  return { choices, boards, checked, selected };
}
export type RecommendationChoice = ReturnType<
  typeof recommendationChoices
>["choices"][number];
