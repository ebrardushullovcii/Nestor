import { object, string } from "../feed-values";
import {
  type Adapter,
  uniqueNonEmpty,
  bodyText,
  httpUrlOrUndefined,
} from "../ats-adapter";

export const SMARTRECRUITERS: Adapter = {
  provider: "smartrecruiters",
  listsOnlyActiveOpenings: true,
  match(url) {
    const host = url.hostname.toLowerCase();
    if (
      host !== "jobs.smartrecruiters.com" &&
      host !== "careers.smartrecruiters.com"
    )
      return null;
    const parts = url.pathname.split("/").filter(Boolean);
    const company = parts[0] ?? "";
    if (!company || parts.length > 2) return null;
    const rawPosting = parts[1] ?? "";
    const postingId = rawPosting ? (rawPosting.split("-")[0] ?? "") : "";
    if (rawPosting && !postingId) return null;
    return {
      board: new URL(`/${encodeURIComponent(company)}`, url).href,
      endpoint: `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(company)}/postings`,
      detail: postingId || null,
    };
  },
  rows: "content",
  total: (data) =>
    typeof data.totalFound === "number" &&
    Number.isSafeInteger(data.totalFound) &&
    data.totalFound >= 0
      ? data.totalFound
      : null,
  listUrl: (address, offset = 0) =>
    `${address.endpoint}?limit=100&offset=${offset}`,
  card: (_data, row, address) => {
    const loc = object(row.location);
    const locText =
      string(loc.fullLocation) ||
      uniqueNonEmpty([
        string(loc.city),
        string(loc.region),
        string(loc.country).toUpperCase(),
      ]).join(", ");
    const id = string(row.id);
    return {
      url: `${address.board}/${encodeURIComponent(id)}`,
      location: locText,
      company: string(object(row.company).name),
      id,
      extra: uniqueNonEmpty([
        loc.remote === true ? "Remote" : "",
        loc.hybrid === true ? "Hybrid" : "",
        string(object(row.department).label),
        string(object(row.typeOfEmployment).label),
      ]).join("\n"),
      postedAtText: string(row.releasedDate),
    };
  },
  detailUrl: (address) =>
    `${address.endpoint}/${encodeURIComponent(address.detail!)}`,
  detail(data, card, detailId) {
    const loc = object(data.location);
    const locText =
      string(loc.fullLocation) ||
      uniqueNonEmpty([
        string(loc.city),
        string(loc.region),
        string(loc.country).toUpperCase(),
      ]).join(", ");
    const locationDetails = uniqueNonEmpty([locText]);
    const sections = object(object(data.jobAd).sections);
    const description = bodyText(
      object(sections.companyDescription).text,
      object(sections.jobDescription).text,
      object(sections.qualifications).text,
      object(sections.additionalInformation).text,
    );
    const canonicalUrl = httpUrlOrUndefined(string(data.postingUrl));
    const applicationUrl =
      httpUrlOrUndefined(string(data.applyUrl)) ?? canonicalUrl;
    return {
      title: string(data.name) || string(data.title),
      company: string(object(data.company).name) || card?.companyHint || "",
      location: locText,
      locationDetails,
      jobLocations: locationDetails,
      description,
      employmentType: string(object(data.typeOfEmployment).label) || null,
      department: string(object(data.department).label) || null,
      team: string(object(data.function).label) || null,
      salaryText: null,
      postedAt: string(data.releasedDate) || null,
      closed: data.active === false,
      remote: loc.remote === true,
      hybrid: loc.hybrid === true,
      onsite: loc.remote === false && loc.hybrid === false,
      sourceJobId: string(data.id) || detailId || "",
      ...(canonicalUrl ? { canonicalUrl } : {}),
      ...(applicationUrl ? { applicationUrl } : {}),
      metadata: {
        ...(typeof data.active === "boolean" ? { active: data.active } : {}),
        ...(string(data.refNumber)
          ? { refNumber: string(data.refNumber) }
          : {}),
        ...(string(object(data.experienceLevel).label)
          ? { experienceLevel: string(object(data.experienceLevel).label) }
          : {}),
      },
    };
  },
};
