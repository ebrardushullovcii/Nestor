import { Button } from "@renderer/components/ui/button";
import { useNavigate } from "react-router-dom";
import { CountFigure } from "../lists";
import { useNeedsYouCounts } from "../shared/use-needs-you-count";

export const VIEW_HINTS = {
  workbench:
    "Counts cards. Answer a shared question once for several applications.",
  application:
    "Counts each application waiting for you once, even if it has several questions.",
  list: "Lists individual prompts, forms ready to send and unconfirmed sends, including parked items.",
};

const PROFILE_ANSWERS_ROUTE = "/job-finder/profile?section=answers";

/**
 * Saved answers live in Profile › Answers; Needs you keeps a link. Every
 * Needs you view shows the same store-wide count on it, so the figure never
 * vanishes or jumps when the person switches views.
 */
export function SavedAnswersLink() {
  const navigate = useNavigate();
  const counts = useNeedsYouCounts();
  return (
    <Button
      onClick={() =>
        // Answers need no finished setup: open the tab, not the setup steps.
        void navigate(PROFILE_ANSWERS_ROUTE, {
          state: { forceFullProfile: true },
        })
      }
      size="sm"
      variant="outline"
    >
      Saved answers
      <CountFigure
        count={counts ? counts.saved + (counts.employerAnswers ?? 0) : 0}
        known={counts !== null}
        slot="needs-you:saved-link"
      />
    </Button>
  );
}
