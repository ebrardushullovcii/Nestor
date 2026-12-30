import { useMemo, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronRight, ExternalLink } from "lucide-react";
import type { JobCommandOutput } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { Input } from "@renderer/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@renderer/components/ui/select";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";
import {
  OPENINGS_PAGER_BUTTON_CLASS,
  openingKey,
  postedDate,
  type useOpeningActions,
  useStableOpeningsPager,
} from "./source-openings";

type Preview = JobCommandOutput<"preview_source_lead">;
type Site = { url: string; label: string };
type Props = {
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
type Filter = "all" | "unsaved" | "saved" | "selected";
type Opening = Preview["openings"][number] & {
  key: string;
  site: Site;
  text: string;
  titleGroup: string;
  posted: number | null;
  checked: number;
  previous?: boolean;
};
const PAGE = 5;
const DAY = 24 * 60 * 60 * 1000;

function openingRow(
  site: Site,
  row: Preview["openings"][number],
  key: string,
  checked: number,
): Opening {
  const date = Date.parse(row.postedAt ?? "");
  return {
    ...row,
    site,
    key,
    titleGroup: JSON.stringify([site.url, row.title.trim().toLowerCase()]),
    posted: Number.isFinite(date) ? date : null,
    checked,
    text: [row.title, row.location, site.label, site.url]
      .join(" ")
      .toLowerCase(),
  };
}

function collectOpenings(sites: Props["sites"], results: Props["results"]) {
  const rows: Opening[] = [];
  const boards = new Map<string, Site>();
  const labels = new Map<string, number>();
  for (const site of sites)
    labels.set(site.label, (labels.get(site.label) ?? 0) + 1);
  const seen = new Set<string>();
  const identities = new Set<string>();
  const repeated = new Set<string>();
  const notes: string[] = [];
  let verified = 0;
  let empty = 0;
  let checking = 0;
  let unchecked = 0;
  for (const board of sites) {
    const site =
      labels.get(board.label) === 1
        ? board
        : {
            ...board,
            label: board.label + " · " + board.url.replace(/^https?:\/\//, ""),
          };
    boards.set(site.url, site);
    const result = results.get(site.url);
    if (!result) unchecked++;
    else if (result === "checking") checking++;
    else if (result === "failed" || result.count == null) {
      notes.push(
        site.label +
          " · " +
          (result === "failed"
            ? "Couldn’t reach the site"
            : result.warning || "Couldn’t verify openings"),
      );
    } else {
      verified++;
      if (result.count === 0 && !result.openings.length) empty++;
      if (result.warning) notes.push(site.label + " · " + result.warning);
    }
    if (typeof result === "object") {
      const checked = Date.parse(result.checkedAt);
      for (const [index, row] of result.openings.entries()) {
        const key = row.url
          ? openingKey(site.url, row.url)
          : JSON.stringify([site.url, index]);
        if (seen.has(key)) continue;
        seen.add(key);
        const identity = JSON.stringify([site.url, row.title, row.location]);
        if (identities.has(identity)) repeated.add(identity);
        identities.add(identity);
        rows.push(openingRow(site, row, key, checked));
      }
    }
  }
  const unverified = sites.length - verified - checking - unchecked;
  const summary = [
    `${verified} of ${sites.length} ${sites.length === 1 ? "site" : "sites"} verified`,
    empty && `${empty} with no openings`,
    unverified && `${unverified} unverified`,
    checking && `${checking} checking`,
    unchecked && `${unchecked} unchecked`,
  ]
    .filter(Boolean)
    .join(" · ");
  // Sort once per set of previews. Do not pass an unreported date off as new.
  rows.sort((a, b) => (b.posted ?? 0) - (a.posted ?? 0));
  const siteStatus =
    sites.length !== 1 || notes.length || empty
      ? summary
      : unchecked
        ? "Availability not checked"
        : checking
          ? "Checking…"
          : "Verified";
  return { rows, notes, siteStatus, empty, seen, boards, repeated };
}

function matchingOpenings(
  rows: Opening[],
  { saved, picks }: Props["opening"],
  filter: Filter,
  terms: string[],
  period: string,
) {
  const matches = [];
  const boards = new Map<string, string[]>();
  let selected = 0;
  let retry = true;
  for (const row of rows) {
    const id = saved.get(row.key) ?? row.savedJobId;
    const pick = id == null && row.url ? picks.get(row.key) : undefined;
    // Apply the display filters only after collecting picks across every page.
    if (pick && row.url) {
      const urls = boards.get(row.site.url) ?? [];
      urls.push(row.url);
      boards.set(row.site.url, urls);
      selected++;
      if (!pick.problem) retry = false;
    }
    if (filter === "selected" && !pick) continue;
    if (filter === "saved" && id == null) continue;
    if (filter === "unsaved" && id != null) continue;
    if (period === "unknown" && row.posted !== null) continue;
    if (
      (period === "week" || period === "day") &&
      (row.posted === null ||
        row.posted > row.checked ||
        row.checked - row.posted > (period === "week" ? 7 : 1) * DAY)
    )
      continue;
    if (terms.every((term) => row.text.includes(term)))
      matches.push({ row, id, pick });
  }
  // Keep this dialog's saves ahead of existing jobs, newest first.
  if (filter === "saved" && saved.size) {
    const order = new Map([...saved.keys()].map((key, index) => [key, index]));
    matches.sort(
      (a, b) => (order.get(b.row.key) ?? -1) - (order.get(a.row.key) ?? -1),
    );
  }
  return { matches, boards, selected, retry };
}

type Match = ReturnType<typeof matchingOpenings>["matches"][number];

// A group is navigation, never posting identity. Every requisition keeps
// its own URL, selection and saved stage, even at the same location.
function groupTitles(matches: Match[], enabled: boolean) {
  const groups = new Map<string, Match[]>();
  const list: Match[][] = [];
  for (const match of matches) {
    const key = match.row.titleGroup;
    const group = enabled && groups.get(key);
    if (group) group.push(match);
    else {
      const entry = [match];
      list.push(entry);
      if (enabled) groups.set(key, entry);
    }
  }
  return list;
}

export function CheckedOpenings({
  sites,
  results,
  opening,
  busy,
  checking = false,
  siteActions,
  onAsk,
  visit,
  perform,
  setNotice,
}: Props) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [page, setPage] = useState(0);
  const [period, setPeriod] = useState("any");
  const [focus, setFocus] = useState<{
    key: string;
    name: string;
    page: number;
  } | null>(null);
  const [progress, setProgress] = useState("");
  const { picks, setPicks } = opening;
  const preview = useMemo(
    () => collectOpenings(sites, results),
    [sites, results],
  );
  const { notes, siteStatus, empty } = preview;
  const rows = useMemo(() => {
    // Keep picked rows visible across failed checks or a changed board,
    // without sorting the whole inventory again for each checkbox click.
    const previous: Opening[] = [];
    for (const [key, pick] of picks) {
      const site = preview.boards.get(pick.board);
      if (site && !preview.seen.has(key))
        previous.push({
          ...openingRow(
            site,
            { ...pick.row, unverified: true },
            key,
            pick.checked,
          ),
          previous: true,
        });
    }
    return previous.length ? preview.rows.concat(previous) : preview.rows;
  }, [picks, preview]);
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const { matches, boards, selected, retry } = matchingOpenings(
    rows,
    opening,
    filter,
    terms,
    period,
  );

  const list = groupTitles(
    focus ? matches.filter((m) => m.row.titleGroup === focus.key) : matches,
    !focus && (filter === "all" || filter === "unsaved"),
  );
  const grouped = !focus && list.length < matches.length;
  const current = Math.min(
    page,
    Math.max(0, Math.ceil(list.length / PAGE) - 1),
  );
  const start = current * PAGE;
  const end = Math.min(start + PAGE, list.length);
  const pager = useStableOpeningsPager(
    current,
    list.length > PAGE,
    [filter, period, query, focus?.key ?? ""].join("\u0000"),
  );
  function show(value: Filter) {
    setFilter(value);
    setFocus(null);
    setPage(0);
    if (value === "selected") {
      setQuery("");
      setPeriod("any");
    }
  }

  const save = () =>
    void perform("save selected openings", async () => {
      let added = 0;
      let existing = 0;
      let processed = 0;
      try {
        for (const [board, urls] of boards) {
          setProgress(`Saving jobs · Site ${++processed} of ${boards.size}…`);
          const result = await opening.saveBoard(board, urls).catch(() => null);
          const confirmed = new Set(result?.saved.map((job) => job.url));
          for (const job of result?.saved ?? []) {
            if (job.added) added++;
            else existing++;
          }
          const remaining = urls.filter((url) => !confirmed.has(url));
          if (remaining.length) {
            const failures = new Map(
              result?.failed?.map(({ url, reason }) => [url, reason]),
            );
            const missing = new Set(result?.missing);
            setPicks((prev) => {
              const next = new Map(prev);
              for (const url of remaining) {
                const key = openingKey(board, url);
                const pick = prev.get(key);
                if (!pick) continue;
                const problem =
                  failures.get(url) ??
                  (missing.has(url)
                    ? "The site didn’t return this opening. Check the listing or retry."
                    : "Couldn’t save from this site. Try again.");
                next.set(key, { ...pick, problem });
              }
              return next;
            });
          }
        }
        const left = selected - added - existing;
        setNotice(
          [
            added && `${added} saved to Found.`,
            existing && `${existing} already saved. No stage changes.`,
            left && `${left} couldn’t be saved. Retry the remaining selection.`,
          ]
            .filter(Boolean)
            .join(" "),
        );
        setQuery("");
        setPeriod("any");
        show(left ? "selected" : "saved");
      } finally {
        setProgress("");
      }
    });

  const saveLabel =
    progress ||
    (selected && retry
      ? `Retry ${selected} selected`
      : selected
        ? `Save ${selected} to Found`
        : "Save to Found");
  // Two title lines and one metadata line fit this minimum. A page with
  // more wrapped titles must not push the footer out from under the pointer.
  const pageRowClass = list.length > PAGE ? "min-h-17 py-1" : "py-2";

  return (
    <section
      aria-label="Openings across selected sites"
      data-checked-openings
      className="@container/openings grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-1 text-sm"
    >
      {siteActions && (
        <div className="col-span-full min-w-0 @min-[21rem]/openings:col-span-1 [&_button]:px-1.5">
          {siteActions}
        </div>
      )}
      {rows.length > 0 && (
        // At the smallest sidebar width the selection actions share the
        // footer instead of wrapping either toolbar above the openings.
        <div className="order-last col-span-full flex items-center gap-1 @min-[21rem]/openings:order-none @min-[21rem]/openings:col-span-1">
          <HintTip content="Save jobs to Found without adding sites to future searches.">
            <Button
              aria-label={saveLabel}
              className="px-1.5 tabular-nums @min-[22rem]/openings:px-2"
              size="xs"
              pending={!!progress}
              disabled={busy || checking || !selected}
              onClick={save}
            >
              {progress
                ? "Saving…"
                : selected
                  ? `${retry ? "Retry" : "Save"} ${selected}`
                  : "Save"}
            </Button>
          </HintTip>
          {selected > 0 && onAsk && (
            <Button
              aria-label="Ask about selected"
              title="Ask about selected"
              className="px-1.5 @min-[22rem]/openings:px-2"
              size="xs"
              variant="outline"
              disabled={busy || checking}
              onClick={() => onAsk(boards)}
            >
              Ask
            </Button>
          )}
        </div>
      )}
      {!rows.length ? (
        <p className="col-span-full" role="status">
          {!sites.length
            ? "Select sites to see their openings."
            : empty === sites.length
              ? "All selected sites reported no openings."
              : checking
                ? "Checking public listings…"
                : "No opening details are available yet. Check the sites again or open their links."}
        </p>
      ) : (
        <>
          <div className="col-span-full flex min-w-0 items-center gap-1">
            {focus && (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="All titles"
                title="All titles"
                disabled={busy}
                onClick={() => {
                  setPage(focus.page);
                  setFocus(null);
                }}
              >
                <ArrowLeft aria-hidden />
              </Button>
            )}
            <Input
              className="min-w-0 flex-1"
              size="toolbar"
              type="search"
              aria-label="Filter checked openings"
              placeholder="Filter…"
              value={query}
              disabled={busy}
              onChange={(event) => {
                setQuery(event.target.value);
                setPage(0);
              }}
            />
            <Select
              disabled={busy}
              value={filter}
              onValueChange={(next) => show(next as Filter)}
            >
              <SelectTrigger
                aria-label="Show openings"
                className="w-fit gap-1 data-[size=toolbar]:px-2"
                size="toolbar"
              >
                <SelectValue>
                  {filter === "selected" ? "Selected" : undefined}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                <SelectItem value="unsaved">Unsaved</SelectItem>
                <SelectItem value="saved">Saved</SelectItem>
                <SelectItem disabled={!selected} value="selected">
                  {`Selected (${selected})`}
                </SelectItem>
              </SelectContent>
            </Select>
            <Select
              disabled={busy}
              value={period}
              onValueChange={(next) => {
                setPeriod(next);
                setPage(0);
              }}
            >
              <SelectTrigger
                aria-label="Date posted"
                className="w-fit gap-1 data-[size=toolbar]:px-2"
                size="toolbar"
              >
                <SelectValue>
                  {period === "any"
                    ? "All dates"
                    : period === "day"
                      ? "24 hours"
                      : period === "week"
                        ? "7 days"
                        : "Undated"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="any">All dates</SelectItem>
                <SelectItem value="day">Past 24 hours</SelectItem>
                <SelectItem value="week">Past 7 days</SelectItem>
                <SelectItem value="unknown">Date unknown</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {focus && (
            <p className="col-span-full wrap-anywhere text-xs text-foreground-muted">
              {focus.name}
            </p>
          )}
          {!list.length ? (
            <p className="col-span-full" role="status">
              {terms.length || period !== "any" || focus
                ? "No openings match this filter."
                : filter === "saved"
                  ? "No saved jobs in these openings."
                  : filter === "selected"
                    ? "No openings selected."
                    : "All these openings are already saved."}
            </p>
          ) : (
            <ul
              ref={pager.listRef}
              className="col-span-full min-w-0 content-start divide-y divide-(--surface-panel-border)"
            >
              {list.slice(start, end).map((group) => {
                const { row, id, pick } = group[0]!;
                const { key, title, site, url } = row;
                const base = `${title} at ${site.label}`;
                if (group.length > 1) {
                  const places = [
                    ...new Set(
                      group.map((item) => item.row.location).filter(Boolean),
                    ),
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
                        onClick={() => {
                          setFocus({
                            key: row.titleGroup,
                            name: base,
                            page: current,
                          });
                          setPage(0);
                        }}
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
                const duplicate =
                  url &&
                  preview.repeated.has(
                    JSON.stringify([site.url, title, row.location]),
                  );
                const locationName =
                  focus && row.location ? `${base}, ${row.location}` : base;
                const name = duplicate
                  ? locationName + " · " + url
                  : locationName;
                const meta = [
                  site.label,
                  row.location,
                  row.previous
                    ? "From an earlier check"
                    : row.unverified && "Unverified link",
                  row.posted == null
                    ? "Date unknown"
                    : postedDate(row.postedAt),
                ]
                  .filter(Boolean)
                  .join(" · ");
                const info = (
                  <span className="grid min-w-0 gap-0.5">
                    <span
                      className="line-clamp-2 font-medium wrap-break-word"
                      title={title}
                    >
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
                      <span className="text-xs text-foreground-muted">
                        {url}
                      </span>
                    )}
                    {pick?.problem && (
                      <span className="text-xs">{pick.problem}</span>
                    )}
                  </span>
                );
                return (
                  <li
                    key={key}
                    className={cn("flex items-center gap-2", pageRowClass)}
                  >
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
                      aria-label={
                        url ? `Open ${name}` : `Open site for ${name}`
                      }
                      title={url ?? site.url}
                      disabled={busy}
                      onClick={() => visit(url ?? site.url)}
                    >
                      {!url && "Open site"}
                      <ExternalLink aria-hidden />
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
      <footer className="col-span-full flex min-w-0 items-start justify-between gap-2 text-xs text-foreground-muted tabular-nums">
        <div className="grid min-w-0 gap-1">
          {list.length > 0 && (
            <span role="status">
              <span className="whitespace-nowrap">
                {start + 1}–{end} of {list.length.toLocaleString()}
              </span>
              {grouped
                ? ` ${list.length === 1 ? "title" : "titles"} · ${matches.length.toLocaleString()} postings`
                : ""}
            </span>
          )}
          {progress && <span role="status">{progress}</span>}
          {notes.length ? (
            <details className="min-w-0">
              <summary className="min-h-6 cursor-pointer py-1">
                {siteStatus} · Site details
              </summary>
              <ul className="mt-1 grid gap-1 wrap-anywhere">
                {notes.map((note, index) => (
                  <li key={index}>{note}</li>
                ))}
              </ul>
            </details>
          ) : (
            <span>{siteStatus}</span>
          )}
        </div>
        {list.length > PAGE && (
          // Never split: Previous and Next stay put from page to page.
          <div className="flex shrink-0 items-center gap-1">
            <Button
              size="xs"
              variant="outline"
              className={OPENINGS_PAGER_BUTTON_CLASS}
              disabled={busy || !current}
              onClick={(event) => {
                pager.hold(event.currentTarget);
                setPage(current - 1);
              }}
            >
              Previous<span className="sr-only"> openings</span>
            </Button>
            <Button
              size="xs"
              variant="outline"
              className={OPENINGS_PAGER_BUTTON_CLASS}
              disabled={busy || end === list.length}
              onClick={(event) => {
                pager.hold(event.currentTarget);
                setPage(current + 1);
              }}
            >
              Next<span className="sr-only"> openings</span>
            </Button>
          </div>
        )}
      </footer>
    </section>
  );
}
