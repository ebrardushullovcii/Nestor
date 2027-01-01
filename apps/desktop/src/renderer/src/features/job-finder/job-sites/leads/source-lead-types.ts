import type { JobCommandOutput } from "@nestor/contracts";

export type SourceLeadPage = JobCommandOutput<"list_source_leads">;
export type SourceLead = SourceLeadPage["rows"][number];
export type SourceLeadReceipt = JobCommandOutput<"add_recommended_sites">;

export function siteCount(n: number) {
  return n === 1 ? "1 site" : `${n.toLocaleString()} sites`;
}
