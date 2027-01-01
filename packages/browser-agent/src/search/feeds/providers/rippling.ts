import { object, string } from "../feed-values";
import {
  type Adapter,
  uniqueNonEmpty,
  bodyText,
  httpUrlOrUndefined,
} from "../ats-adapter";

export const RIPPLING: Adapter = {
  provider: "rippling",
  listsOnlyActiveOpenings: true,
  match(url) {
    if (url.hostname.toLowerCase() !== "ats.rippling.com") return null;
    const parts = url.pathname.split("/").filter(Boolean);
    const locale = /^[a-z]{2}-[A-Z]{2}$/u.test(parts[0] ?? "")
      ? parts.shift()
      : null;
    const board = parts[0] ?? "";
    if (!board) return null;
    const isBoard =
      parts.length === 1 ||
      (parts.length === 2 && parts[1]?.toLowerCase() === "jobs");
    const isDetail =
      (parts.length === 3 && parts[1]?.toLowerCase() === "jobs") ||
      (parts.length === 4 &&
        parts[1]?.toLowerCase() === "jobs" &&
        parts[3]?.toLowerCase() === "apply");
    if (!isBoard && !isDetail) return null;
    return {
      board: new URL(
        `${locale ? `/${locale}` : ""}/${encodeURIComponent(board)}/jobs`,
        url,
      ).href,
      endpoint: `https://api.rippling.com/platform/api/ats/v1/board/${encodeURIComponent(board)}/jobs`,
      detail: isDetail ? (parts[2] ?? null) : null,
    };
  },
  rows: null,
  total: (_data, _offset, rows) =>
    rows
      ? new Set(rows.map((entry) => string(object(entry).uuid)).filter(Boolean))
          .size
      : null,
  listUrl: (address) => address.endpoint,
  card: (_data, row, address) => {
    const uuid = string(row.uuid);
    const rawUrl = httpUrlOrUndefined(string(row.url));
    return {
      url: rawUrl ?? `${address.board}/${encodeURIComponent(uuid)}`,
      location: string(object(row.workLocation).label),
      id: uuid,
      extra: string(object(row.department).label),
    };
  },
  detailUrl: (address) =>
    `${address.endpoint}/${encodeURIComponent(address.detail!)}`,
  detail(data, card, detailId) {
    const workLocations = Array.isArray(data.workLocations)
      ? data.workLocations.filter(
          (place): place is string => typeof place === "string",
        )
      : [];
    const descObj =
      data.description && typeof data.description === "object"
        ? object(data.description)
        : null;
    const description = descObj
      ? bodyText(descObj.company, descObj.role)
      : bodyText(data.description);
    const canonicalUrl = httpUrlOrUndefined(string(data.url));
    const payRanges = Array.isArray(data.payRangeDetails)
      ? uniqueNonEmpty(
          data.payRangeDetails.map((entry) => {
            const row = object(entry);
            const min =
              typeof row.rangeStart === "number" ? String(row.rangeStart) : "";
            const max =
              typeof row.rangeEnd === "number" ? String(row.rangeEnd) : "";
            const currency = string(row.currency);
            const freq = string(row.frequency);
            const bounds = min && max ? `${min}–${max}` : min || max;
            return bounds
              ? [currency, bounds, freq].filter(Boolean).join(" ")
              : "";
          }),
        ).join("; ")
      : "";
    return {
      title: string(data.name) || string(data.title),
      company: string(data.companyName) || card?.companyHint || "",
      location: workLocations.join("; "),
      locationDetails: workLocations,
      jobLocations: workLocations,
      description,
      employmentType:
        string(object(data.employmentType).id) ||
        string(object(data.employmentType).label) ||
        null,
      department:
        string(object(data.department).name) ||
        string(object(data.department).base_department) ||
        null,
      team: null,
      salaryText: payRanges || null,
      postedAt: string(data.createdOn) || null,
      closed: data.activeJobApplication === false,
      sourceJobId: string(data.uuid) || detailId || "",
      ...(canonicalUrl ? { canonicalUrl } : {}),
      ...(canonicalUrl ? { applicationUrl: canonicalUrl } : {}),
      metadata: {
        ...(typeof data.activeJobApplication === "boolean"
          ? { activeJobApplication: data.activeJobApplication }
          : {}),
        ...(typeof data.hasAIEvaluationsEnabled === "boolean"
          ? { hasAIEvaluationsEnabled: data.hasAIEvaluationsEnabled }
          : {}),
      },
    };
  },
};
