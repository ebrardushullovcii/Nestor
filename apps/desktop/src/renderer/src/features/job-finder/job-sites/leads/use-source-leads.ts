import { useCallback, useEffect, useRef, useState } from "react";

import { useNavigate } from "react-router-dom";

import { describeFailure } from "../../shared/notices/describe-failure";
import { useJobFinderOverlayOwnership } from "../../shared/navigation/job-finder-overlay-ownership";

import { useOpeningActions, useSourcePreviews } from "../openings/source-openings";

import {
  type SourceLeadPage as Page,
  type SourceLead as Lead,
  type SourceLeadReceipt as Receipt,
} from "./source-lead-types";
import { sourceLeadAdditions } from "./source-lead-additions";
export function useSourceLeads({
  close,
  active,
  inspect,
}: {
  close: () => void;
  active: boolean;
  inspect: () => void;
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [pages, setPages] = useState<(string | null)[]>([null]);
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<Page | null>(null);
  const [picked, setPicked] = useState(new Map<string, Lead>());
  const [onlyPicked, setOnlyPicked] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const dismiss = useCallback(() => {
    if (!pending.current) close();
  }, [close]);
  useJobFinderOverlayOwnership({ active, close: dismiss, modal: true });
  const previews = useSourcePreviews(active && !receipt);
  const selected = [...picked.values()];
  const text = query.trim();
  const cursor = pages.at(-1) ?? null;
  useSourceLeadPageRead(
    { active, text, cursor, revision, receipt, onlyPicked },
    { setPage, setError },
  );

  const perform = async (action: string, fn: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (cause) {
      setError(describeFailure(cause, { action }).userMessage);
    } finally {
      setBusy(false);
      pending.current = false;
    }
  };
  const browse = () => {
    setPages([null]);
    setPicked(new Map());
    setOnlyPicked(false);
    setError(null);
    setPage(null);
    setReceipt(null);
    setRevision((r) => r + 1);
  };

  const additions = sourceLeadAdditions({
    selected,
    perform,
    setReceipt,
    browse,
    setNotice,
    navigate,
    close,
  });
  const rows = onlyPicked ? selected : page?.rows;
  const unchecked =
    rows?.filter((site) => !previews.results.has(site.url)) ?? [];
  const checked = selected.filter((site) => {
    const result = previews.results.get(site.url);
    return result !== undefined && result !== "checking";
  });
  const choosePastMatches = () =>
    perform("select sites with past matches", async () => {
      const next = await readSitesWithPastMatches(text, picked);
      if (!next.size) {
        setNotice(
          "No sites in these results have a saved score of 65 or higher.",
        );
        return;
      }
      setPicked(next);
      setOnlyPicked(true);
    });
  const visit = (url: string) =>
    void perform("open this site", async () => {
      await window.nestor.browser.command({ type: "open", url });
      inspect();
    });
  const opening = useOpeningActions(perform, setNotice, (route) => {
    close();
    void navigate(route);
  });
  const toggle = (site: Lead, checked: boolean) => {
    const next = new Map(picked);
    if (checked) next.set(site.url, site);
    else next.delete(site.url);
    if (!next.size) setOnlyPicked(false);
    setPicked(next);
  };

  return {
    receipt,
    comparing,
    setComparing,
    selected,
    busy,
    dismiss,
    error,
    notice,
    setNotice,
    additions: { ...additions, browse },
    list: {
      query,
      setQuery,
      pages,
      setPages,
      page,
      cursor,
      setRevision,
      text,
      rows,
    },
    picks: {
      picked,
      setPicked,
      onlyPicked,
      setOnlyPicked,
      toggle,
      choosePastMatches,
    },
    previews,
    checkedCount: checked.length,
    unchecked,
    opening,
    visit,
    perform,
  };
}

function useSourceLeadPageRead(
  {
    active,
    text,
    cursor,
    revision,
    receipt,
    onlyPicked,
  }: {
    active: boolean;
    text: string;
    cursor: string | null;
    revision: number;
    receipt: Receipt | null;
    onlyPicked: boolean;
  },
  {
    setPage,
    setError,
  }: {
    setPage: (page: Page | null) => void;
    setError: (error: string | null) => void;
  },
) {
  useEffect(() => {
    if (!active || receipt || onlyPicked) return;
    let live = true;
    setPage(null);
    setError(null);
    const load = () => {
      void window.nestor.jobs
        .run("list_source_leads", { text, cursor, limit: 6 })
        .then((result) => {
          if (live) setPage(result);
        })
        .catch(() => {
          if (live) setError("Couldn’t load sites from your saved jobs.");
        });
    };
    const timer = text && !cursor ? setTimeout(load, 180) : undefined;
    if (timer === undefined) load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [active, text, cursor, revision, receipt, onlyPicked]);
}

async function readSitesWithPastMatches(
  text: string,
  picked: ReadonlyMap<string, Lead>,
) {
  const next = new Map(picked);
  let after: string | null = null;
  do {
    const batch: Page = await window.nestor.jobs.run("list_source_leads", {
      text,
      cursor: after,
      limit: 100,
    });
    for (const site of batch.rows) {
      if (site.goodFits > 0) next.set(site.url, site);
    }
    // The list is ordered by the number of past good fits.
    after = batch.rows.at(-1)?.goodFits ? batch.nextCursor : null;
  } while (after);
  return next;
}
