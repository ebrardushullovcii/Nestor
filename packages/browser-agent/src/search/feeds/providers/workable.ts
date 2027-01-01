import { object, string } from "../feed-values";
import {
  type Adapter,
  uniqueNonEmpty,
  locationList,
  locations,
  bodyText,
} from "../ats-adapter";

/** Workable's unpaginated widget list: one row per location, no total. */
const workableWidget: Omit<
  Adapter,
  "provider" | "listsOnlyActiveOpenings" | "match" | "detailUrl" | "detail"
> = {
  rows: "jobs",
  total: () => null,
  listUrl: (address) => address.endpoint,
  card: (data, row, address) => ({
    url: string(row.shortcode)
      ? address.board + "/j/" + encodeURIComponent(string(row.shortcode))
      : string(row.url),
    location:
      locations(row.locations) ||
      [row.city, row.country].map(string).filter(Boolean).join(", "),
    company: string(data.name),
    id: string(row.shortcode),
    extra: [
      string(row.employment_type),
      row.telecommuting === true ? "Remote" : "",
    ]
      .filter(Boolean)
      .join("\n"),
    postedAtText: string(row.published_on),
  }),
};

const WORKABLE_TYPES: Record<string, string> = {
  full: "Full-time",
  part: "Part-time",
  contract: "Contract",
  temporary: "Temporary",
  internship: "Internship",
};

const WORKABLE_WORKPLACES: Record<string, string> = {
  remote: "Remote",
  hybrid: "Hybrid",
  on_site: "On-site",
};

export const WORKABLE: Adapter = (() => {
  const shared = {
    provider: "workable",
    listsOnlyActiveOpenings: true,
    match(url) {
      if (url.hostname !== "apply.workable.com") return null;
      const parts = url.pathname.split("/").filter(Boolean);
      const isDetail =
        (parts.length === 3 && parts[1] === "j") ||
        (parts.length === 4 &&
          parts[1] === "j" &&
          parts[3]?.toLowerCase() === "apply");
      if (!parts[0] || parts[0] === "api" || (parts.length !== 1 && !isDetail))
        return null;
      return {
        board: new URL("/" + parts[0], url).href,
        endpoint: new URL(
          "/api/v1/widget/accounts/" + encodeURIComponent(parts[0]),
          url,
        ).href,
        detail: isDetail ? (parts[2] ?? null) : null,
      };
    },
    detailUrl: (address) =>
      new URL(
        `/api/v2/accounts/${encodeURIComponent(new URL(address.board).pathname.slice(1))}/jobs/${encodeURIComponent(address.detail!)}`,
        address.board,
      ).href,
    detail(job, card, detailId) {
      const locationDetails = uniqueNonEmpty([
        ...locationList(job.locations),
        ...locationList(job.location),
      ]);
      const department = Array.isArray(job.department)
        ? uniqueNonEmpty(job.department.map(string)).join(", ") || null
        : string(job.department) || null;
      const workplace = string(job.workplace);
      const state = string(job.state);
      const primaryBody = bodyText(job.description, job.requirements);
      const description = primaryBody
        ? bodyText(job.description, job.requirements, job.benefits)
        : "";
      return {
        title: string(job.title),
        company: string(object(job.company).name) || card?.companyHint || "",
        location: locationDetails.join("; "),
        locationDetails,
        jobLocations: locationDetails,
        description,
        remote: job.remote === true || workplace === "remote",
        hybrid: workplace === "hybrid",
        onsite: workplace === "on_site" || workplace === "onsite",
        employmentType:
          WORKABLE_TYPES[string(job.type)] ?? (string(job.type) || null),
        department,
        team: null,
        salaryText: null,
        postedAt: string(job.published) || null,
        closed: Boolean(state && state !== "published"),
        sourceJobId: string(job.shortcode) || detailId || "",
        metadata: {
          ...(state ? { state } : {}),
          ...(workplace ? { workplace } : {}),
          ...(typeof job.remote === "boolean" ? { remote: job.remote } : {}),
          ...(job.locations !== undefined ? { locations: job.locations } : {}),
        },
      };
    },
  } satisfies Pick<
    Adapter,
    "provider" | "listsOnlyActiveOpenings" | "match" | "detailUrl" | "detail"
  >;
  // The paginated list the hosted board itself reads: one row per vacancy
  // with every location, and the total the board reports.
  return {
    ...shared,
    rows: "results",
    total: (data) =>
      typeof data.total === "number" &&
      Number.isSafeInteger(data.total) &&
      data.total >= 0
        ? data.total
        : null,
    query: (offset, previous) =>
      offset === 0
        ? {}
        : string(previous?.nextPage)
          ? { token: string(previous?.nextPage) }
          : null,
    listUrl: (address) =>
      new URL(
        `/api/v3/accounts/${encodeURIComponent(new URL(address.board).pathname.slice(1))}/jobs`,
        address.board,
      ).href,
    employer: {
      url: (address) =>
        new URL(
          `/api/v1/accounts/${encodeURIComponent(new URL(address.board).pathname.slice(1))}`,
          address.board,
        ).href,
      name: (data) => string(data.name),
    },
    card: (_data, row, address) => ({
      url: address.board + "/j/" + encodeURIComponent(string(row.shortcode)),
      location: locations(row.locations) || locations(row.location),
      id: string(row.shortcode),
      extra: [
        WORKABLE_TYPES[string(row.type)] ?? string(row.type),
        WORKABLE_WORKPLACES[string(row.workplace)] ??
          (row.remote === true ? "Remote" : ""),
        Array.isArray(row.department)
          ? uniqueNonEmpty(row.department.map(string)).join(", ")
          : string(row.department),
      ]
        .filter(Boolean)
        .join("\n"),
      postedAtText: string(row.published),
    }),
    fallback: { ...shared, ...workableWidget },
  } satisfies Adapter;
})();
