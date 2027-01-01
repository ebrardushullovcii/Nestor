import {
  JobSearchSettingsSchema,
  PICKY_MIN_FIT,
  type JobSearchSettings,
} from "@nestor/contracts";
import { useCallback, useRef, useState } from "react";
import { takeFirstSearchRequest } from "../../shared/navigation/first-search";
import { useEffectWhileKeptRouteShown } from "../../shared/layout/kept-route-visibility";
import { describeFindError } from "../use-find-assistant";
import type {
  useFindFloor,
  useFindPreferences,
  useSourceView,
} from "../results/use-find-preferences";
import type { useFindRoute } from "../use-find-route";

function pickyForFloor(
  floor: number | null,
): JobSearchSettings["picky"] | null {
  for (const [picky, min] of Object.entries(PICKY_MIN_FIT))
    if (min === floor) return picky as JobSearchSettings["picky"];
  return null;
}
export function useSearchStartControls() {
  const [starting, setStarting] = useState(false);
  // Sites turned on in Profile, once the search card has read them.
  const [siteTotal, setSiteTotal] = useState<number | null>(null);
  return { starting, setStarting, siteTotal, setSiteTotal };
}

export function useFindSearchError() {
  const [searchError, setSearchError] = useState<string | null>(null);
  const clearSearchError = useCallback(() => setSearchError(null), []);
  return { searchError, setSearchError, clearSearchError };
}

export function useFindSearch(input: {
  route: ReturnType<typeof useFindRoute>;
  preferences: ReturnType<typeof useFindPreferences>;
  scope: ReturnType<typeof useSourceView>;
  fit: ReturnType<typeof useFindFloor>;
  searchControls: ReturnType<typeof useSearchStartControls>;
  searchError: ReturnType<typeof useFindSearchError>;
}) {
  const { status } = input.route;
  const { setStage, setReview, previewSelected } = input.preferences;
  const { scoped, leaveSources } = input.scope;
  const { setFloorChoice, normalFloor, lastPickyRef } = input.fit;
  const { setStarting, siteTotal } = input.searchControls;
  const { setSearchError } = input.searchError;

  // The list's fit floor is the one fit control on this screen; a search
  // records it as how picky it was, so the two can never disagree.
  const floorRef = useRef(normalFloor);
  floorRef.current = normalFloor;
  const startSearch = useCallback(
    async (chosen: JobSearchSettings) => {
      const settings: JobSearchSettings = {
        ...chosen,
        picky: pickyForFloor(floorRef.current) ?? chosen.picky,
      };
      setStarting(true);
      setSearchError(null);
      try {
        await window.nestor.jobs.run("start_search", settings);
        leaveSources();
        setReview(undefined);
        setStage("found");
        // A search that changes how picky it is brings its own fit floor.
        if (settings.picky !== lastPickyRef.current)
          setFloorChoice({ fitFloor: null, floorTouched: false });
      } catch (error) {
        setSearchError(describeFindError(error));
      } finally {
        setStarting(false);
      }
    },
    [leaveSources],
  );
  const retrySearch = useCallback(async () => {
    setStarting(true);
    setSearchError(null);
    try {
      await window.nestor.jobs.run("keep_reading", {});
    } catch (error) {
      setSearchError(describeFindError(error));
    } finally {
      setStarting(false);
    }
  }, []);
  const submitSearch = useCallback(
    (settings: JobSearchSettings) => {
      takeFirstSearchRequest();
      void startSearch(settings);
    },
    [startSearch],
  );
  const stopSearch = useCallback(() => {
    void window.nestor.jobs.run("stop_search", {}).catch((error: unknown) => {
      setSearchError(describeFindError(error));
    });
  }, []);
  const openMissingStaleRescore = useCallback(() => {
    previewSelected.current?.({ scope: "missing_and_stale" });
  }, []);
  const resumePendingFit = useCallback(() => {
    setSearchError(null);
    void window.nestor.jobs.run("retry_fit", {}).catch((error: unknown) => {
      setSearchError(describeFindError(error));
    });
  }, []);

  // Finishing guided setup starts the first search, if none has run.
  useEffectWhileKeptRouteShown(() => {
    if (scoped) return;
    if ((!status.loaded && !status.readFailed) || !takeFirstSearchRequest())
      return;
    if (status.readFailed) {
      setSearchError(
        "Couldn’t load search status. Press Search to start your search.",
      );
    } else if (status.search === null && siteTotal !== 0) {
      void startSearch(JobSearchSettingsSchema.parse({}));
    }
  }, [
    scoped,
    siteTotal,
    startSearch,
    status.loaded,
    status.readFailed,
    status.search,
  ]);
  return {
    retrySearch,
    submitSearch,
    stopSearch,
    openMissingStaleRescore,
    resumePendingFit,
  };
}
