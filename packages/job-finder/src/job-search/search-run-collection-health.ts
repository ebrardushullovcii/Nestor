import { type SourceInventory } from "@nestor/contracts";
import type {
  RunnerSession,
  RunnerStores,
  RunSourceProgress,
} from "./search-runner-context";
import { settledState, type SourceWork } from "./source-work";

export function createCollectionHealth(
  source: SourceWork,
  lane: "http" | "browser",
  stores: Pick<RunnerStores, "siteRows" | "access">,
  effects: {
    session: Pick<RunnerSession, "siteDirty">;
    current: RunSourceProgress["current"];
  },
) {
  const { siteRows, access } = stores;
  const { session, current } = effects;
  const siteId = Number(source.target.id);

  const health: {
    recordedHealth: {
      lane: string;
      signInState: string;
      provider: string | undefined;
    } | null;
  } = { recordedHealth: null };
  const recordHealthy = (
    signedIn: boolean,
    forceRecord = false,
    nextLane = lane,
    nextProvider?: string,
  ) => {
    const nextSignIn =
      lane === "browser" && signedIn ? "signed_in" : "not_required";
    if (
      !forceRecord &&
      !settledState(source.row.state) &&
      health.recordedHealth &&
      health.recordedHealth.lane === nextLane &&
      health.recordedHealth.signInState === nextSignIn &&
      health.recordedHealth.provider === nextProvider
    ) {
      return;
    }
    siteRows.record(
      siteId,
      {
        lastSearchedAt: new Date().toISOString(),
        health: "healthy",
        staleReason: null,
        lane: nextLane,
        signInState: nextSignIn,
        ...(nextProvider ? { provider: nextProvider } : {}),
      },
      false,
    );
    health.recordedHealth = {
      lane: nextLane,
      signInState: nextSignIn,
      provider: nextProvider,
    };
    session.siteDirty = true;
  };
  const recordAccess = (count: number) => {
    if (
      !count ||
      !current(source) ||
      source.row.state === "needs_you" ||
      source.row.state === "failed"
    )
      return;
    const pendingKind = access.pendingKind(siteId);
    const signedIn =
      pendingKind === "sign_in" ||
      (lane === "browser" && siteRows.get(siteId)?.signInState === "signed_in");
    // Defer marking health healthy until both collection and detail reads
    // settle cleanly in markDone so partial or failed runs never show healthy.
    source.completeAccess ??= () => {
      const stillPendingKind = access.pendingKind(siteId);
      const stillPending = stillPendingKind !== null;
      const resolved = stillPending && access.complete(siteId);
      recordHealthy(signedIn || stillPendingKind === "sign_in", stillPending);
      return resolved;
    };
  };

  const completeCollectionHealth = (inventory: SourceInventory) => {
    const hasVerifiedOutcome =
      source.row.cards > 0 ||
      (source.row.outsideWindow ?? 0) > 0 ||
      inventory.resumed === true ||
      inventory.emptyConfirmed === true;
    if (hasVerifiedOutcome) {
      // Detail reads can outlive collection. Keep only the site health fields
      // in this callback, so it doesn't pin the collector's entire inventory.
      const { lane: collectedLane, provider } = inventory;
      source.completeAccess = () => {
        const pendingKind = access.pendingKind(siteId);
        const pendingAccess = pendingKind !== null;
        const signedIn =
          pendingKind === "sign_in" ||
          (lane === "browser" &&
            (health.recordedHealth !== null
              ? health.recordedHealth.signInState === "signed_in"
              : siteRows.get(siteId)?.signInState === "signed_in"));
        const resolved = pendingAccess && access.complete(siteId);
        recordHealthy(signedIn, pendingAccess, collectedLane, provider);
        return resolved;
      };
    } else if (!source.healthRecorded) {
      // Zero collected listings without explicit empty confirmation or
      // prior/filtered postings is not proof of a healthy site. Keep the
      // search-source row in sync with job_sites.health = "failed" so
      // Activity, Find jobs, and Profile › Job sites report identical
      // failure counts.
      const existing = siteRows.get(siteId);
      if (
        existing?.health !== "needs_sign_in" &&
        existing?.health !== "blocked"
      ) {
        source.row.state = "failed";
        if (!source.row.message) {
          source.row.message =
            "No listings found; this site could not be verified.";
        }
        siteRows.record(
          siteId,
          {
            health: "failed",
            signInState:
              existing?.signInState === "signed_in" ||
              existing?.signInState === "not_required"
                ? existing.signInState
                : "unknown",
            lastSearchedAt: new Date().toISOString(),
            lane: source.row.lane ?? lane,
          },
          false,
        );
        source.healthRecorded = true;
        session.siteDirty = true;
      }
    }
  };
  return { recordAccess, completeCollectionHealth };
}
