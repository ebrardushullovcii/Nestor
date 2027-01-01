import {
  type Adapter,
  uniqueNonEmpty,
  bodyText,
  httpUrlOrUndefined,
} from "./ats-adapter";
import { object, string } from "./feed-values";
import { WORKABLE } from "./providers/workable";
import { SMARTRECRUITERS } from "./providers/smartrecruiters";
import { BAMBOOHR } from "./providers/bamboohr";
import { RIPPLING } from "./providers/rippling";

/** Provider protocols, never employer-specific policy. */
const SOURCE_CAPABILITY_RULES: readonly Adapter[] = [
  {
    provider: "workday",
    listsOnlyActiveOpenings: true,
    match(url) {
      if (!/(?:^|\.)myworkdayjobs\.com$/iu.test(url.hostname)) return null;
      const parts = url.pathname.split("/").filter(Boolean),
        locale = /^[a-z]{2}-[A-Z]{2}$/u.test(parts[0] ?? "")
          ? parts.shift()
          : null,
        site = parts.shift();
      if (!site || (parts.length && parts[0] !== "job")) return null;
      const detailParts =
        parts.length > 2 && parts.at(-1)?.toLowerCase() === "apply"
          ? parts.slice(0, -1)
          : parts;
      return {
        board: new URL(`${locale ? `/${locale}` : ""}/${site}`, url).href,
        endpoint: new URL(
          `/wday/cxs/${encodeURIComponent(url.hostname.split(".")[0] ?? "")}/${encodeURIComponent(site)}`,
          url,
        ).href,
        detail: detailParts.length ? "/" + detailParts.join("/") : null,
      };
    },
    rows: "jobPostings",
    total(data, offset) {
      // Workday's jobs endpoint reports the total on the first page only and
      // answers 0 on every later page, including pages that return listings.
      if (offset > 0 && data.total === 0) return undefined;
      if (
        typeof data.total !== "number" ||
        !Number.isSafeInteger(data.total) ||
        data.total < 0
      )
        throw new Error(
          "The public provider feed did not report its listing total.",
        );
      return data.total;
    },
    query: (offset) => ({
      appliedFacets: {},
      limit: 20,
      offset,
      searchText: "",
    }),
    listUrl: (address) => address.endpoint + "/jobs",
    card: (_data, row, address) => ({
      url: address.board + string(row.externalPath),
      location: string(row.locationsText),
      id: Array.isArray(row.bulletFields) ? string(row.bulletFields[0]) : "",
      postedAtText: string(row.postedOn),
    }),
    detailUrl: (address) => address.endpoint + address.detail,
    detail(data) {
      const job = object(data.jobPostingInfo);
      const primaryLocation = string(job.location);
      const additionalLocations = Array.isArray(job.additionalLocations)
        ? job.additionalLocations.map(string)
        : [];
      const countryDescriptor = string(object(job.country).descriptor);
      const remoteType = string(job.remoteType);
      const locationDetails = uniqueNonEmpty([
        primaryLocation,
        ...additionalLocations,
        countryDescriptor,
      ]);
      const canonicalUrl = httpUrlOrUndefined(string(job.externalUrl));
      const applicationUrl =
        httpUrlOrUndefined(string(job.applyUrl)) ?? canonicalUrl;
      return {
        title: string(job.title),
        company: string(object(data.hiringOrganization).name),
        location: locationDetails.join("; "),
        locationDetails,
        jobLocations: uniqueNonEmpty([primaryLocation, ...additionalLocations]),
        description: bodyText(job.jobDescription),
        employmentType: string(job.timeType) || null,
        department: null,
        team: null,
        salaryText: null,
        postedAt: string(job.startDate) || null,
        closed: job.canApply === false || job.posted === false,
        remote: /\bremote\b/iu.test(remoteType),
        hybrid: /\bhybrid\b/iu.test(remoteType),
        onsite: /\bon[- ]?site\b/iu.test(remoteType),
        sourceJobId: string(job.jobReqId),
        ...(canonicalUrl ? { canonicalUrl } : {}),
        ...(applicationUrl ? { applicationUrl } : {}),
        metadata: {
          ...(remoteType ? { remoteType } : {}),
          ...(countryDescriptor ? { country: countryDescriptor } : {}),
          ...(additionalLocations.length > 0
            ? { additionalLocations: uniqueNonEmpty(additionalLocations) }
            : {}),
          ...(typeof job.canApply === "boolean"
            ? { canApply: job.canApply }
            : {}),
          ...(typeof job.posted === "boolean" ? { posted: job.posted } : {}),
        },
      };
    },
  },
  WORKABLE,
  SMARTRECRUITERS,
  BAMBOOHR,
  RIPPLING,
];

export const boardOf = (url: string) => {
  const parsed = URL.parse(url);
  if (!parsed) return null;
  for (const adapter of SOURCE_CAPABILITY_RULES) {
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
