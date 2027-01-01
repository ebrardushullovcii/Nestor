import { useCallback, useEffect, useState } from "react";
import type { SourceInstructionArtifact } from "@nestor/contracts";
import type {
  BulkSiteCheckTarget,
  BulkSiteCheckState,
} from "./profile-site-check-store";
import { getSiteCheckStore } from "./profile-site-check-store";
import type { WorkflowReader } from "../workspace/use-profile-workflow-reader";
import type { SetWorkflowMessage } from "../workspace/use-profile-workflow-runner";

export function useProfileSiteCheckState() {
  const initialSiteCheckStore = getSiteCheckStore(
    window.nestor?.profileWorkflow,
  );
  const [siteInstructions, setSiteInstructions] = useState<
    readonly SourceInstructionArtifact[]
  >(() => initialSiteCheckStore?.lastSiteInstructions ?? []);
  const [bulkSiteCheck, setBulkSiteCheck] = useState<BulkSiteCheckState | null>(
    () => initialSiteCheckStore?.bulkSiteCheck ?? null,
  );
  const [pendingSiteIds, setPendingSiteIds] = useState<ReadonlySet<string>>(
    () => new Set(initialSiteCheckStore?.pendingSiteIds),
  );

  return {
    siteInstructions,
    setSiteInstructions,
    bulkSiteCheck,
    setBulkSiteCheck,
    pendingSiteIds,
    setPendingSiteIds,
  };
}

type SiteCheckState = ReturnType<typeof useProfileSiteCheckState>;

export function useProfileSiteCheckActions(
  reader: WorkflowReader,
  sites: SiteCheckState,
  setMessage: SetWorkflowMessage,
  options: { siteInstructions?: boolean },
) {
  const { live, reads, apply, refresh } = reader;
  const { setBulkSiteCheck, setPendingSiteIds, setSiteInstructions } = sites;
  useEffect(() => {
    const store = getSiteCheckStore(window.nestor?.profileWorkflow);
    if (!store) return undefined;
    let lastSeenResult = store.lastResult;
    let lastSeenMessage = store.lastMessage;
    const sync = () => {
      if (!live.current) return;
      const snap = store.snapshot();
      setBulkSiteCheck(snap.bulkSiteCheck);
      setPendingSiteIds(snap.pendingSiteIds);
      if (snap.lastSiteInstructions) {
        setSiteInstructions(snap.lastSiteInstructions);
      }
      if (snap.lastResult && snap.lastResult !== lastSeenResult) {
        lastSeenResult = snap.lastResult;
        reads.current++;
        apply(snap.lastResult);
      }
      if (snap.lastMessage !== lastSeenMessage) {
        lastSeenMessage = snap.lastMessage;
        setMessage(snap.lastMessage);
      }
    };
    sync();
    return store.subscribe(sync);
  }, [apply]);

  const wantsInstructions = options.siteInstructions === true;
  useEffect(() => {
    if (!wantsInstructions) return;
    void window.nestor.profileWorkflow
      .run({ type: "list_site_instructions" })
      .then(apply, () => undefined);
  }, [apply, wantsInstructions]);

  const stopBulkSiteCheck = useCallback(() => {
    const bridge = window.nestor?.profileWorkflow;
    const store = getSiteCheckStore(bridge);
    if (!bridge || !store) return;
    store.stopBulk(bridge);
  }, []);

  const checkEnabledSites = useCallback(
    async (targets: readonly BulkSiteCheckTarget[]) => {
      const bridge = window.nestor?.profileWorkflow;
      const store = getSiteCheckStore(bridge);
      if (!bridge || !store) return;
      await store.runBulk(bridge, targets);
      if (live.current) {
        void refresh();
      }
    },
    [refresh],
  );

  return {
    checkEnabledSites,
    stopBulkSiteCheck,
    checkSite: async (targetId: string) => {
      const bridge = window.nestor?.profileWorkflow;
      const store = getSiteCheckStore(bridge);
      if (!bridge || !store) return null;
      const result = await store.runSingleSite(bridge, targetId);
      if (live.current) {
        void refresh();
      }
      return result;
    },
  };
}
