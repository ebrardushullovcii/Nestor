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
  type ListSelection,
} from "@renderer/features/job-lists";
import { useSitePage } from "@renderer/features/job-lists/use-site-page";
import { useSiteDetail } from "@renderer/features/job-lists/use-site-detail";
import { AddSites } from "@renderer/features/job-lists/add-sites";
import { ListEmpty } from "@renderer/features/job-lists/list-empty";
import { AskAssistantButton } from "../../assistant/ask-assistant-button";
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

/** A source's health in a sentence-case word or two. */
function describeHealth(health: string): string {
  if (health === "unknown") return "Not searched yet";
  const words = health.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
import {
  describeSiteVerification,
  ProfileDiscoveryTargetRow,
  type SiteCheckTarget,
  type SiteDebugActions,
} from "./profile-discovery-target-row";
import { SiteIcon } from "../site-icon";
import { StatusBadge } from "../status-badge";
import { formatSiteYieldRowCandidates } from "./profile-site-yield-card";
import {
  describeSiteProfile,
  siteSignedOutAt,
} from "./profile-site-account-card";

/**
 * The sites a list selection names, read page by page for the same search
 * and filter: an explicit pick can span pages, and "all" means every match
 * but the ones unticked.
 */
export async function readSelectedSites(query: {
  text: string;
  filter: "all" | "enabled" | "disabled" | "needs_attention";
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
  const [filter, setFilter] = useState<
    "all" | "enabled" | "disabled" | "needs_attention"
  >(props.requestedFilter === "needs_attention" ? "needs_attention" : "all");
  const [sort, setSort] = useState<JobSiteListSort>("label");
  const list = useSitePage({ text, filter, sort, limit: 25 });
  // Another page, search, filter or sort is another list, not rows leaving
  // this one. Its rows are new once they arrive; until then the previous
  // rows stay drawn as stale. Passed without this, every page turn kept the
  // previous page's 25 rows folding away between the new ones, as blank
  // strips that stayed blank while the window was not painting.
  const requestKey = JSON.stringify([text, filter, sort, list.pageIndex]);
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
  const findSitesPrompt = buildFindJobSitesStarterPrompt(
    props.assistantStarterContext,
  );
  return (
    <section
      className="grid grid-cols-[minmax(0,1fr)] gap-4"
      aria-label="Job sites"
    >
      <div className="relative flex min-w-0 flex-wrap items-start gap-2 [&>div:has(textarea)]:basis-full">
        <AddSites
          onAdded={(id) => {
            setActiveId(id);
          }}
        />
        <div className="flex flex-wrap items-center gap-2">
          <SourceLeadsButton />
          <AskAssistantButton
            label="Find sites with Assistant"
            prompt={findSitesPrompt}
          />
        </div>
      </div>
      {(list.error ?? detailError) ? (
        <p role="alert">{list.error ?? detailError}</p>
      ) : null}
      {/* At 1280×720, keep the split tall enough for the detail header +
          account card actions above the fold (~344px) while leaving room
          inside the 720px viewport for the bottom Site pages pagination bar. */}
      <div className="split:h-[clamp(21.5rem,calc(100dvh-23.5rem),39rem)]">
        <ListDetailLayout
          detailId="profile-sites-list-detail"
          list={
            <ListPane
              label="Job sites"
              listKey={shownKey}
              noun="site"
              rows={list.rows}
              stale={shownKey !== requestKey}
              total={list.total}
              totalCapped={false}
              loading={list.loading}
              // The tab's first read paints placeholder rows at once; a new
              // search or filter keeps the short wait.
              immediatePlaceholder={!list.loaded}
              hasMore={false}
              onLoadMore={() => {}}
              activeId={activeId}
              selection={selection}
              selectedCount={selectedCount}
              onSelectionChange={setSelection}
              toolbar={
                <>
                  <Input
                    aria-label="Find a site"
                    className="min-w-0 flex-1"
                    placeholder="Find a site"
                    size="toolbar"
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                  />
                  <select
                    aria-label="Site filter"
                    className="h-8 rounded-(--radius-button) border border-(--control-border) bg-transparent px-2 text-(length:--text-small)"
                    value={filter}
                    onChange={(event) =>
                      setFilter(event.target.value as typeof filter)
                    }
                  >
                    <option value="all">All</option>
                    <option value="enabled">Enabled</option>
                    <option value="disabled">Disabled</option>
                    <option value="needs_attention">Needs attention</option>
                  </select>
                  <select
                    aria-label="Site sort"
                    className="h-8 rounded-(--radius-button) border border-(--control-border) bg-transparent px-2 text-(length:--text-small)"
                    value={sort}
                    onChange={(event) =>
                      setSort(event.target.value as JobSiteListSort)
                    }
                  >
                    <option value="label">Name</option>
                    <option value="spend_desc">30d spend</option>
                    <option value="fit65_desc">30d fit ≥ 65</option>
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
                    : describeHealth(row.health);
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
                const statusNode =
                  statusCandidates.length > 1 ? (
                    <FitText
                      candidates={statusCandidates}
                      className="text-inherit"
                      keepShortest
                      title={fullStatusLine}
                    />
                  ) : (
                    fullStatusLine
                  );
                return (
                  <ListRowFrame
                    {...state}
                    id={row.id}
                    title={row.label}
                    titleLead={<SiteIcon url={row.url} />}
                    meta={row.url}
                    status={statusNode}
                    nameParts={{
                      badge: row.enabled ? "On" : "Off",
                      status: fullStatusLine || null,
                      trailing: verification?.listLabel ?? null,
                    }}
                    trailing={
                      verification ? (
                        <StatusBadge tone={verification.tone}>
                          {verification.listLabel}
                        </StatusBadge>
                      ) : undefined
                    }
                    badge={
                      <span className="text-xs">
                        {row.enabled ? "On" : "Off"}
                      </span>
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
      {list.total > 25 ? (
        <nav
          aria-label="Site pages"
          className="flex items-center justify-between gap-3 pb-3"
        >
          <Button
            size="sm"
            variant="outline"
            disabled={list.pageIndex === 0 || list.loading}
            onClick={() => {
              setActiveId(null);
              list.previous();
            }}
          >
            Previous sites
          </Button>
          <span className="text-sm">
            {list.pageIndex * 25 + 1}–{list.pageIndex * 25 + list.rows.length}{" "}
            of {list.total}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={!list.nextCursor || list.loading}
            onClick={() => {
              setActiveId(null);
              list.next();
            }}
          >
            Next sites
          </Button>
        </nav>
      ) : null}
    </section>
  );
}
