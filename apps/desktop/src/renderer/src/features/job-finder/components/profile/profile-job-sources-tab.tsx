import { useContext, useEffect, useRef, useState } from "react";
import type { ContextType } from "react";
import { UNSAFE_LocationContext as LocationContext } from "react-router-dom";
import type {
  JobSite,
  JobSiteListSort,
  JobSitePage,
  JobSiteYieldMetrics,
  SourceInstructionArtifact,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { FitText } from "@renderer/components/ui/fit-text";
import { Input } from "@renderer/components/ui/input";
import { HintTip } from "@renderer/components/ui/tooltip";
import { useToast } from "@renderer/components/ui/toast";
import {
  EmptyPane,
  ListDetailLayout,
  ListPane,
  ListRowFrame,
  NO_SELECTION,
  clearSelected,
  countSelected,
  stepSelectAll,
  toggleSelection,
  useListKeys,
  useStoreList,
  type ListSelection,
} from "@renderer/features/job-lists";
import { useSiteDetail } from "@renderer/features/job-lists/use-site-detail";
import { AddSites } from "@renderer/features/job-lists/add-sites";
import { ListEmpty } from "@renderer/features/job-lists/list-empty";
import { SourceLeadsButton } from "../source-leads";
import { getJobFinderScrollBehavior } from "../../lib/job-finder-scroll-behavior";

export interface FindJobSitesPromptContext {
  targetRoles?: readonly string[] | undefined;
  locations?: readonly string[] | undefined;
  workModes?: readonly string[] | undefined;
  currentLocation?: string | null | undefined;
  headline?: string | null | undefined;
}

/** Builds a strictly user-initiated starter prompt tailored to the person's saved roles and area. */
export function buildFindJobSitesStarterPrompt(
  context?: FindJobSitesPromptContext,
): string {
  const listed = (values: readonly string[] = []) =>
    [...new Set(values.map((v) => v.trim()).filter(Boolean))].join(" / ");
  const roles = listed(context?.targetRoles) || context?.headline?.trim();
  const home = context?.currentLocation?.trim();
  const locations = listed(context?.locations);
  const modes = listed(context?.workModes);
  return [
    "Read my profile and find new job sites that match it.",
    roles && `My focus is ${roles}.`,
    home && `I live in ${home}.`,
    locations && `My preferred locations are ${locations}.`,
    modes && `I prefer ${modes} work.`,
    "Check where I can actually work, including remote hiring limits. Compare my current sites and recent results with direct employer pages and regional or specialist boards. Show new options with links to relevant openings and explain any uncertainty. Leave my sites unchanged.",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * `site=` in the route: the site whose card a link (a Needs you step) asked
 * to open, with the visit's key so the same link opened again still counts.
 * Read without throwing where no router is mounted.
 */
function useRequestedSite(): { id: number; visit: string } | null {
  const context = useContext(LocationContext) as ContextType<
    typeof LocationContext
  > | null;
  const location = context?.location;
  if (!location) return null;
  const id = Number(new URLSearchParams(location.search).get("site"));
  return Number.isInteger(id) && id > 0
    ? { id, visit: `${location.key}:${id}` }
    : null;
}

/** A source's health in plain human words. Avoids showing "Healthy" when
 * search guidance has not been verified yet so rows never contradict the
 * unverified-sites summary bar above them. When most sites failed together
 * (the same outage the summary bar asks to check the connection for), a
 * failed site reads "Not reached" rather than a wall of "Failed". */
function describeHealth(
  health: string,
  validated: boolean,
  widespreadOutage = false,
  enabled = true,
): string | null {
  if (health === "unknown") return "Not searched yet";
  if (health === "failed" && widespreadOutage) return "Not reached";
  if (health === "healthy") return validated ? (enabled ? "Working" : "Healthy") : null;
  const words = health.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What a row's health word means, for its hover hint. */
function describeHealthHint(
  health: string,
  widespreadOutage = false,
): string | null {
  if (health === "failed" && widespreadOutage)
    return "Not reached: the last search couldn't load this site. Most of your sites failed together, which usually means the connection dropped. Check your connection, then check the sites again.";
  switch (health) {
    case "unknown":
      return "Not searched yet: the next search reads this site for the first time.";
    case "healthy":
      return "Working: the last search read this site's jobs normally.";
    case "failed":
      return "Failed: the last search couldn't read this site. Open it to see why, then check it again.";
    case "blocked":
      return "Blocked: the site stopped the last search (for example a security check). Open it to see what it needs.";
    case "needs_sign_in":
      return "Needs sign in: sign in to this site in the Job Finder browser, then check it again.";
    default:
      return null;
  }
}

const EMPTY_SITE_COUNTS: JobSitePage["counts"] = {
  all: 0,
  enabled: 0,
  disabled: 0,
  needs_attention: 0,
  unchecked: 0,
};
import {
  describeSiteVerification,
  ProfileDiscoveryTargetRow,
  type SiteCheckTarget,
  type SiteDebugActions,
} from "./profile-discovery-target-row";
import { SiteIcon } from "../site-icon";
import { StatusBadge } from "../status-badge";
import {
  describeSiteYieldSentHint,
  formatSiteYieldRowCandidates,
} from "./profile-site-yield-card";
import {
  describeSiteProfile,
  siteSignedOutAt,
} from "./profile-site-account-card";

/**
 * The sites a list selection names, read page by page for the same search
 * and filter: an explicit pick can span pages, and "all" means every match
 * but the ones unticked.
 */
type SiteListFilter =
  | "all"
  | "enabled"
  | "disabled"
  | "needs_attention"
  | "unchecked";

function parseRequestedSiteFilter(
  value: string | null | undefined,
): SiteListFilter | null {
  if (
    value === "all" ||
    value === "enabled" ||
    value === "disabled" ||
    value === "needs_attention" ||
    value === "unchecked"
  ) {
    return value;
  }
  return null;
}

export async function readSelectedSites(query: {
  text: string;
  filter: SiteListFilter;
  sort: JobSiteListSort;
  selection: ListSelection;
}): Promise<SiteCheckTarget[]> {
  const targets: SiteCheckTarget[] = [];
  const picked = (site: JobSite) =>
    query.selection.all
      ? !query.selection.ids.has(site.id)
      : query.selection.ids.has(site.id);
  let cursor: string | null = null;
  for (;;) {
    const page: JobSitePage = await window.nestor.jobs.run("list_sites", {
      text: query.text,
      filter: query.filter,
      ...(query.sort !== "label" ? { sort: query.sort } : {}),
      limit: 100,
      cursor,
    });
    for (const site of page.rows)
      if (picked(site)) targets.push({ id: String(site.id), label: site.label });
    if (!page.nextCursor || page.rows.length === 0) break;
    cursor = page.nextCursor;
  }
  return targets;
}

export function ProfileJobSourcesTab(
  props: SiteDebugActions & {
    accountEmail?: string | null;
    requestedFilter?: string | null;
    sourceInstructionArtifacts: readonly SourceInstructionArtifact[];
    assistantStarterContext?: FindJobSitesPromptContext | undefined;
  },
) {
  const { showToast } = useToast();
  const [text, setText] = useState("");
  const [filter, setFilter] = useState<SiteListFilter>(
    () => parseRequestedSiteFilter(props.requestedFilter) ?? "all",
  );
  useEffect(() => {
    const requested = parseRequestedSiteFilter(props.requestedFilter);
    if (requested) {
      setFilter(requested);
    }
  }, [props.requestedFilter]);
  const [sort, setSort] = useState<JobSiteListSort>("label");
  // One continuous list: more sites load as the person scrolls, and only
  // the rows in view are drawn, so 100+ sites cost what 20 do.
  const requestKey = JSON.stringify([text, filter, sort]);
  const list = useStoreList<
    JobSite,
    JobSitePage["counts"],
    Pick<JobSitePage, "selected" | "enabledTotal">
  >({
    key: requestKey,
    holdKey: "job-sites",
    pageSize: 50,
    emptyCounts: EMPTY_SITE_COUNTS,
    load: async ({ cursor, limit }) => {
      const page = await window.nestor.jobs.run("list_sites", {
        text,
        filter,
        ...(sort !== "label" ? { sort } : {}),
        limit,
        cursor,
      });
      return { ...page, totalCapped: false };
    },
    refreshOn: (change) => change.cause === "sites",
  });
  // Another search, filter or sort is another list, not rows leaving this
  // one. Its rows are new once they arrive; until then the previous rows
  // stay drawn as stale.
  const [shownList, setShownList] = useState({
    rows: list.rows,
    key: requestKey,
  });
  if (shownList.rows !== list.rows)
    setShownList({ rows: list.rows, key: requestKey });
  const shownKey = shownList.rows === list.rows ? shownList.key : requestKey;
  const [yieldBySiteId, setYieldBySiteId] = useState<
    Record<string, JobSiteYieldMetrics>
  >({});
  const requestedSite = useRequestedSite();
  // A linked site opens straight away, on any page and whatever the filter.
  const [activeId, setActiveId] = useState<number | null>(
    requestedSite?.id ?? null,
  );
  const [selection, setSelection] = useState<ListSelection>(NO_SELECTION);
  const { site, error: detailError } = useSiteDetail(activeId);
  const revealSite = useRef<number | null>(null);
  const requestedVisit = requestedSite?.visit ?? null;
  const requestedId = requestedSite?.id ?? null;
  useEffect(() => {
    if (requestedId === null) return;
    setActiveId(requestedId);
    revealSite.current = requestedId;
  }, [requestedVisit, requestedId]);
  // Once its details show, bring the site's account card into view.
  useEffect(() => {
    const id = revealSite.current;
    if (id === null || site?.id !== id) return;
    // Cleared once shown, so a reload of the site before the frame retries.
    const frame = window.requestAnimationFrame(() => {
      revealSite.current = null;
      const card = document.getElementById(`site-${id}-account`);
      card?.scrollIntoView?.({
        behavior: getJobFinderScrollBehavior(window),
        block: "start",
      });
      card?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [site, requestedVisit]);
  useEffect(() => {
    const aiBridge = window.nestor?.ai;
    if (!aiBridge) return;
    let live = true;
    const loadYield = () => {
      void aiBridge
        .getSiteYieldMetrics({ windowDays: 30 })
        .then((response) => {
          if (live) setYieldBySiteId(response.bySiteId);
        })
        .catch(() => undefined);
    };
    loadYield();
    const stop = window.nestor.jobs.onChange((change) => {
      if (
        change.cause === "sites" ||
        change.cause === "found" ||
        change.cause === "fit" ||
        change.cause === "application"
      ) {
        loadYield();
      }
    });
    return () => {
      live = false;
      stop();
    };
  }, []);
  // A new search, filter or sort starts from its own first row; the first
  // render keeps a linked site.
  const query = JSON.stringify([text, filter, sort]);
  const shownQuery = useRef(query);
  useEffect(() => {
    if (shownQuery.current === query) return;
    shownQuery.current = query;
    setSelection(clearSelected);
    setActiveId(null);
  }, [query]);
  useEffect(() => {
    if (activeId === null && !list.loading)
      setActiveId(list.rows[0]?.id ?? null);
  }, [activeId, list.loading, list.rows]);
  const selectedCount = countSelected(selection, list.total);
  // The summary bar's outage rule (10+ enabled sites, 80%+ needing
  // attention), read from the list's counts.
  const widespreadOutage =
    list.counts.enabled >= 10 &&
    list.counts.needs_attention / list.counts.enabled >= 0.8;
  const [changing, setChanging] = useState<boolean | null>(null);
  useListKeys({
    rows: list.rows,
    activeId,
    setActiveId,
    toggle: (id, shift) =>
      setSelection((current) => toggleSelection(current, id, shift, list.rows)),
    selectAll: () =>
      setSelection((current) =>
        stepSelectAll(
          current,
          list.rows,
          list.nextCursor === null && list.rows.length >= list.total,
        ),
      ),
    clearSelection: () => setSelection(NO_SELECTION),
    loadMore: () => void list.loadMore(),
  });
  const setEnabled = async (enabled: boolean) => {
    setChanging(enabled);
    try {
      const result = await window.nestor.jobs.run("set_sites_enabled", {
        text,
        filter,
        enabled,
        selection: selection.all
          ? { all: true, except: [...selection.ids] }
          : { ids: [...selection.ids] },
      });
      setSelection(NO_SELECTION);
      showToast({
        title: `Turned ${enabled ? "on" : "off"} ${result.changed.toLocaleString()} site${result.changed === 1 ? "" : "s"}`,
        tone: "success",
      });
    } catch (reason) {
      showToast({
        title:
          reason instanceof Error ? reason.message : "Could not update sites.",
        tone: "warning",
      });
    } finally {
      setChanging(null);
    }
  };
  const [readingSelection, setReadingSelection] = useState(false);
  const onCheckSites = props.onCheckSites;
  const checkSelected = async () => {
    if (!onCheckSites) return;
    setReadingSelection(true);
    try {
      const targets = await readSelectedSites({ text, filter, sort, selection });
      if (targets.length === 0) return;
      setSelection(NO_SELECTION);
      onCheckSites(targets);
    } catch (reason) {
      showToast({
        title:
          reason instanceof Error
            ? reason.message
            : "Could not read the selected sites.",
        tone: "warning",
      });
    } finally {
      setReadingSelection(false);
    }
  };
  return (
    <section
      className="grid grid-cols-[minmax(0,1fr)] gap-2.5 pb-3"
      aria-label="Job sites"
    >
      <div className="relative flex min-w-0 flex-wrap items-start gap-2 [&>div:has(textarea)]:basis-full">
        <AddSites
          onAdded={(id) => {
            setActiveId(id);
          }}
        />
        <SourceLeadsButton />
      </div>
      {(list.error ?? detailError) ? (
        <p role="alert">{list.error ?? detailError}</p>
      ) : null}
      {/* At 1280×720, keep the split tall enough for 5+ list rows and the
          detail header + account card actions above the fold. The list
          scrolls on its own (no page bar), so the split takes that room
          and keeps S6 bottom breathing room inside the tab. */}
      <div className="split:h-[clamp(24rem,calc(100dvh-18.5rem),44rem)]">
        <ListDetailLayout
          detailId="profile-sites-list-detail"
          list={
            <ListPane
              label="Job sites"
              listKey={shownKey}
              noun="site"
              rows={list.rows}
              stale={shownKey !== requestKey || list.stale}
              summary={
                <span className="tabular-nums">
                  {`${list.total.toLocaleString()} ${list.total === 1 ? "site" : "sites"}`}
                  {filter === "all" &&
                  list.total === list.counts.all &&
                  list.total > list.counts.enabled
                    ? ` · ${list.counts.enabled.toLocaleString()} enabled`
                    : ""}
                </span>
              }
              total={list.total}
              totalCapped={false}
              loading={list.loading}
              // The tab's first read paints placeholder rows at once; a new
              // search or filter keeps the short wait.
              immediatePlaceholder={!list.countsKnown}
              hasMore={list.nextCursor !== null}
              onLoadMore={() => void list.loadMore()}
              variableRowHeight
              windowed
              activeId={activeId}
              selection={selection}
              selectedCount={selectedCount}
              onSelectionChange={setSelection}
              toolbar={
                <>
                  <Input
                    aria-label="Find a site"
                    className="min-w-20 flex-1"
                    placeholder="Find a site"
                    size="toolbar"
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                  />
                  <select
                    aria-label="Site filter"
                    className="h-8 min-w-0 max-w-28 shrink rounded-(--radius-button) border border-(--control-border) bg-transparent px-2 text-(length:--text-small)"
                    value={filter}
                    onChange={(event) =>
                      setFilter(event.target.value as typeof filter)
                    }
                  >
                    <option value="all">All</option>
                    <option value="enabled">Enabled</option>
                    <option value="disabled">Disabled</option>
                    <option value="needs_attention">Needs attention</option>
                    <option value="unchecked">Unchecked</option>
                  </select>
                  <select
                    aria-label="Site sort"
                    className="h-8 min-w-0 max-w-28 shrink rounded-(--radius-button) border border-(--control-border) bg-transparent px-2 text-(length:--text-small)"
                    value={sort}
                    onChange={(event) =>
                      setSort(event.target.value as JobSiteListSort)
                    }
                  >
                    <option value="label">Name</option>
                    <option value="spend_desc">30d spend</option>
                    <option value="fit65_desc">30d matches</option>
                  </select>
                </>
              }
              bulkActions={
                <>
                  {onCheckSites ? (
                    <Button
                      aria-label={`Check ${selectedCount.toLocaleString()} selected`}
                      disabled={
                        readingSelection || props.isSiteCheckRunning === true
                      }
                      pending={readingSelection}
                      size="toolbar"
                      title={
                        props.isSiteCheckRunning
                          ? "A site check is running. Stop it or wait for it to finish."
                          : "Check how to search each selected site, one after another"
                      }
                      variant="outline"
                      onClick={() => {
                        void checkSelected();
                      }}
                    >
                      Check selected
                    </Button>
                  ) : null}
                  <Button
                    aria-label={`Turn on ${selectedCount.toLocaleString()} selected`}
                    disabled={changing !== null}
                    pending={changing === true}
                    size="toolbar"
                    onClick={() => {
                      void setEnabled(true);
                    }}
                  >
                    Turn on
                  </Button>
                  <Button
                    aria-label={`Turn off ${selectedCount.toLocaleString()} selected`}
                    disabled={changing !== null}
                    pending={changing === false}
                    size="toolbar"
                    variant="outline"
                    onClick={() => {
                      void setEnabled(false);
                    }}
                  >
                    Turn off
                  </Button>
                </>
              }
              renderRow={(row, state) => {
                const verification = describeSiteVerification(row);
                const yieldCandidates = formatSiteYieldRowCandidates(
                  yieldBySiteId[String(row.id)],
                );
                const yieldLine = yieldCandidates[0] ?? null;
                const siteProfile = row.siteProfile
                  ? describeSiteProfile(row.siteProfile, row).label
                  : null;
                const healthLabel =
                  (row.health === "unknown" &&
                    (siteProfile || yieldLine || row.lastSearchedAt)) ||
                  // "Signed out" already says what the sign-in health would.
                  siteSignedOutAt(row.siteProfile, row)
                    ? null
                    : (describeHealth(
                        row.health,
                        row.instructionStatus === "validated",
                        widespreadOutage,
                        row.enabled,
                      ) ??
                      (!siteProfile && !yieldLine && row.health === "healthy"
                        ? "Searched"
                        : null));
                const prefixParts = [healthLabel, siteProfile].filter(
                  (part): part is string => Boolean(part),
                );
                const statusCandidates = [
                  ...new Set(
                    (yieldCandidates.length > 0
                      ? [
                          ...yieldCandidates.map((candidate) =>
                            [...prefixParts, candidate].join(" · "),
                          ),
                          ...(prefixParts.length > 0
                            ? [prefixParts.join(" · ")]
                            : []),
                          ...(healthLabel ? [healthLabel] : []),
                        ]
                      : [
                          ...(prefixParts.length > 0
                            ? [prefixParts.join(" · ")]
                            : []),
                          ...(healthLabel ? [healthLabel] : []),
                        ]
                    ).filter(Boolean),
                  ),
                ];
                const fullStatusLine = statusCandidates[0] ?? "";
                // The whole line (D3) and what its words mean.
                const statusHint = [
                  fullStatusLine ? `${fullStatusLine}.` : null,
                  healthLabel
                    ? describeHealthHint(row.health, widespreadOutage)
                    : null,
                  yieldCandidates.length > 0
                    ? `Last ${yieldBySiteId[String(row.id)]?.windowDays ?? 30} days: the dollar figure is AI spend on this site, and good matches are its jobs scoring 65 or more.`
                    : null,
                  describeSiteYieldSentHint(yieldBySiteId[String(row.id)]),
                ]
                  .filter(Boolean)
                  .join(" ");
                const statusNode = fullStatusLine ? (
                  <HintTip content={statusHint}>
                    <span className="flex min-w-0 flex-1">
                      {statusCandidates.length > 1 ? (
                        <FitText
                          candidates={statusCandidates}
                          className="text-inherit"
                          keepShortest
                          title={null}
                        />
                      ) : (
                        <span className="truncate">{fullStatusLine}</span>
                      )}
                    </span>
                  </HintTip>
                ) : (
                  ""
                );
                const normalizedUrl = row.url
                  .trim()
                  .replace(/^https?:\/\//iu, "")
                  .replace(/^www\./iu, "")
                  .replace(/\/+$/u, "")
                  .toLowerCase();
                const normalizedLabel = row.label
                  .trim()
                  .replace(/^https?:\/\//iu, "")
                  .replace(/^www\./iu, "")
                  .replace(/\/+$/u, "")
                  .toLowerCase();
                const redundantUrl =
                  normalizedUrl === normalizedLabel ||
                  normalizedUrl === `${normalizedLabel}/jobs` &&
                    normalizedLabel.includes("/");
                return (
                  <ListRowFrame
                    {...state}
                    id={row.id}
                    title={row.label}
                    titleLead={<SiteIcon url={row.url} />}
                    meta={redundantUrl ? "" : row.url}
                    status={statusNode}
                    nameParts={{
                      badge: row.enabled ? "On" : "Off",
                      status: fullStatusLine || null,
                      trailing: verification?.listLabel ?? null,
                    }}
                    trailing={
                      verification ? (
                        <HintTip content={verification.hint}>
                          <span className="inline-flex min-w-0">
                            <StatusBadge tone={verification.tone}>
                              {verification.listLabel}
                            </StatusBadge>
                          </span>
                        </HintTip>
                      ) : undefined
                    }
                    badge={
                      <HintTip
                        content={
                          row.enabled
                            ? "On: searches include this site. Select it and use Turn off to skip it."
                            : "Off: searches skip this site. Select it and use Turn on to include it."
                        }
                      >
                        <span className="text-xs">
                          {row.enabled ? "On" : "Off"}
                        </span>
                      </HintTip>
                    }
                    onActivate={setActiveId}
                    onToggle={(id, shift) =>
                      setSelection((current) =>
                        toggleSelection(current, id, shift, list.rows),
                      )
                    }
                  />
                );
              }}
              empty={
                text ? (
                  <ListEmpty
                    action={{
                      label: "Clear filter",
                      onClick: () => setText(""),
                    }}
                    title={`No site matches “${text.trim()}”`}
                  />
                ) : filter !== "all" ? (
                  <ListEmpty
                    action={{
                      label: "Show all sites",
                      onClick: () => setFilter("all"),
                    }}
                    title="No site fits this filter"
                  />
                ) : (
                  <ListEmpty
                    detail="Searches look at the job sites you add above."
                    title="No job sites yet"
                  />
                )
              }
            />
          }
          detail={
            site ? (
              <ProfileDiscoveryTargetRow
                key={site.id}
                {...props}
                target={site}
                yieldMetrics={yieldBySiteId[String(site.id)]}
                instructionArtifact={
                  props.sourceInstructionArtifacts.find(
                    (artifact) =>
                      artifact.id ===
                      (site.validatedInstructionId ?? site.draftInstructionId),
                  ) ?? null
                }
                onRemoved={() =>
                  setActiveId(
                    list.rows.find((row) => row.id !== site.id)?.id ?? null,
                  )
                }
              />
            ) : (
              <EmptyPane label="Site details">
                Pick a site to see it here.
              </EmptyPane>
            )
          }
        />
      </div>
    </section>
  );
}
