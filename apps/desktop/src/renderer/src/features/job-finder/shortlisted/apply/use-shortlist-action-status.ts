import {
  type ApplyEmployerNeedsYouNotice,
  type ApplyJobSkip,
} from "@nestor/contracts";
import { useState } from "react";
import { useStoredSettings } from "../../shared/use-stored-settings";

export function useShortlistActionStatus() {
  const [busy, setBusy] = useState<
    | "rewrite"
    | "approve"
    | "approve_apply"
    | "apply"
    | "move"
    | "failures"
    | "postings"
    | null
  >(null);
  const { settings: storedSettings } = useStoredSettings();
  const sendsAutomatically =
    storedSettings?.applicationAutomationMode === "autonomous_submit";
  const [applySkips, setApplySkips] = useState<ApplyJobSkip[]>([]);
  const [applyEmployerNotices, setApplyEmployerNotices] = useState<
    ApplyEmployerNeedsYouNotice[]
  >([]);

  return {
    busy,
    setBusy,
    sendsAutomatically,
    applySkips,
    setApplySkips,
    applyEmployerNotices,
    setApplyEmployerNotices,
  };
}
