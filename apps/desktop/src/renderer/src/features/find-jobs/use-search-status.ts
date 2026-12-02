import type { JobSearchStatus } from "@nestor/contracts";
import { useEffect, useState } from "react";

const NONE: JobSearchStatus = {
  search: null,
  sources: [],
  progress: null,
  sourceRevision: 0,
};

/**
 * The running or last search, kept current while the screen is open.
 * `loaded` turns true once the first answer arrives.
 */
export function useSearchStatus() {
  const [status, setStatus] = useState({
    ...NONE,
    loaded: false,
    readFailed: false,
  });
  useEffect(() => {
    let live = true;
    let receivedFeed = false;
    let unsubscribe = () => {};
    const accept = (next: JobSearchStatus) => {
      if (live) setStatus({ ...next, loaded: true, readFailed: false });
    };
    const fail = () => {
      if (live)
        setStatus((current) =>
          current.loaded ? current : { ...current, readFailed: true },
        );
    };
    try {
      unsubscribe = window.nestor.jobs.onSearchStatus((next) => {
        receivedFeed = true;
        accept(next);
      });
      void window.nestor.jobs.run("search_status", {}).then((next) => {
        if (!receivedFeed) accept(next);
      }, fail);
    } catch {
      fail();
    }
    return () => {
      live = false;
      unsubscribe();
    };
  }, []);
  return status;
}
