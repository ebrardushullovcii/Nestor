import { type PublicBoardRule, decodePathSegment } from "../board-rule";

export const GREENHOUSE: PublicBoardRule = {
  provider: "greenhouse",
  hosts: [
    "boards.greenhouse.io",
    "job-boards.greenhouse.io",
    "boards.eu.greenhouse.io",
    "job-boards.eu.greenhouse.io",
  ],
  endpoint:
    "https://boards-api.greenhouse.io/v1/boards/{board}/jobs?content=true",
  metadata: "https://boards-api.greenhouse.io/v1/boards/{board}",
  items: "jobs",
  pageSize: 0,
  listsOnlyActiveOpenings: true,
  matchBoard(url) {
    if (url.searchParams.has("gh_jid")) return null;
    const parts = url.pathname.split("/").filter(Boolean);
    if (
      parts.length === 2 &&
      parts[0]?.toLowerCase() === "embed" &&
      parts[1]?.toLowerCase() === "job_board"
    ) {
      return url.searchParams.get("for")?.trim() || null;
    }
    const board = parts[0] ? decodePathSegment(parts[0]) : null;
    if (!board || board === "embed" || board === "v1") return null;
    if (
      parts.length === 1 ||
      (parts.length === 2 && parts[1]?.toLowerCase() === "jobs")
    ) {
      return board;
    }
    return null;
  },
  matchPosting(url) {
    const parts = url.pathname.split("/").filter(Boolean);
    const ghJid = url.searchParams.get("gh_jid")?.trim() ?? "";
    if (
      parts.length === 2 &&
      parts[0]?.toLowerCase() === "embed" &&
      parts[1]?.toLowerCase() === "job_app"
    ) {
      const board = url.searchParams.get("for")?.trim() ?? "";
      const token = url.searchParams.get("token")?.trim() ?? "";
      if (board && /^\d+$/u.test(token)) {
        return {
          board,
          postingId: token,
          apiUrl: `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs/${encodeURIComponent(token)}`,
          boardMode: "single",
        };
      }
      return null;
    }
    const board = parts[0] ?? "";
    if (!board || board === "embed" || board === "v1") return null;
    if (
      parts.length === 3 &&
      parts[1]?.toLowerCase() === "jobs" &&
      /^\d+$/u.test(parts[2] ?? "")
    ) {
      const jobId = parts[2] ?? "";
      return {
        board,
        postingId: jobId,
        apiUrl: `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs/${encodeURIComponent(jobId)}`,
        boardMode: "single",
      };
    }
    if (
      (parts.length === 1 ||
        (parts.length === 2 && parts[1]?.toLowerCase() === "jobs")) &&
      /^\d+$/u.test(ghJid)
    ) {
      return {
        board,
        postingId: ghJid,
        apiUrl: `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs/${encodeURIComponent(ghJid)}`,
        boardMode: "single",
      };
    }
    return null;
  },
};
