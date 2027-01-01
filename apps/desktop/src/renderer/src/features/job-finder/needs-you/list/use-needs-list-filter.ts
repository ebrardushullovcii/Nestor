import type { NeedsYouKind } from "@nestor/contracts";
import { useCallback, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { KIND_FILTER_LABEL } from "./rows/needs-list-items";

export function useNeedsListFilter() {
  const [tab, setTab] = useState<"tasks" | "saved">("tasks");
  const [searchParams, setRouteParams] = useSearchParams();
  // Clearing a filter keeps the list open (it no longer opens on the workbench).
  const setSearchParams = useCallback(
    (
      update: (previous: URLSearchParams) => URLSearchParams,
      options?: { replace?: boolean },
    ) =>
      setRouteParams((previous) => {
        const next = update(previous);
        next.set("view", "list");
        return next;
      }, options),
    [setRouteParams],
  );
  const requestedKind = searchParams.get("kind");
  const kind =
    requestedKind && requestedKind in KIND_FILTER_LABEL
      ? (requestedKind as NeedsYouKind)
      : null;
  const employer = searchParams.get("employer")?.trim() ?? "";
  const setEmployerFilter = useCallback(
    (nextEmployer: string) => {
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          const trimmed = nextEmployer.trim();
          if (trimmed) next.set("employer", trimmed);
          else next.delete("employer");
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  const [text, setText] = useState("");
  return {
    tab,
    setTab,
    searchParams,
    setSearchParams,
    kind,
    employer,
    setEmployerFilter,
    text,
    setText,
  };
}
