import { useMemo, useState } from "react";
import { type JobFinderGlobalSearchEntry } from "./search-entries";
import {
  JOB_FINDER_ROUTE_PATHS,
  JOB_FINDER_SETTINGS_AI_HREF,
} from "../shared/navigation/job-finder-route-hrefs";
import { entryKey } from "./search-entries";
const RECENT_KEY = "nestor.workspace-search.recent.v1";

/**
 * Every screen and the settings people reach for most, offered the moment
 * ⌘K opens: an empty search is a launcher, never a blank box waiting for
 * two characters.
 */
const GO_TO_ENTRIES: readonly JobFinderGlobalSearchEntry[] = [
  ["home", "Home", "Your next step", "/job-finder/home"],
  [
    "discovery",
    "Find jobs",
    "Search and triage",
    JOB_FINDER_ROUTE_PATHS.discovery,
  ],
  [
    "review-queue",
    "Shortlisted",
    "Resumes and applying",
    JOB_FINDER_ROUTE_PATHS.reviewQueue,
  ],
  [
    "needs-you",
    "Needs you",
    "Questions and steps waiting on you",
    "/job-finder/actions",
  ],
  [
    "applications",
    "Applications",
    "Where each application stands",
    JOB_FINDER_ROUTE_PATHS.applications,
  ],
  [
    "schedule",
    "Schedule",
    "Interviews, assignments and follow-ups",
    JOB_FINDER_ROUTE_PATHS.schedule,
  ],
  [
    "profile",
    "Profile",
    "Experience and documents",
    JOB_FINDER_ROUTE_PATHS.profile,
  ],
  [
    "job-sources",
    "Job sites",
    "Profile · Manage job sites",
    JOB_FINDER_ROUTE_PATHS.profileSources,
  ],
  [
    "settings",
    "Settings",
    "Applying, AI, appearance",
    JOB_FINDER_ROUTE_PATHS.settings,
  ],
  [
    "settings-ai",
    "AI behavior",
    "Settings · provider, model and API key",
    JOB_FINDER_SETTINGS_AI_HREF,
  ],
].map(([id, title, subtitle, href]) => ({
  href: href!,
  id: `screen:go:${id}`,
  kind: "screen" as const,
  metadata: [],
  subtitle: subtitle!,
  title: title!,
}));

/** Quiet shortcuts for frequent scale workflows, shown only inside ⌘K. */
const QUICK_ACTION_ENTRIES: readonly JobFinderGlobalSearchEntry[] = [
  [
    "sites-attention",
    "Job sites needing attention",
    "Failing or signed-out sites",
    `${JOB_FINDER_ROUTE_PATHS.profileSources}&show=needs_attention`,
  ],
  [
    "ready-to-send",
    "Ready to send",
    "Filled forms waiting for Send",
    "/job-finder/actions?group=ready",
  ],
  [
    "quiet-14",
    "Quiet 14+ days",
    "No reply for 14+ days",
    `${JOB_FINDER_ROUTE_PATHS.applications}?applications=${encodeURIComponent(
      JSON.stringify({
        statuses: [],
        tag: null,
        company: null,
        text: "",
        due: false,
        quietForDays: 14,
        archived: false,
      }),
    )}`,
  ],
].map(([id, title, subtitle, href]) => ({
  href: href!,
  id: `screen:quick:${id}`,
  kind: "screen" as const,
  metadata: [],
  subtitle: subtitle!,
  title: title!,
}));
const RECENT_MAX = 5;
function readRecent(): string[] {
  try {
    const stored: unknown = JSON.parse(
      window.localStorage.getItem(RECENT_KEY) ?? "[]",
    );
    return Array.isArray(stored)
      ? stored.filter((key): key is string => typeof key === "string")
      : [];
  } catch {
    return [];
  }
}

function rememberRecent(entry: JobFinderGlobalSearchEntry): void {
  try {
    const key = entryKey(entry);
    const next = [key, ...readRecent().filter((item) => item !== key)].slice(
      0,
      RECENT_MAX,
    );
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Without storage there is simply no recent list.
  }
}

export function useRecentSearchEntries(
  entries: readonly JobFinderGlobalSearchEntry[],
) {
  // What was opened from here lately, still in the workspace: shown while
  // nothing is typed, so the empty search is a way back, not a blank box.
  const [recentVersion, setRecentVersion] = useState(0);
  const recent = useMemo(() => {
    const byKey = new Map(entries.map((entry) => [entryKey(entry), entry]));
    return readRecent()
      .map((key) => byKey.get(key))
      .filter((entry): entry is JobFinderGlobalSearchEntry => Boolean(entry));
  }, [entries, recentVersion]);

  function recordRecent(entry: JobFinderGlobalSearchEntry) {
    rememberRecent(entry);
    setRecentVersion((version) => version + 1);
  }
  return { recent, recordRecent };
}

function LauncherLinks({
  entries,
  onNavigate,
  subtitleTitle = false,
}: {
  entries: readonly JobFinderGlobalSearchEntry[];
  onNavigate: (entry: JobFinderGlobalSearchEntry) => void;
  subtitleTitle?: boolean;
}) {
  return (
    <div className="grid grid-cols-1 gap-x-1 sm:grid-cols-2">
      {entries.map((entry) => (
        <button
          className="grid w-full min-w-0 rounded-(--radius-field) px-3 py-2 text-left transition-colors duration-(--duration-fast) hover:bg-accent focus-visible:outline-none focus-ring"
          key={entry.id}
          onClick={() => onNavigate(entry)}
          type="button"
        >
          <strong className="min-w-0 truncate text-sm text-(--text-headline)">
            {entry.title}
          </strong>
          <span
            className="min-w-0 truncate text-xs text-foreground-muted"
            title={subtitleTitle ? entry.subtitle : undefined}
          >
            {entry.subtitle}
          </span>
        </button>
      ))}
    </div>
  );
}

export function SearchLauncher({
  recent,
  selectEntry,
  onNavigate,
}: {
  recent: readonly JobFinderGlobalSearchEntry[];
  selectEntry: (entry: JobFinderGlobalSearchEntry) => void;
  onNavigate: (entry: JobFinderGlobalSearchEntry) => void;
}) {
  return (
    <>
      {recent.length > 0 ? (
        <section
          aria-label="Recent"
          className="grid gap-1 border-t border-(--surface-panel-border) pt-2"
          data-job-finder-global-search-recent
        >
          <p className="px-2 pt-1 text-xs font-semibold text-foreground-soft">
            Recent
          </p>
          {recent.map((entry) => (
            <button
              className="grid w-full min-w-0 rounded-(--radius-field) px-3 py-2 text-left transition-colors duration-(--duration-fast) hover:bg-accent focus-visible:outline-none focus-ring"
              key={entryKey(entry)}
              onClick={() => selectEntry(entry)}
              type="button"
            >
              <strong className="min-w-0 truncate text-sm text-(--text-headline)">
                {entry.title}
              </strong>
              <span className="min-w-0 truncate text-xs text-foreground-muted">
                {entry.subtitle}
              </span>
            </button>
          ))}
        </section>
      ) : null}
      <section
        aria-label="Go to"
        className="grid gap-1 border-t border-(--surface-panel-border) pt-2"
        data-job-finder-global-search-go-to
      >
        <p className="px-2 pt-1 text-xs font-semibold text-foreground-soft">
          Go to
        </p>
        <LauncherLinks
          entries={GO_TO_ENTRIES}
          onNavigate={onNavigate}
          subtitleTitle
        />
        <p className="px-2 pt-2 text-xs font-semibold text-foreground-soft">
          Quick views
        </p>
        <LauncherLinks entries={QUICK_ACTION_ENTRIES} onNavigate={onNavigate} />
      </section>
    </>
  );
}
