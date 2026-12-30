import { type TriageStage } from "@nestor/contracts";
import { useToast } from "@renderer/components/ui/toast";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useSearchStatus } from "../shared/use-search-status";

export const TABS: readonly TriageStage[] = ["found", "shortlisted", "hidden"];
export function useFindRoute() {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const status = useSearchStatus();
  const [searchParams] = useSearchParams();
  const navigationKey = useLocation().key;
  return { navigate, showToast, status, searchParams, navigationKey };
}
