import { useEffect } from "react";
import { useListContinuity } from "../lists/windowing/use-list-continuity";
import type {
  FloorChoice,
  useFindFloor,
  useFindPreferences,
  useSourceView,
} from "./results/use-find-preferences";
import { FLOOR_KEY, REVIEW_KEY } from "./results/use-find-preferences";
import type { useFindResults } from "./results/use-find-results";
import type { useFindRoute } from "./use-find-route";
import type { useFindScreenWidth } from "./use-find-screen-width";
import type { useFindSelection } from "./results/use-find-selection";

export function useFindContinuity(input: {
  route: ReturnType<typeof useFindRoute>;
  preferences: ReturnType<typeof useFindPreferences>;
  scope: ReturnType<typeof useSourceView>;
  fit: ReturnType<typeof useFindFloor>;
  selection: ReturnType<typeof useFindSelection>;
  width: ReturnType<typeof useFindScreenWidth>;
  results: ReturnType<typeof useFindResults>;
}) {
  const { searchParams } = input.route;
  const {
    remembered,
    normalReview,
    sortByStage,
    normalText,
    reviewText,
    postingDate,
    latestOnly,
  } = input.preferences;
  const { scoped, stage } = input.scope;
  const { fitFloor, floorTouched }: FloorChoice = input.fit;
  const { activeId, setActiveId, sheetOpen, setSheetOpen } = input.selection;
  const { getScroller } = input.width;
  const { list } = input.results;

  useListContinuity({
    name: "discovery",
    initial: searchParams.size ? null : remembered.initial,
    disabled: scoped,
    view: {
      stage,
      sortByStage,
      text: normalText,
      reviewText,
      review: normalReview,
      date: postingDate.choice,
      latestOnly,
    },
    sheet: sheetOpen,
    openSheet: () => setSheetOpen(true),
    getScroller,
    activeId,
    activate: setActiveId,
    list,
  });
  useEffect(() => {
    if (normalReview) window.localStorage.setItem(REVIEW_KEY, normalReview);
    else window.localStorage.removeItem(REVIEW_KEY);
  }, [normalReview]);
  useEffect(() => {
    window.localStorage.setItem(
      FLOOR_KEY,
      JSON.stringify({ fitFloor, floorTouched }),
    );
  }, [fitFloor, floorTouched]);
}
