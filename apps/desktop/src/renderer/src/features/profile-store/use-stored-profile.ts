import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ProfileOverview,
  ProfileRecord,
  ProfileRecordCollection,
  ProfileRecordPage,
  JobSearchPreferences,
  CommitProfileEditsInput,
} from "@nestor/contracts";
import {
  formatProofBankExperienceOptions,
  type ProofBankExperienceOption,
} from "@renderer/features/job-finder/lib/profile-editor";
import { getJobFinderErrorDetail } from "@renderer/features/job-finder/lib/describe-failure";

interface ProfileCacheEntry {
  overview: ProfileOverview;
  overviewJson: string;
  goals: JobSearchPreferences;
  goalsJson: string;
}

// Scoped to the active `window.nestor.jobs` bridge so tests never share cache.
const profileCacheByBridge = new WeakMap<object, ProfileCacheEntry>();

function readCachedProfile(): ProfileCacheEntry | null {
  const jobs = window.nestor?.jobs;
  return jobs ? (profileCacheByBridge.get(jobs) ?? null) : null;
}

const RECORD_COLLECTIONS = [
  "experiences",
  "education",
  "certifications",
  "links",
  "projects",
  "spokenLanguages",
  "proofBank",
] as const satisfies readonly ProfileRecordCollection[];

async function readAllProfileRecords(
  jobs: typeof window.nestor.jobs,
): Promise<Partial<Record<ProfileRecordCollection, ProfileRecord[]>>> {
  const readAll = async (collection: ProfileRecordCollection) => {
    const rows: ProfileRecord[] = [];
    let after = 0;
    for (;;) {
      const page = await jobs.run("list_profile_records", {
        collection,
        after,
        limit: 100,
      });
      rows.push(...page.rows);
      if (page.nextCursor === null) return rows;
      after = page.nextCursor;
    }
  };
  const entries = await Promise.all(
    RECORD_COLLECTIONS.map(
      async (collection) => [collection, await readAll(collection)] as const,
    ),
  );
  return Object.fromEntries(entries);
}

/** Personal fields have a small read. History is fetched only in requested pages, or atomically with the overview when `includeRecords` is set. */
export function useStoredProfile(options?: { includeRecords?: boolean }) {
  const includeRecords = options?.includeRecords === true;
  const [overview, setOverview] = useState<ProfileOverview | null>(
      () => readCachedProfile()?.overview ?? null,
    ),
    [goals, setGoals] = useState<JobSearchPreferences | null>(
      () => readCachedProfile()?.goals ?? null,
    ),
    [records, setRecords] = useState<Partial<
      Record<ProfileRecordCollection, ProfileRecord[]>
    > | null>(null),
    [error, setError] = useState<string | null>(null),
    // Only the last read's failure: a refused save says so in `error`.
    [readError, setReadError] = useState<string | null>(null),
    [saving, setSaving] = useState(false);
  const live = useRef(true),
    request = useRef(0),
    reading = useRef<Promise<void> | null>(null),
    readAgain = useRef(false),
    saveErrorEpoch = useRef(0),
    recordsCache = useRef<{
      value: Partial<Record<ProfileRecordCollection, ProfileRecord[]>>;
      json: string;
    } | null>(null);
  const readOnce = useCallback(async () => {
    const seq = ++request.current;
    const errorEpochAtStart = saveErrorEpoch.current;
    const jobs = window.nestor.jobs;
    try {
      const [next, nextGoals, nextRecords] = await Promise.all([
        jobs.run("get_profile", {}),
        jobs.run("get_profile_goals", {}),
        includeRecords ? readAllProfileRecords(jobs) : Promise.resolve(null),
      ]);
      const overviewJson = JSON.stringify(next);
      const goalsJson = JSON.stringify(nextGoals);
      const prev = profileCacheByBridge.get(jobs);
      const stableOverview =
        prev && prev.overviewJson === overviewJson ? prev.overview : next;
      const stableGoals =
        prev && prev.goalsJson === goalsJson ? prev.goals : nextGoals;
      profileCacheByBridge.set(jobs, {
        overview: stableOverview,
        overviewJson,
        goals: stableGoals,
        goalsJson,
      });
      let stableRecords: Partial<
        Record<ProfileRecordCollection, ProfileRecord[]>
      > | null = null;
      if (includeRecords && nextRecords) {
        const recordsJson = JSON.stringify(nextRecords);
        const prevRecords = recordsCache.current;
        stableRecords =
          prevRecords && prevRecords.json === recordsJson
            ? prevRecords.value
            : nextRecords;
        recordsCache.current = { value: stableRecords, json: recordsJson };
      }
      if (live.current && request.current === seq) {
        setOverview((existing) =>
          existing === stableOverview ? existing : stableOverview,
        );
        setGoals((existing) =>
          existing === stableGoals ? existing : stableGoals,
        );
        if (includeRecords && stableRecords) {
          setRecords((existing) =>
            existing === stableRecords ? existing : stableRecords,
          );
        }
        if (saveErrorEpoch.current === errorEpochAtStart) setError(null);
        setReadError(null);
      }
    } catch (reason: unknown) {
      if (live.current && request.current === seq) {
        const message =
          reason instanceof Error
            ? reason.message
            : "Could not load your profile.";
        setError(message);
        setReadError(message);
      }
    }
  }, [includeRecords]);
  // One read at a time: changes that arrive while a read runs are covered by
  // a follow-up read before callers awaiting `refresh()` proceed, so a save
  // never hands back stale overview/record state to the next step.
  const refresh = useCallback((): Promise<void> => {
    if (reading.current) {
      readAgain.current = true;
      return reading.current;
    }
    reading.current = (async () => {
      try {
        do {
          readAgain.current = false;
          await readOnce();
        } while (readAgain.current && live.current);
      } finally {
        reading.current = null;
      }
    })();
    return reading.current;
  }, [readOnce]);
  useEffect(() => {
    live.current = true;
    void refresh();
    const off = window.nestor.jobs.onChange((change) => {
      if (change.cause === "profile") void refresh();
    });
    return () => {
      live.current = false;
      request.current++;
      readAgain.current = false;
      off();
    };
  }, [refresh]);
  const save = useCallback(
    async (input: CommitProfileEditsInput) => {
      setSaving(true);
      try {
        await window.nestor.jobs.run("commit_profile_edits", input);
        await refresh();
        return true;
      } catch (reason: unknown) {
        if (live.current) {
          saveErrorEpoch.current++;
          // The store explains a refused save (a conflict, a bad range) in
          // its own words; only the IPC wrapper around them is dropped.
          setError(
            getJobFinderErrorDetail(reason) ?? "Could not save your profile.",
          );
        }
        return false;
      } finally {
        if (live.current) setSaving(false);
      }
    },
    [refresh],
  );
  return { overview, goals, records, error, readError, saving, save, refresh };
}
const EMPTY: ProfileRecordPage = { rows: [], total: 0, nextCursor: null };
export function useProfileRecordPage(
  collection: ProfileRecordCollection,
  enabled = true,
) {
  const [query, setQuery] = useState({ text: "", cursors: [0], index: 0 });
  const { text, cursors, index } = query;
  const after = cursors[index] ?? 0;
  const queryKey = `${collection}:${text}:${after}`;
  const [result, setResult] = useState({ page: EMPTY, key: "" });
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const live = useRef(true);
  const request = useRef(0);
  const latestQuery = useRef({ enabled, text, after, index, queryKey });
  latestQuery.current = { enabled, text, after, index, queryKey };
  const loadPage = useCallback(async (): Promise<ProfileRecordPage | null> => {
    const current = latestQuery.current;
    if (!current.enabled) return null;
    const seq = ++request.current;
    try {
      const page = await window.nestor.jobs.run("list_profile_records", {
        collection,
        text: current.text,
        after: current.after,
        limit: 25,
      });
      if (!live.current || request.current !== seq) return null;
      // Removing the final row on a later page returns to the preceding page.
      if (page.rows.length === 0 && current.index > 0) {
        setQuery((previous) => ({
          ...previous,
          index: Math.max(0, previous.index - 1),
        }));
      } else setResult({ page, key: current.queryKey });
      setError(null);
      return page;
    } catch (reason: unknown) {
      if (live.current && request.current === seq) {
        setError(
          reason instanceof Error
            ? reason.message
            : "Could not load these records.",
        );
      }
      return null;
    }
  }, [collection]);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      request.current++;
    };
  }, []);
  useEffect(() => {
    if (!enabled) return;
    void loadPage();
  }, [collection, enabled, text, after, index, revision, queryKey, loadPage]);
  useEffect(
    () =>
      window.nestor.jobs.onChange((change) => {
        if (change.cause === "profile") setRevision((value) => value + 1);
      }),
    [],
  );
  return {
    ...result.page,
    collection,
    text,
    index,
    error,
    loading: enabled && !error && result.key !== queryKey,
    refresh: loadPage,
    setText: (value: string) =>
      setQuery({ text: value, cursors: [0], index: 0 }),
    previous: () =>
      setQuery((previous) => ({
        ...previous,
        index: Math.max(0, previous.index - 1),
      })),
    next: () => {
      const cursor = result.page.nextCursor;
      if (cursor !== null)
        setQuery((previous) => ({
          ...previous,
          cursors: [...previous.cursors.slice(0, previous.index + 1), cursor],
          index: previous.index + 1,
        }));
    },
  };
}

/**
 * Every record of every collection, for guided setup, which edits the whole
 * profile at once. Read again after each profile change.
 */
export function useAllProfileRecords(revision: unknown) {
  const [records, setRecords] = useState<Partial<
    Record<ProfileRecordCollection, ProfileRecord[]>
  > | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [storeRevision, setStoreRevision] = useState(0);
  const request = useRef(0);
  useEffect(() => {
    let live = true;
    const seq = ++request.current;
    void readAllProfileRecords(window.nestor.jobs).then(
      (next) => {
        if (!live || request.current !== seq) return;
        setRecords(next);
        setError(null);
      },
      (reason: unknown) => {
        if (live && request.current === seq)
          setError(
            reason instanceof Error
              ? reason.message
              : "Could not load your profile records.",
          );
      },
    );
    return () => {
      live = false;
    };
  }, [revision, storeRevision]);
  useEffect(
    () =>
      window.nestor.jobs.onChange((change) => {
        if (change.cause === "profile") setStoreRevision((value) => value + 1);
      }),
    [],
  );
  return { records, error };
}

export type ProfileExperienceChoice = ProofBankExperienceOption;

export interface ProfileProjectChoice {
  value: string;
  label: string;
}

function useAllCollectionRows(
  collection: ProfileRecordCollection,
  enabled: boolean,
): readonly ProfileRecord[] {
  const [rows, setRows] = useState<ProfileRecord[]>([]);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const readAll = async () => {
      const collected: ProfileRecord[] = [];
      let after = 0;
      for (;;) {
        const page = await window.nestor.jobs.run("list_profile_records", {
          collection,
          after,
          limit: 100,
        });
        collected.push(...page.rows);
        if (page.nextCursor === null) return collected;
        after = page.nextCursor;
      }
    };
    void readAll().then(
      (collected) => {
        if (live) setRows(collected);
      },
      () => {
        // Leave existing choices intact if a background read fails transiently.
      },
    );
    return () => {
      live = false;
    };
  }, [collection, enabled, revision]);

  useEffect(
    () =>
      window.nestor.jobs.onChange((change) => {
        if (change.cause === "profile") setRevision((value) => value + 1);
      }),
    [],
  );

  return rows;
}

/**
 * Loads every saved non-draft work experience record across all pages
 * independently of the Experience tab's pagination so proof-bank provenance
 * pickers can disambiguate repeat stints by date range or ID.
 */
export function useProfileExperienceRecords(
  enabled: boolean,
): readonly Extract<ProfileRecord, { collection: "experiences" }>["record"][] {
  const rows = useAllCollectionRows("experiences", enabled);
  return rows.flatMap((row) => {
    if (row.collection !== "experiences" || row.record.isDraft) return [];
    return [row.record];
  });
}

/**
 * Loads every saved non-draft work experience across all pages independently of
 * the Experience tab's pagination so proof-bank provenance pickers always have
 * the full employer/role list with repeat stints disambiguated.
 */
export function useProfileExperienceChoices(
  enabled: boolean,
): readonly ProfileExperienceChoice[] {
  const records = useProfileExperienceRecords(enabled);
  return formatProofBankExperienceOptions(records);
}

/**
 * Loads every saved project across all pages so proof-bank provenance summaries
 * accurately display linked projects even when a profile has >25 projects.
 */
export function useProfileProjectChoices(
  enabled: boolean,
): readonly ProfileProjectChoice[] {
  const rows = useAllCollectionRows("projects", enabled);
  return rows.flatMap((row) => {
    if (row.collection !== "projects") return [];
    const label = row.record.name.trim() || row.record.id;
    return [{ value: row.record.id, label }];
  });
}
