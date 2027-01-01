import { type PublicBoardRule, feedRowUrl } from "../board-rule";
import { string } from "../feed-values";

export const PINPOINT: PublicBoardRule = {
  provider: "pinpoint",
  tenantOrigin: true,
  hosts: ["*.pinpointhq.com"],
  endpoint: "https://{board}.pinpointhq.com/postings.json",
  metadata: null,
  items: "data",
  pageSize: 0,
  listsOnlyActiveOpenings: true,
  matchBoard(url) {
    const host = url.hostname.toLowerCase();
    if (!host.endsWith(".pinpointhq.com")) return null;
    const board = host.slice(0, -".pinpointhq.com".length);
    if (!board || board === "www" || board.includes(".")) return null;
    const parts = url.pathname.split("/").filter(Boolean);
    const first = parts[0] ?? "";
    const second = parts[1] ?? "";
    const isBoardPath =
      parts.length === 0 ||
      (parts.length === 1 &&
        (/^[a-z]{2}(?:-[a-z]{2})?$/iu.test(first) ||
          first.toLowerCase() === "postings")) ||
      (parts.length === 2 &&
        /^[a-z]{2}(?:-[a-z]{2})?$/iu.test(first) &&
        second.toLowerCase() === "postings");
    return isBoardPath ? board : null;
  },
  matchPosting(url) {
    const host = url.hostname.toLowerCase();
    if (!host.endsWith(".pinpointhq.com")) return null;
    const board = host.slice(0, -".pinpointhq.com".length);
    if (!board || board === "www" || board.includes(".")) return null;
    const parts = url.pathname.split("/").filter(Boolean);
    const idx = parts.findIndex((part) => part.toLowerCase() === "postings");
    const postingId = idx >= 0 ? (parts[idx + 1] ?? "") : "";
    if (!postingId) return null;
    return {
      board,
      postingId,
      apiUrl: `https://${encodeURIComponent(board)}.pinpointhq.com/postings.json`,
      boardMode: "board_list",
    };
  },
};

export const RECRUITEE: PublicBoardRule = {
  provider: "recruitee",
  tenantOrigin: true,
  postingSlugs(row, board) {
    const slugs = [string(row.slug).trim()].filter(Boolean);
    for (const value of [
      feedRowUrl(row),
      row.careers_apply_url,
      row.applyUrl,
    ]) {
      const url = URL.parse(string(value));
      if (!url || !["http:", "https:"].includes(url.protocol)) continue;
      const match = this.matchPosting(url);
      if (match?.board === board) slugs.push(match.postingId);
    }
    return slugs;
  },
  hosts: ["*.recruitee.com"],
  endpoint: "https://{board}.recruitee.com/api/offers/",
  metadata: null,
  items: "offers",
  pageSize: 0,
  listsOnlyActiveOpenings: true,
  matchBoard(url) {
    const host = url.hostname.toLowerCase();
    if (!host.endsWith(".recruitee.com")) return null;
    const board = host.slice(0, -".recruitee.com".length);
    if (!board || board === "www" || board === "app" || board.includes("."))
      return null;
    const parts = url.pathname.split("/").filter(Boolean);
    const first = (parts[0] ?? "").toLowerCase();
    const isBoardPath =
      parts.length === 0 ||
      (parts.length === 1 &&
        (first === "jobs" ||
          first === "o" ||
          /^[a-z]{2}(?:-[a-z]{2})?$/iu.test(first)));
    return isBoardPath ? board : null;
  },
  matchPosting(url) {
    const host = url.hostname.toLowerCase();
    if (!host.endsWith(".recruitee.com")) return null;
    const board = host.slice(0, -".recruitee.com".length);
    if (!board || board === "www" || board === "app" || board.includes("."))
      return null;
    const parts = url.pathname.split("/").filter(Boolean);
    const idx = parts.findIndex((part) => part.toLowerCase() === "o");
    const postingId = idx >= 0 ? (parts[idx + 1] ?? "") : "";
    if (!postingId) return null;
    return {
      board,
      postingId,
      apiUrl: `https://${encodeURIComponent(board)}.recruitee.com/api/offers/`,
      boardMode: "board_list",
    };
  },
};

export const BREEZY: PublicBoardRule = {
  provider: "breezy",
  hosts: ["*.breezy.hr"],
  endpoint: "https://{board}.breezy.hr/json",
  metadata: null,
  items: null,
  pageSize: 0,
  listsOnlyActiveOpenings: true,
  matchBoard(url) {
    const host = url.hostname.toLowerCase();
    if (!host.endsWith(".breezy.hr")) return null;
    const board = host.slice(0, -".breezy.hr".length);
    if (!board || board === "www" || board === "app" || board.includes("."))
      return null;
    const parts = url.pathname.split("/").filter(Boolean);
    return parts.length === 0 ? board : null;
  },
  matchPosting() {
    // Breezy's /json list omits full descriptions; individual postings fall
    // back to HTML/browser reads rather than returning an incomplete payload.
    return null;
  },
};
