import { type PublicBoardRule, scriptJson } from "../board-rule";
import { object, string } from "../feed-values";

export const ASHBY: PublicBoardRule = {
  provider: "ashby",
  hosts: ["jobs.ashbyhq.com"],
  endpoint:
    "https://api.ashbyhq.com/posting-api/job-board/{board}?includeCompensation=true",
  metadata: null,
  items: "jobs",
  pageSize: 0,
  listsOnlyActiveOpenings: true,
  matchPosting(url) {
    const parts = url.pathname.split("/").filter(Boolean);
    const isDetail =
      parts.length === 2 ||
      (parts.length === 3 && parts[2]?.toLowerCase() === "application");
    if (!isDetail || !parts[0] || !parts[1]) return null;
    if (parts[1] === "embed") return null;
    return {
      board: parts[0],
      postingId: parts[1],
      apiUrl: `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(parts[0])}?includeCompensation=true`,
      boardMode: "board_list",
    };
  },
  embedded: {
    // Ashby's embed script loads `<posting>?embed=js` into the employer's page.
    url(hostedUrl) {
      const url = new URL(hostedUrl);
      url.searchParams.set("embed", "js");
      return url.href;
    },
    read(html, postingId) {
      const data = object(scriptJson(html, "window.__appData"));
      const posting = object(data.posting);
      const organization = object(data.organization);
      const company = string(organization.name).trim();
      if (string(posting.id) !== postingId || !company) return null;
      const careersPage = URL.parse(string(organization.customJobsPageUrl));
      return {
        company,
        careersPage:
          careersPage &&
          (careersPage.protocol === "https:" ||
            careersPage.protocol === "http:")
            ? careersPage.href
            : null,
      };
    },
  },
};
