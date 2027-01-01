import type { ListingCard } from "@nestor/contracts";
import { htmlToPlainText } from "../html/html-to-text";
import { type Data, object, string } from "./feed-values";

export type Address = {
  board: string;
  endpoint: string;
  detail: string | null;
};

type Detail = {
  title: string;
  company: string;
  location: string;
  locationDetails: string[];
  jobLocations: string[];
  description: string;
  employmentType: string | null;
  department: string | null;
  team: string | null;
  salaryText: string | null;
  postedAt: string | null;
  closed: boolean;
  remote?: boolean;
  hybrid?: boolean;
  onsite?: boolean;
  sourceJobId?: string;
  canonicalUrl?: string;
  applicationUrl?: string;
  metadata?: Record<string, unknown>;
};

export interface Adapter {
  provider: string;
  /** True when the feed lists only currently open active requisitions. */
  listsOnlyActiveOpenings: boolean;
  match(url: URL): Address | null;
  rows: string | null;
  /**
   * The listing total this page reports: null when the provider never
   * reports one, undefined when this page does not restate it.
   */
  total(
    data: Data,
    offset: number,
    rows?: readonly unknown[],
  ): number | null | undefined;
  /**
   * The JSON body for the page at `offset`, given the previous page. Null
   * means the provider offers no further page.
   */
  query?(
    offset: number,
    previous: Data | null,
  ): Record<string, unknown> | null | undefined;
  listUrl(address: Address, offset?: number): string;
  /** A public account record that names the employer, when the list does not. */
  employer?: { url(address: Address): string; name(data: Data): string };
  /** The provider's older list, read when this one cannot be read at all. */
  fallback?: Adapter;
  card(
    data: Data,
    row: Data,
    address: Address,
    sourceLabel: string,
  ): {
    url: string;
    title?: string;
    location: string;
    company?: string;
    id?: string;
    extra?: string;
    postedAtText?: string;
  };
  detailUrl(address: Address): string;
  detail(
    data: Data,
    card: Pick<ListingCard, "companyHint" | "url">,
    detailId: string,
  ): Detail | { unlisted: string } | null;
  /** The exact tenant and endpoint identify the posting, even if its title changed. */
  identifiesByEndpoint?: boolean;
  /** A missing detail record alone cannot establish that the job was removed. */
  catalog?(data: Data): { ids: Set<string>; total: number };
}

export const uniqueNonEmpty = (values: readonly string[]): string[] => [
  ...new Set(values.map((value) => value.trim()).filter(Boolean)),
];

export const locationList = (values: unknown): string[] =>
  uniqueNonEmpty(
    (Array.isArray(values) ? values : [values]).map((value) => {
      if (typeof value === "string") return value;
      const row = object(value);
      return uniqueNonEmpty([
        string(row.city),
        string(row.region),
        string(row.country) || string(row.countryCode),
      ]).join(", ");
    }),
  );

export const locations = (values: unknown): string =>
  locationList(values).join("; ");

export const bodyText = (...sections: unknown[]): string =>
  sections
    .map((section) => htmlToPlainText(string(section)))
    .filter(Boolean)
    .join("\n\n");

export const httpUrlOrUndefined = (value: string): string | undefined => {
  const parsed = URL.parse(value.trim());
  return parsed && (parsed.protocol === "http:" || parsed.protocol === "https:")
    ? parsed.href
    : undefined;
};
