import { type ReactNode } from "react";

import type { JobCommandOutput } from "@nestor/contracts";

import { type useOpeningActions } from "./source-openings";

type Preview = JobCommandOutput<"preview_source_lead">;
type Site = { url: string; label: string };
export type CheckedOpeningsProps = {
  sites: readonly Site[];
  results: ReadonlyMap<string, Preview | "checking" | "failed">;
  opening: ReturnType<typeof useOpeningActions>;
  busy: boolean;
  checking?: boolean;
  siteActions?: ReactNode;
  onAsk?: ((selection: ReadonlyMap<string, string[]>) => void) | undefined;
  visit: (url: string) => void;
  perform: (action: string, operation: () => Promise<void>) => Promise<void>;
  setNotice: (text: string) => void;
};
export type OpeningFilter = "all" | "unsaved" | "saved" | "selected";
export type CheckedOpening = Preview["openings"][number] & {
  key: string;
  site: Site;
  text: string;
  titleGroup: string;
  posted: number | null;
  checked: number;
  previous?: boolean;
};

export type CheckedSite = Site;
export type OpeningPreview = Preview;
