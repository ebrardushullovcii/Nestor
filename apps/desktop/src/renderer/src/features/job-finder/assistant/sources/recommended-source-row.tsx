import { jobSiteLabel } from "@nestor/contracts";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { ExternalLink } from "lucide-react";
import type { useOpeningActions } from "../../job-sites/openings/source-openings";
import { OpeningAction } from "../../job-sites/openings/source-openings";
import { openUrlInJobFinderBrowser } from "../../shared/navigation/open-outside-links";

import type { Dispatch, SetStateAction } from "react";
import { type RecommendationChoice } from "./recommended-source-choices";

const postingDate = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

/** Keep the calendar date printed by the employer across time zones. */
function formatExampleDate(posted: string): string {
  const date = /^(\d{4}-\d{2}-\d{2})(?:T|$)/u.exec(posted.trim())?.[1];
  if (!date) return posted;
  const parsed = new Date(date);
  return Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().startsWith(date)
    ? postingDate.format(parsed)
    : posted;
}

const EXAMPLE_STALE_MS = 30 * 86_400_000;

/** Flags observed example dates that fall outside the default 30-day search window. */
function isObservedExampleStale(
  posted: string | undefined,
  nowMs = Date.now(),
): boolean {
  const text = posted?.trim();
  if (!text) return false;
  const direct = Date.parse(text);
  if (Number.isFinite(direct)) return nowMs - direct > EXAMPLE_STALE_MS;
  const match = text
    .toLowerCase()
    .match(
      /(?:^|\b)(\d+)\s*\+?\s*(d|day|days|w|wk|wks|week|weeks|mo|mos|month|months|y|yr|yrs|year|years)\b/u,
    );
  if (!match) return false;
  const count = Number(match[1]);
  const unit = match[2]!;
  if (unit.startsWith("d")) return count > 30;
  if (unit.startsWith("w")) return count * 7 > 30;
  if (unit.startsWith("mo") || unit.startsWith("y")) return count >= 1;
  return false;
}

export function RecommendedSourceRow({
  choice,
  choices,
  editing,
}: {
  choice: RecommendationChoice;
  choices: RecommendationChoice[];
  editing: {
    busy: boolean;
    disabled: boolean;
    opening: ReturnType<typeof useOpeningActions>;
    knownJobs: ReadonlyMap<string, number>;
    setSelection: Dispatch<SetStateAction<Map<string, boolean>>>;
  };
}) {
  const { site, key, aliasOf, current, picked } = choice;
  const { busy, disabled, opening, knownJobs, setSelection } = editing;
  const label = site.label ?? jobSiteLabel(site.url);
  const example = site.example;
  const address = site.url.replace(/^https?:\/\//, "");
  const sameLabel = choices.some(
    (other) =>
      other.site.url !== site.url &&
      (other.site.label ?? jobSiteLabel(other.site.url)) === label,
  );
  const name = sameLabel ? label + " · " + address : label;
  return (
    <li className="grid min-w-0 gap-1.5 py-2 first:pt-0 last:pb-0">
      <div className="flex items-start gap-2">
        <label className="flex min-w-0 flex-1 items-start gap-2">
          {aliasOf ? null : (
            <Checkbox
              aria-label={`${current ? "Compare" : "Add"} ${name}`}
              disabled={busy || disabled}
              checked={picked}
              onCheckedChange={(checked) =>
                setSelection((previous) =>
                  new Map(previous).set(key, checked === true),
                )
              }
            />
          )}
          <span className="min-w-0 wrap-anywhere font-medium">
            {label}
            {aliasOf && !current && (
              <span className="block font-normal text-foreground-muted">
                Same job site as {aliasOf}
              </span>
            )}
            {current && (
              <span className="block font-normal text-foreground-muted">
                {current.enabled ? "In Job sites" : "In Job sites · Off"}
              </span>
            )}
          </span>
        </label>
        <button
          className="shrink-0 text-(--link)"
          type="button"
          title={site.url}
          aria-label={`Open ${name}`}
          onClick={() => openUrlInJobFinderBrowser(site.url)}
        >
          <ExternalLink aria-hidden className="size-4" />
        </button>
      </div>
      <div className="grid min-w-0 gap-1 pl-6 text-xs leading-5 text-foreground-soft wrap-anywhere">
        <p className="text-foreground-muted">
          {[address, site.region].filter(Boolean).join(" · ")}
        </p>
        {site.reason && <p>{site.reason}</p>}
        {example && (
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <button
                type="button"
                title={example.url}
                className="text-left text-(--link) underline-offset-4 hover:underline"
                onClick={() => openUrlInJobFinderBrowser(example.url)}
              >
                {[
                  example.title,
                  example.location,
                  example.posted &&
                    `posted ${formatExampleDate(example.posted)}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}{" "}
                <ExternalLink aria-hidden className="inline size-3" />
              </button>
              {isObservedExampleStale(example.posted) && (
                <span
                  className="inline-flex shrink-0 items-center rounded-full border border-(--control-border) bg-(--surface-panel) px-1.5 py-0.5 text-xs leading-4 font-medium text-foreground-muted"
                  data-example-stale
                >
                  Older than 30d
                </span>
              )}
            </span>
            <OpeningAction
              name={sameLabel ? example.title + " at " + name : example.title}
              board={site.url}
              disabled={busy}
              opening={opening}
              row={{
                title: example.title,
                url: example.url,
                savedJobId: knownJobs.get(example.url) ?? null,
              }}
            />
          </div>
        )}
      </div>
    </li>
  );
}
