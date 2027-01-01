import { ExternalLink } from "lucide-react";

import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";

import { previewLabel, SourceOpenings } from "../openings/source-openings";

import { type SourceLead as Lead } from "./source-lead-types";
import type { useSourceLeads } from "./use-source-leads";

export function SourceLeadRow({
  site,
  model,
}: {
  site: Lead;
  model: ReturnType<typeof useSourceLeads>;
}) {
  const { busy, previews, visit, opening } = model;
  const { picked, toggle } = model.picks;
  return (
    <li key={site.url} className="py-2">
      <div className="flex items-center gap-2">
        <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
          <Checkbox
            aria-label={`Select ${site.label}`}
            checked={picked.has(site.url)}
            disabled={busy}
            onCheckedChange={(value) => toggle(site, value === true)}
          />
          <span className="grid min-w-0 gap-1 wrap-anywhere">
            <span className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-semibold">{site.label}</span>
              <span className="text-xs text-foreground-muted">
                {site.url.replace(/^https?:\/\//, "")}
              </span>
            </span>
            <span className="text-xs text-foreground-soft">
              {[site.example.title, site.example.location]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </span>
        </label>
        <span className="shrink-0 text-right text-xs leading-5 text-foreground-muted">
          {site.jobs.toLocaleString()} saved
          <span className="block">{site.goodFits.toLocaleString()} at 65+</span>
        </span>
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={previews.expanded === site.url}
          aria-label={`${previews.expanded === site.url ? "Hide" : "Preview"} openings at ${site.label}`}
          aria-description={
            previews.results.has(site.url)
              ? previewLabel(previews.results.get(site.url))
              : undefined
          }
          disabled={
            busy || (previews.waiting && !previews.results.has(site.url))
          }
          onClick={() => {
            const expanded = previews.expanded === site.url;
            previews.expand(expanded ? null : site.url);
            if (!expanded && !previews.results.has(site.url))
              void previews.check([site]);
          }}
        >
          {previews.expanded === site.url
            ? "Hide"
            : previewLabel(previews.results.get(site.url))}
        </Button>
        <Button
          variant="ghost"
          size="toolbar"
          aria-label={`Open ${site.label}`}
          title={site.url}
          disabled={busy}
          onClick={() => visit(site.url)}
        >
          <ExternalLink aria-hidden />
        </Button>
      </div>
      {previews.expanded === site.url && previews.results.has(site.url) && (
        <SourceOpenings
          site={site}
          answer={previews.results.get(site.url)!}
          refresh={() => void previews.check([site])}
          checking={previews.waiting}
          disabled={busy}
          visit={visit}
          opening={opening}
        />
      )}
    </li>
  );
}
