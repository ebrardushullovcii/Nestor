import {
  type Data,
  object,
  string,
  catalogMetadataIssue,
} from "../feed-values";
import { type Adapter, uniqueNonEmpty, bodyText } from "../ats-adapter";

export const BAMBOOHR: Adapter = (() => {
  function postingId(value: unknown): string {
    const id =
      typeof value === "number" && Number.isFinite(value)
        ? String(value)
        : string(value).trim();
    if (!id || ["list", ".", ".."].includes(id) || id.includes("/"))
      throw new Error("Invalid BambooHR posting ID.");
    return id;
  }

  function catalog(data: Data) {
    const total = object(data.meta).totalCount;
    if (
      typeof total !== "number" ||
      !Number.isSafeInteger(total) ||
      !Array.isArray(data.result) ||
      total < data.result.length ||
      data.message ||
      object(data.meta).message
    )
      throw new Error("Invalid BambooHR catalog or listing count.");
    const issue = catalogMetadataIssue(data, total);
    if (issue) throw new Error(issue);
    const ids = new Set<string>();
    for (const value of data.result) {
      const row = object(value);
      if (!string(row.jobOpeningName).trim())
        throw new Error("Missing BambooHR posting title.");
      const id = postingId(row.id);
      if (ids.has(id)) throw new Error("Duplicate BambooHR posting ID.");
      ids.add(id);
    }
    return { ids, total };
  }

  function postingLocations(job: Data) {
    return uniqueNonEmpty(
      [job.atsLocation, job.location].map((value) => {
        const place = object(value);
        return uniqueNonEmpty([
          string(place.city),
          string(place.state),
          string(place.province),
          string(place.postalCode),
          string(place.country),
          string(place.addressCountry),
        ]).join(", ");
      }),
    );
  }

  return {
    provider: "bamboohr",
    listsOnlyActiveOpenings: true,
    match(url) {
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        !/^(?!www\.)[a-z0-9-]+\.bamboohr\.com$/u.test(url.hostname)
      )
        return null;
      const path = /^\/careers(?:\/([^/]+)(\/detail)?)?\/?$/u.exec(
        url.pathname,
      );
      if (!path || (path[1] === "list" && path[2])) return null;
      const board = url.origin + "/careers";
      let detail = null;
      if (path[1] && path[1] !== "list") {
        try {
          detail = postingId(decodeURIComponent(path[1]));
        } catch {
          return null;
        }
      }
      return { board, endpoint: board + "/list", detail };
    },
    rows: "result",
    identifiesByEndpoint: true,
    catalog,
    total: (data) => catalog(data).total,
    query: (offset) => (offset ? null : undefined),
    listUrl: (address) => address.endpoint,
    card: (_data, row, address, sourceLabel) => {
      const id = postingId(row.id);
      return {
        id,
        title: string(row.jobOpeningName).trim(),
        url: address.board + "/" + encodeURIComponent(id),
        company: string(row.companyName) || sourceLabel,
        location: postingLocations(row).join("; "),
        extra: uniqueNonEmpty([
          string(row.departmentLabel),
          string(row.employmentStatusLabel),
          row.isRemote === true ? "Remote" : "",
        ]).join("\n"),
      };
    },
    detailUrl: (address) =>
      address.board + "/" + encodeURIComponent(address.detail!) + "/detail",
    detail(data, card, detailId) {
      const opening = object(data.result).jobOpening;
      if (data.result === null || opening === null) return null;
      const job = object(opening);
      const canonicalUrl = new URL(
        "/careers/" + encodeURIComponent(detailId),
        card.url,
      ).href;
      if (job.id !== undefined && postingId(job.id) !== detailId)
        throw new Error("BambooHR returned a different posting.");
      for (const value of [job.jobOpeningShareUrl, job.shareUrl]) {
        if (value == null) continue;
        const shareUrl = URL.parse(string(value));
        if (
          !shareUrl ||
          shareUrl.origin + shareUrl.pathname.replace(/\/$/u, "") !==
            canonicalUrl
        )
          throw new Error("BambooHR returned a different posting URL.");
      }
      const status = string(job.jobOpeningStatus).trim().toLowerCase();
      if (
        ["closed", "filled", "draft", "canceled", "cancelled"].includes(status)
      )
        return { unlisted: "BambooHR marked this posting " + status + "." };
      if (status !== "open")
        throw new Error("Unrecognized BambooHR posting status.");
      const locationDetails = postingLocations(job);
      return {
        title: string(job.jobOpeningName),
        company: string(job.companyName) || card?.companyHint || "",
        sourceJobId: detailId,
        canonicalUrl,
        applicationUrl: canonicalUrl,
        location: locationDetails.join("; "),
        locationDetails,
        jobLocations: locationDetails,
        description: bodyText(job.description),
        employmentType: string(job.employmentStatusLabel) || null,
        department: string(job.departmentLabel) || null,
        team: null,
        salaryText: string(job.compensation) || null,
        postedAt: string(job.datePosted) || null,
        closed: false,
        remote: job.isRemote === true,
        metadata: {
          atsLocation: job.atsLocation,
          location: job.location,
          locationType: job.locationType,
          isRemote: job.isRemote,
          jobOpeningStatus: job.jobOpeningStatus,
          minimumExperience: job.minimumExperience,
        },
      };
    },
  } satisfies Adapter;
})();
