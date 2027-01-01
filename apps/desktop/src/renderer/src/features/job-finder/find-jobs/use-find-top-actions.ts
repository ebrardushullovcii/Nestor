import { type TriageStage } from "@nestor/contracts";
import { useCallback } from "react";
import { NO_SELECTION } from "../lists";
import type { useFindPreferences, useSourceView } from "./results/use-find-preferences";
import type { useFindRoute } from "./use-find-route";
import type { useFindSearch } from "./search/use-find-search";
import type { useFindSelection } from "./results/use-find-selection";

export function useFindTopActions(input: {
  route: ReturnType<typeof useFindRoute>;
  preferences: ReturnType<typeof useFindPreferences>;
  scope: ReturnType<typeof useSourceView>;
  selection: ReturnType<typeof useFindSelection>;
  search: ReturnType<typeof useFindSearch>;
}) {
  const { navigate } = input.route;
  const { setStage, setReview, setCompanyFilter } = input.preferences;
  const { leaveSources } = input.scope;
  const { setSelection } = input.selection;
  const { retrySearch } = input.search;

  const handleSelectedQueued = useCallback(
    () => setSelection(NO_SELECTION),
    [],
  );
  const handleOpenAiSettings = useCallback(
    () => void navigate("/job-finder/settings#settings-ai-behavior"),
    [navigate],
  );
  const handleRetrySearch = useCallback(() => {
    void retrySearch();
  }, [retrySearch]);
  const handleStageChange = useCallback(
    (value: TriageStage) => {
      leaveSources();
      setReview(undefined);
      setCompanyFilter(null);
      setStage(value);
    },
    [leaveSources],
  );
  return {
    handleSelectedQueued,
    handleOpenAiSettings,
    handleRetrySearch,
    handleStageChange,
  };
}
