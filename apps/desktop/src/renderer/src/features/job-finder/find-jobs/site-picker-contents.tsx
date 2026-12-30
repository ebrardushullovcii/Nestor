import type { JobSiteSelection } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { Input } from "@renderer/components/ui/input";
import { type PopoverPlacement } from "@renderer/components/ui/popover";
import { cn } from "@renderer/lib/cn";
import type { Dispatch, SetStateAction } from "react";
import type { useNavigate } from "react-router-dom";
import { SiteIcon } from "../job-sites/site-icon";
import type { useSitePage } from "../job-sites/use-site-page";
import { JOB_FINDER_ROUTE_PATHS } from "../shared/job-finder-route-hrefs";
import { ManageSitesLink } from "./manage-sites-link";
import { siteDisplayName } from "./site-display-name";

export interface SitePickerProps {
  value: JobSiteSelection;
  onChange: (value: JobSiteSelection) => void;
  /** How many sites are turned on, once known (0: none yet). */
  onEnabledTotal?: (total: number) => void;
}
export function renderSitePickerContents(input: {
  navigate: ReturnType<typeof useNavigate>;
  setPlacement: Dispatch<SetStateAction<PopoverPlacement | null>>;
  filter: string;
  setFilter: Dispatch<SetStateAction<string>>;
  sites: ReturnType<typeof useSitePage>;
  ids: Set<number>;
  total: number;
  props: SitePickerProps;
}) {
  const {
    navigate,
    setPlacement,
    filter,
    setFilter,
    sites,
    ids,
    total,
    props,
  } = input;
  return total === 0 ? (
    <div className="grid gap-2 text-(length:--text-small) text-foreground-soft">
      <p>Add the job sites you use, and searches look at them.</p>
      <Button
        onClick={() => {
          setPlacement(null);
          void navigate(JOB_FINDER_ROUTE_PATHS.profileSources);
        }}
        size="sm"
        type="button"
        variant="outline"
      >
        Add sites in Profile
      </Button>
    </div>
  ) : (
    <>
      <div className="flex items-center gap-2">
        <Input
          aria-label="Find a site"
          className="flex-1"
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Find a site"
          size="toolbar"
          value={filter}
        />
        <Button
          onClick={() => props.onChange({ all: true, except: [] })}
          size="toolbar"
          type="button"
          variant="ghost"
        >
          All
        </Button>
        <Button
          onClick={() => props.onChange({ ids: [] })}
          size="toolbar"
          type="button"
          variant="ghost"
        >
          None
        </Button>
      </div>
      <ul className="grid max-h-72 list-none gap-0.5 overflow-y-auto p-0">
        {sites.rows.map((site) => (
          <li key={site.id}>
            <label className="flex cursor-pointer items-center gap-2 rounded-(--radius-small) px-1.5 py-1 hover:bg-(--surface-overlay-list)">
              <Checkbox
                checked={
                  "all" in props.value ? !ids.has(site.id) : ids.has(site.id)
                }
                onCheckedChange={() => {
                  const next = new Set(ids);
                  if (next.has(site.id)) next.delete(site.id);
                  else next.add(site.id);
                  props.onChange(
                    "all" in props.value
                      ? { all: true, except: [...next] }
                      : { ids: [...next] },
                  );
                }}
              />
              <SiteIcon url={site.url} />
              <span className="min-w-0 truncate text-(length:--text-small) text-foreground">
                {siteDisplayName(site.label, site.url)}
              </span>
            </label>
          </li>
        ))}
      </ul>
      {/* Paging only when there is more than one page. */}
      <div
        className={cn(
          "flex items-center justify-between gap-2",
          sites.pageIndex === 0 && !sites.nextCursor && "hidden",
        )}
      >
        <Button
          size="toolbar"
          variant="ghost"
          disabled={sites.pageIndex === 0 || sites.loading}
          onClick={sites.previous}
        >
          Previous sites
        </Button>
        <span className="text-xs">
          {sites.total} match{sites.total === 1 ? "" : "es"}
        </span>
        <Button
          size="toolbar"
          variant="ghost"
          disabled={!sites.nextCursor || sites.loading}
          onClick={sites.next}
        >
          Next sites
        </Button>
      </div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-(length:--text-small) text-foreground-muted">
          Only enabled sites are shown.
        </p>
        <ManageSitesLink onClick={() => setPlacement(null)} />
      </div>
    </>
  );
}
