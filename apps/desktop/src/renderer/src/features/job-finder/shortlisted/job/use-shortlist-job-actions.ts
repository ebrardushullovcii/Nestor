import { useShortlistAssistantContext } from "../use-shortlist-assistant-context";
import { useShortlistActionTarget } from "../apply/use-shortlist-action-target";
import { useShortlistApproval } from "../apply/approval/use-shortlist-approval";
import { useShortlistApplyNotices } from "../apply/use-shortlist-apply-notices";
import { useShortlistApply } from "../apply/use-shortlist-apply";
import { useShortlistMoveBack } from "./use-shortlist-move-back";
import { useRef } from "react";
import type { useToast } from "@renderer/components/ui/toast";

import type {
  ShortlistActionState,
  SettledShortlistRow,
} from "../shortlist-screen-model";
import type { useShortlistActionStatus } from "../apply/use-shortlist-action-status";

export function useShortlistJobActions(
  state: ShortlistActionState,
  {
    setBusy,
    setApplySkips,
    setApplyEmployerNotices,
  }: ReturnType<typeof useShortlistActionStatus>,
  { showToast, dismissToast }: ReturnType<typeof useToast>,
  setSettled: (value: SettledShortlistRow | null) => void,
) {
  const latest = useRef(state);
  latest.current = state;
  const approvalPending = useRef(false);
  useShortlistAssistantContext({ latest });
  const { target, waitsForText } = useShortlistActionTarget({
    latest,
    showToast,
  });
  const { applyWatch, applyNotice } = useShortlistApplyNotices({
    dismissToast,
    showToast,
  });
  const { approve, approveAndApply } = useShortlistApproval({
    latest,
    approvalPending,
    target,
    waitsForText,
    setBusy,
    showToast,
    setApplySkips,
    setApplyEmployerNotices,
    applyWatch,
    setSettled,
  });
  const { apply } = useShortlistApply({
    latest,
    target,
    waitsForText,
    setApplySkips,
    setApplyEmployerNotices,
    setBusy,
    applyWatch,
    applyNotice,
    showToast,
  });
  const { moveBack } = useShortlistMoveBack({
    target,
    latest,
    setBusy,
    showToast,
  });

  return { latest, apply, approve, approveAndApply, moveBack };
}
