import type { JobSource, PreparedFormSnapshot } from "@nestor/contracts";
import {
  PREPARED_FORM_FIELDS_SELECTOR,
  collectPreparedFormInDocument,
  finalizePreparedFormCapture,
  type RawPreparedFormCapture,
} from "@nestor/browser-runtime";
import type { ActivityState } from "./activity-state";

const CAPTURE_PREPARED_FORM_SCRIPT = `(${collectPreparedFormInDocument.toString()})(${JSON.stringify(PREPARED_FORM_FIELDS_SELECTOR)})`;

export async function runNativePreparedFormSyncOnce(
  activity: ActivityState,
  source: JobSource,
  key: string,
): Promise<void> {
  if (!activity.runtime.persistNativePreparedForm) return;
  if (activity.browser.ownerHasSendEvidence?.(key)) {
    await activity.runtime.persistNativePreparedForm(source, key, {
      status: "sent",
    });
    return;
  }
  if (!activity.browser.isApplicationPageHeldByPerson?.(key)) return;
  const captured =
    await activity.browser.captureNativePreparedForm?.<RawPreparedFormCapture>(
      key,
      CAPTURE_PREPARED_FORM_SCRIPT,
    );
  if (activity.browser.ownerHasSendEvidence?.(key)) {
    await activity.runtime.persistNativePreparedForm(source, key, {
      status: "sent",
    });
    return;
  }
  if (!captured || captured.status === "unavailable") return;
  if (captured.status === "unsupported") {
    await activity.runtime.persistNativePreparedForm(source, key, {
      status: "unsupported",
    });
    return;
  }
  let snapshot: PreparedFormSnapshot | null;
  try {
    snapshot = finalizePreparedFormCapture(captured.value);
  } catch {
    return;
  }
  if (!snapshot) return;
  if (activity.browser.ownerHasSendEvidence?.(key)) {
    await activity.runtime.persistNativePreparedForm(source, key, {
      status: "sent",
    });
    return;
  }
  await activity.runtime.persistNativePreparedForm(source, key, {
    status: "captured",
    snapshot,
  });
}

export async function syncNativePreparedForm(
  activity: ActivityState,
  source: JobSource,
  key: string,
): Promise<void> {
  if (!activity.runtime.persistNativePreparedForm) return;
  const existing = activity.nativeFormSyncInFlight.get(key);
  if (existing) {
    activity.nativeFormSyncDirty.add(key);
    await existing;
    return;
  }
  const loop = (async () => {
    do {
      activity.nativeFormSyncDirty.delete(key);
      await runNativePreparedFormSyncOnce(activity, source, key);
    } while (activity.nativeFormSyncDirty.has(key));
  })().finally(() => {
    if (activity.nativeFormSyncInFlight.get(key) === loop)
      activity.nativeFormSyncInFlight.delete(key);
  });
  activity.nativeFormSyncInFlight.set(key, loop);
  await loop;
}

/** Lets the browser save, close and forget the forms it holds. */
export function connectPreparedForms(activity: ActivityState): void {
  if (
    activity.runtime.forgetClosedApplicationPage ||
    activity.runtime.clearApplicationPageRecovery
  ) {
    activity.browser.setApplicationTabsClosedHandler((owner) => {
      if (owner === null) {
        activity.runtime.clearApplicationPageRecovery?.();
        activity.applicationSources.clear();
        activity.applicationReclaimChecks.clear();
        activity.nativeFormSyncDirty.clear();
        return;
      }
      activity.nativeFormSyncDirty.delete(owner);
      const source = activity.applicationSources.get(owner);
      if (
        source &&
        activity.runtime.forgetClosedApplicationPage?.(source, owner)
      ) {
        activity.applicationSources.delete(owner);
        activity.applicationReclaimChecks.delete(owner);
      }
    });
  }
  if (activity.runtime.persistNativePreparedForm) {
    activity.browser.setPreparedFormPersister?.((owner) =>
      syncNativePreparedForm(
        activity,
        activity.applicationSources.get(owner) ?? "target_site",
        owner,
      ),
    );
  }
  if (activity.runtime.hibernateApplicationPageBinding) {
    activity.browser.setPreparedFormReclaimer(async (owner, canDiscard) => {
      const source = activity.applicationSources.get(owner);
      const allowReclaim = activity.applicationReclaimChecks.get(owner);
      if (!source || (allowReclaim && !allowReclaim())) return false;
      return activity.runtime.hibernateApplicationPageBinding!(
        source,
        owner,
        () => {
          const currentCheck = activity.applicationReclaimChecks.get(owner);
          return (
            canDiscard() &&
            activity.applicationSources.get(owner) === source &&
            (!allowReclaim || allowReclaim()) &&
            (!currentCheck || currentCheck())
          );
        },
      );
    });
  }
}
