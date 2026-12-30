import { ChevronRight, ExternalLink } from "lucide-react";

import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";

import { cn } from "@renderer/lib/cn";
import { postedDate } from "./source-openings";

import type { CheckedOpeningsProps as Props } from "./checked-opening-types";
import type { Match } from "./checked-opening-model";

type OpeningRowProps = {
  pageRowClass: string;
  busy: boolean;
  visit: Props["visit"];
  opening: Props["opening"];
  repeated: ReadonlySet<string>;
  focused: boolean;
};

export function CheckedOpeningRow({
  match: { row, id, pick },
  pageRowClass,
  busy,
  visit,
  opening,
  repeated,
  focused,
}: OpeningRowProps & { match: Match }) {
  const { key, title, site, url } = row;
  const { picks, setPicks } = opening;
  const base = `${title} at ${site.label}`;
  const duplicate =
    url && repeated.has(JSON.stringify([site.url, title, row.location]));
  const locationName =
    focused && row.location ? `${base}, ${row.location}` : base;
  const name = duplicate ? locationName + " · " + url : locationName;
  const meta = [
    site.label,
    row.location,
    row.previous
      ? "From an earlier check"
      : row.unverified && "Unverified link",
    row.posted == null ? "Date unknown" : postedDate(row.postedAt),
  ]
    .filter(Boolean)
    .join(" · ");
  const info = (
    <span className="grid min-w-0 gap-0.5">
      <span className="line-clamp-2 font-medium wrap-break-word" title={title}>
        {title}
      </span>
      {/* Single-line meta keeps every page row the same height;
                        the full multi-city list is on hover. */}
      <span
        className="truncate text-xs text-foreground-muted"
        title={`${meta}\n${site.url}`}
      >
        {meta}
      </span>
      {duplicate && (
        <span className="text-xs text-foreground-muted">{url}</span>
      )}
      {pick?.problem && <span className="text-xs">{pick.problem}</span>}
    </span>
  );
  return (
    <li key={key} className={cn("flex items-center gap-2", pageRowClass)}>
      {url && id == null ? (
        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
          <Checkbox
            aria-label={`Select ${name}`}
            checked={!!pick}
            disabled={busy}
            onCheckedChange={(value) => {
              const next = new Map(picks);
              if (value === true)
                next.set(key, {
                  board: site.url,
                  row,
                  checked: row.checked,
                });
              else next.delete(key);
              setPicks(next);
            }}
          />
          {info}
        </label>
      ) : (
        <div className="min-w-0 flex-1 pl-7">{info}</div>
      )}
      {id != null && (
        <Button
          size="sm"
          variant="ghost"
          aria-label={`View saved job ${name}`}
          disabled={busy}
          onClick={() => opening.viewJob(id)}
        >
          View saved
        </Button>
      )}
      <Button
        size={url ? "icon-sm" : "sm"}
        variant="ghost"
        aria-label={url ? `Open ${name}` : `Open site for ${name}`}
        title={url ?? site.url}
        disabled={busy}
        onClick={() => visit(url ?? site.url)}
      >
        {!url && "Open site"}
        <ExternalLink aria-hidden />
      </Button>
    </li>
  );
}

export function CheckedOpeningGroup({
  group,
  pageRowClass,
  busy,
  onOpen,
}: {
  group: Match[];
  pageRowClass: string;
  busy: boolean;
  onOpen: (key: string, name: string) => void;
}) {
  const { row } = group[0]!;
  const { title, site } = row;
  const base = `${title} at ${site.label}`;
  const places = [
    ...new Set(group.map((item) => item.row.location).filter(Boolean)),
  ];
  const picked = group.filter((item) => item.pick).length;
  const count = group.length.toLocaleString();
  return (
    <li key={row.titleGroup}>
      <Button
        variant="ghost"
        aria-label={`See ${count} postings for ${base}`}
        className={cn(
          "h-auto w-full justify-start gap-3 border-0 px-1 text-left whitespace-normal",
          pageRowClass,
        )}
        disabled={busy}
        onClick={() => onOpen(row.titleGroup, base)}
      >
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span
            className="line-clamp-2 font-medium wrap-break-word"
            title={title}
          >
            {title}
          </span>
          <span
            className="truncate text-xs font-normal text-foreground-muted"
            title={[site.label, ...places].join(" · ")}
          >
            {[
              site.label,
              places.slice(0, 3).join(" · "),
              places.length > 3 && `+${places.length - 3} more`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
        <span className="text-xs">
          {count} postings
          {picked ? ` · ${picked} selected` : ""}
        </span>
        <ChevronRight aria-hidden />
      </Button>
    </li>
  );
}
