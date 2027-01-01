import type { Adapter } from "./ats-adapter";
import { WORKDAY } from "./providers/workday";
import { WORKABLE } from "./providers/workable";
import { SMARTRECRUITERS } from "./providers/smartrecruiters";
import { BAMBOOHR } from "./providers/bamboohr";
import { RIPPLING } from "./providers/rippling";

/** Provider protocols, never employer-specific policy. */
const ATS_RULES: readonly Adapter[] = [
  WORKDAY,
  WORKABLE,
  SMARTRECRUITERS,
  BAMBOOHR,
  RIPPLING,
];

export const boardOf = (url: string) => {
  const parsed = URL.parse(url);
  if (!parsed) return null;
  for (const adapter of ATS_RULES) {
    const address = adapter.match(parsed);
    if (address) return { ...address, adapter };
  }
  return null;
};

export function hasAtsPostingDetailAdapter(url: string): boolean {
  return Boolean(boardOf(url)?.detail);
}

export function atsProviderForAtsFeedUrl(url: string): string | null {
  return boardOf(url)?.adapter.provider ?? null;
}

export function atsFeedEndpoint(url: string): string | null {
  const board = boardOf(url);
  return board && !board.detail ? board.adapter.listUrl(board, 0) : null;
}

export function isActiveOpeningsAtsFeedUrl(url: string): boolean {
  const board = boardOf(url);
  return Boolean(
    board && !board.detail && board.adapter.listsOnlyActiveOpenings,
  );
}

/** True when `url` is a board or posting URL on a recognized active-openings ATS adapter. */
export function isActiveOpeningsAtsPostingUrl(url: string): boolean {
  const board = boardOf(url);
  return Boolean(board?.adapter.listsOnlyActiveOpenings);
}
