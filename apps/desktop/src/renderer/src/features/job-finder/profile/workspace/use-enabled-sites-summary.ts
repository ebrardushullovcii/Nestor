import { useEffect, useState } from "react";
import type { JobSite, JobSitePage } from "@nestor/contracts";
import { siteSetupNeedsAttention } from "../../job-sites/accounts/profile-site-account-card";
import type { BulkSiteCheckTarget } from "./use-profile-workflow";

export interface EnabledSitesSummary {
  loading: boolean;
  total: number;
  unguided: readonly BulkSiteCheckTarget[];
  blocked: readonly Pick<JobSite, "id" | "label" | "health">[];
  unreachable: readonly Pick<JobSite, "id" | "label" | "health">[];
}

const EMPTY_ENABLED_SITES: EnabledSitesSummary = {
  loading: false,
  total: 0,
  unguided: [],
  blocked: [],
  unreachable: [],
};

/** Reads all enabled job sites (paged) while Profile › Job sites is open. */
export function useEnabledSitesSummary(active: boolean): EnabledSitesSummary {
  const [summary, setSummary] =
    useState<EnabledSitesSummary>(EMPTY_ENABLED_SITES);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!active) return undefined;
    let live = true;
    setSummary((current) => ({ ...current, loading: true }));
    void (async () => {
      try {
        const rows: JobSite[] = [];
        let cursor: string | null = null;
        for (;;) {
          const page: JobSitePage = await window.nestor.jobs.run("list_sites", {
            text: "",
            filter: "enabled",
            limit: 100,
            cursor,
          });
          rows.push(...page.rows);
          if (!page.nextCursor || page.rows.length === 0) break;
          cursor = page.nextCursor;
        }
        if (!live) return;
        const enabled = rows.filter((site) => site.enabled);
        const unguided = enabled
          .filter((site) => site.instructionStatus !== "validated")
          .map((site) => ({ id: String(site.id), label: site.label }));
        // A site search can't use and a site whose account setup waits on
        // something both need attention, as their list rows say.
        const blocked = enabled
          .filter(
            (site) =>
              site.health === "blocked" ||
              site.health === "needs_sign_in" ||
              site.health === "failed" ||
              siteSetupNeedsAttention(site.siteProfile, site),
          )
          .map((site) => ({
            id: site.id,
            label: site.label,
            health: site.health,
          }));
        const unreachable = blocked.filter((site) => site.health === "failed");
        setSummary({
          loading: false,
          total: enabled.length,
          unguided,
          blocked,
          unreachable,
        });
      } catch {
        if (live) setSummary((current) => ({ ...current, loading: false }));
      }
    })();
    return () => {
      live = false;
    };
  }, [active, revision]);

  useEffect(() => {
    if (!active) return undefined;
    return window.nestor.jobs.onChange((change) => {
      if (
        change.cause === "sites" ||
        change.cause === "profile" ||
        change.cause === "profile_activity"
      ) {
        setRevision((value) => value + 1);
      }
    });
  }, [active]);

  return summary;
}
