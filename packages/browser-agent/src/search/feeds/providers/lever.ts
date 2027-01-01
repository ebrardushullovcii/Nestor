import type { PublicBoardRule } from "../board-rule";

/** Lever runs the same public feed in two regions. */
function leverBoard(host: string, api: string): PublicBoardRule {
  return {
    provider: "lever",
    hosts: [host],
    endpoint: `https://${api}/v0/postings/{board}?mode=json&limit=250&skip=0`,
    metadata: null,
    items: null,
    pageSize: 250,
    listsOnlyActiveOpenings: true,
    matchPosting(url) {
      const parts = url.pathname.split("/").filter(Boolean);
      const isDetail =
        parts.length === 2 ||
        (parts.length === 3 && parts[2]?.toLowerCase() === "apply");
      if (!isDetail || !parts[0] || !parts[1]) return null;
      if (parts[0] === "v0" || parts[1] === "embed") return null;
      return {
        board: parts[0],
        postingId: parts[1],
        apiUrl: `https://${api}/v0/postings/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts[1])}`,
        boardMode: "single",
      };
    },
  };
}

export const LEVER = leverBoard("jobs.lever.co", "api.lever.co");

export const LEVER_EU = leverBoard("jobs.eu.lever.co", "api.eu.lever.co");
