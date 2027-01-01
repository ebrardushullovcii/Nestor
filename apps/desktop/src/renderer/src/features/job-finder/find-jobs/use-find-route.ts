import { type TriageStage } from "@nestor/contracts";
import { useToast } from "@renderer/components/ui/toast";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useSearchStatus } from "../shared/notices/use-search-status";
import { useSteadyScoring } from "./fit/use-steady-scoring";

export const TABS: readonly TriageStage[] = ["found", "shortlisted", "hidden"];
export function useFindRoute() {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const scoring = useSteadyScoring(useSearchStatus());
  const [searchParams] = useSearchParams();
  const navigationKey = useLocation().key;
  return {
    navigate,
    showToast,
    status: scoring.status,
    stopScoring: scoring.release,
    searchParams,
    navigationKey,
  };
}
