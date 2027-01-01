import { openingKey } from "./source-openings";

import type {
  CheckedOpeningsProps as Props,
  OpeningFilter as Filter,
  CheckedOpening as Opening,
  CheckedSite as Site,
  OpeningPreview as Preview,
} from "./checked-opening-types";
const DAY = 24 * 60 * 60 * 1000;

export function openingRow(
  site: Site,
  row: Preview["openings"][number],
  key: string,
  checked: number,
): Opening {
  const date = Date.parse(row.postedAt ?? "");
  return {
    ...row,
    site,
    key,
    titleGroup: JSON.stringify([site.url, row.title.trim().toLowerCase()]),
    posted: Number.isFinite(date) ? date : null,
    checked,
    text: [row.title, row.location, site.label, site.url]
      .join(" ")
      .toLowerCase(),
  };
}

export function collectOpenings(
  sites: Props["sites"],
  results: Props["results"],
) {
  const rows: Opening[] = [];
  const boards = new Map<string, Site>();
  const labels = new Map<string, number>();
  for (const site of sites)
    labels.set(site.label, (labels.get(site.label) ?? 0) + 1);
  const seen = new Set<string>();
  const identities = new Set<string>();
  const repeated = new Set<string>();
  const notes: string[] = [];
  let verified = 0;
  let empty = 0;
  let checking = 0;
  let unchecked = 0;
  for (const board of sites) {
    const site =
      labels.get(board.label) === 1
        ? board
        : {
            ...board,
            label: board.label + " · " + board.url.replace(/^https?:\/\//, ""),
          };
    boards.set(site.url, site);
    const result = results.get(site.url);
    if (!result) unchecked++;
    else if (result === "checking") checking++;
    else if (result === "failed" || result.count == null) {
      notes.push(
        site.label +
          " · " +
          (result === "failed"
            ? "Couldn’t reach the site"
            : result.warning || "Couldn’t verify openings"),
      );
    } else {
      verified++;
      if (result.count === 0 && !result.openings.length) empty++;
      if (result.warning) notes.push(site.label + " · " + result.warning);
    }
    if (typeof result === "object")
      collectCheckedRows(site, result, { rows, seen, identities, repeated });
  }
  // Sort once per set of previews. Do not pass an unreported date off as new.
  rows.sort((a, b) => (b.posted ?? 0) - (a.posted ?? 0));
  const siteStatus = describeCheckedSites(sites.length, {
    notes,
    verified,
    empty,
    checking,
    unchecked,
  });
  return { rows, notes, siteStatus, empty, seen, boards, repeated };
}

function describeCheckedSites(
  count: number,
  {
    notes,
    verified,
    empty,
    checking,
    unchecked,
  }: {
    notes: string[];
    verified: number;
    empty: number;
    checking: number;
    unchecked: number;
  },
) {
  const unverified = count - verified - checking - unchecked;
  const summary = [
    `${verified} of ${count} ${count === 1 ? "site" : "sites"} verified`,
    empty && `${empty} with no openings`,
    unverified && `${unverified} unverified`,
    checking && `${checking} checking`,
    unchecked && `${unchecked} unchecked`,
  ]
    .filter(Boolean)
    .join(" · ");
  return count !== 1 || notes.length || empty
    ? summary
    : unchecked
      ? "Availability not checked"
      : checking
        ? "Checking…"
        : "Verified";
}

export function matchingOpenings(
  rows: Opening[],
  { saved, picks }: Props["opening"],
  criteria: { filter: Filter; terms: string[]; period: string },
) {
  const { filter } = criteria;
  const matches = [];
  const boards = new Map<string, string[]>();
  let selected = 0;
  let retry = true;
  for (const row of rows) {
    const id = saved.get(row.key) ?? row.savedJobId;
    const pick = id == null && row.url ? picks.get(row.key) : undefined;
    // Apply the display filters only after collecting picks across every page.
    if (pick && row.url) {
      const urls = boards.get(row.site.url) ?? [];
      urls.push(row.url);
      boards.set(row.site.url, urls);
      selected++;
      if (!pick.problem) retry = false;
    }
    if (matchesOpening(row, id, Boolean(pick), criteria))
      matches.push({ row, id, pick });
  }
  // Keep this dialog's saves ahead of existing jobs, newest first.
  if (filter === "saved" && saved.size) {
    const order = new Map([...saved.keys()].map((key, index) => [key, index]));
    matches.sort(
      (a, b) => (order.get(b.row.key) ?? -1) - (order.get(a.row.key) ?? -1),
    );
  }
  return { matches, boards, selected, retry };
}

export type Match = ReturnType<typeof matchingOpenings>["matches"][number];

// A group is navigation, never posting identity. Every requisition keeps
// its own URL, selection and saved stage, even at the same location.
export function groupTitles(matches: Match[], enabled: boolean) {
  const groups = new Map<string, Match[]>();
  const list: Match[][] = [];
  for (const match of matches) {
    const key = match.row.titleGroup;
    const group = enabled && groups.get(key);
    if (group) group.push(match);
    else {
      const entry = [match];
      list.push(entry);
      if (enabled) groups.set(key, entry);
    }
  }
  return list;
}

function collectCheckedRows(
  site: Site,
  result: Preview,
  {
    rows,
    seen,
    identities,
    repeated,
  }: {
    rows: Opening[];
    seen: Set<string>;
    identities: Set<string>;
    repeated: Set<string>;
  },
) {
  const checked = Date.parse(result.checkedAt);
  for (const [index, row] of result.openings.entries()) {
    const key = row.url
      ? openingKey(site.url, row.url)
      : JSON.stringify([site.url, index]);
    if (seen.has(key)) continue;
    seen.add(key);
    const identity = JSON.stringify([site.url, row.title, row.location]);
    if (identities.has(identity)) repeated.add(identity);
    identities.add(identity);
    rows.push(openingRow(site, row, key, checked));
  }
}

function matchesOpening(
  row: Opening,
  id: number | null | undefined,
  picked: boolean,
  {
    filter,
    period,
    terms,
  }: { filter: Filter; terms: string[]; period: string },
) {
  if (filter === "selected" && !picked) return false;
  if (filter === "saved" && id == null) return false;
  if (filter === "unsaved" && id != null) return false;
  if (period === "unknown" && row.posted !== null) return false;
  if (
    (period === "week" || period === "day") &&
    (row.posted === null ||
      row.posted > row.checked ||
      row.checked - row.posted > (period === "week" ? 7 : 1) * DAY)
  )
    return false;

  return terms.every((term) => row.text.includes(term));
}
