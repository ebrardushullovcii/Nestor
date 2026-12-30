import type {
  JobSearchSourcePage,
  JobSearchSourceQuery,
  JobSearchSourceState,
} from "@nestor/contracts";
import { type PopoverPlacement } from "@renderer/components/ui/popover";
import { useEffect, useRef, useState } from "react";
import { describeFailure } from "../shared/describe-failure";
import { useEffectWhileKeptRouteShown } from "../shared/kept-route-visibility";
import { useKeepReading } from "./use-keep-reading";

const EMPTY: JobSearchSourcePage = { rows: [], nextCursor: null, total: 0 };
export interface SiteResultsProps {
  searchId: string;
  revision: number;
  /** Some sites failed: the report opens on them, and the button says so. */
  showFailures?: boolean;
  /** Trim horizontal button padding slightly when multiple recovery actions share the status row. */
  compact?: boolean;
}
export function useSiteResultsPopup() {
  const trigger = useRef<HTMLButtonElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  // Opens beside the search card, over the list, instead of pushing the
  // jobs down the page.
  const [placement, setPlacement] = useState<PopoverPlacement | null>(null);
  const open = placement !== null;
  return { trigger, surface, placement, setPlacement, open };
}
export function useSiteResultFilters(input: { props: SiteResultsProps }) {
  const { props } = input;
  const [text, setText] = useState("");
  const [outcome, setOutcome] = useState<JobSearchSourceQuery["outcome"]>(null);
  const [state, setState] = useState<JobSearchSourceState["state"] | null>(
    props.showFailures ? "failed" : null,
  );
  useEffect(() => {
    setState(props.showFailures ? "failed" : null);
    setOutcome(null);
    setText("");
  }, [props.searchId, props.showFailures]);
  return { text, setText, outcome, setOutcome, state, setState };
}
export function useSiteResultsDismissal(input: {
  popup: ReturnType<typeof useSiteResultsPopup>;
}) {
  const { trigger, surface, setPlacement, open } = input.popup;
  useEffectWhileKeptRouteShown(() => () => setPlacement(null), []);
  useEffect(() => {
    if (!open) return undefined;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent) {
        if (event.key === "Escape") {
          setPlacement(null);
          trigger.current?.focus();
        }
        return;
      }
      const target = event.target as Node;
      if (
        !surface.current?.contains(target) &&
        !trigger.current?.contains(target)
      )
        setPlacement(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close);
    };
  }, [open]);
}
export function useSiteResultPages(input: {
  props: SiteResultsProps;
  popup: ReturnType<typeof useSiteResultsPopup>;
  filters: ReturnType<typeof useSiteResultFilters>;
}) {
  const { props } = input;
  const { open } = input.popup;
  const { text, outcome, state } = input.filters;
  const [cursors, setCursors] = useState([0]),
    [index, setIndex] = useState(0);
  const [page, setPage] = useState(EMPTY),
    [error, setError] = useState<string | null>(null);
  const more = useKeepReading();
  useEffect(() => {
    setCursors([0]);
    setIndex(0);
  }, [props.searchId, text, state, outcome]);
  const after = cursors[index] ?? 0;
  useEffect(() => {
    if (!open) return;
    let live = true;
    void window.nestor.jobs
      .run("list_search_sources", {
        searchId: props.searchId,
        text,
        state,
        outcome,
        after,
        limit: 25,
      })
      .then((next) => {
        if (live) {
          setPage(next);
          setError(null);
        }
      })
      .catch((reason: unknown) => {
        if (live)
          setError(
            describeFailure(reason, {
              unknownSentence: "Could not load site results.",
            }).userMessage,
          );
      });
    return () => {
      live = false;
    };
  }, [open, props.searchId, props.revision, text, state, outcome, after]);
  const summary = page.overview;
  return { setCursors, index, setIndex, page, error, more, summary };
}
