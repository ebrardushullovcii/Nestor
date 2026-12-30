import type { createLifecycleState } from "./application-workers";

export function createApplicationQueueTimers({
  wake,
  lifecycleState,
}: {
  wake: () => void;
  lifecycleState: ReturnType<typeof createLifecycleState>;
}) {
  let siteCooldownWakeTimer: ReturnType<typeof setTimeout> | null = null;
  const clearSiteCooldownWake = () => {
    if (siteCooldownWakeTimer) {
      clearTimeout(siteCooldownWakeTimer);
      siteCooldownWakeTimer = null;
    }
  };
  const scheduleSiteCooldownWake = (nextWakeAt: number | null) => {
    clearSiteCooldownWake();
    if (lifecycleState.stopped || nextWakeAt === null) return;
    siteCooldownWakeTimer = setTimeout(
      () => {
        siteCooldownWakeTimer = null;
        wake();
      },
      Math.min(2_147_483_647, Math.max(1, nextWakeAt - Date.now())),
    );
    siteCooldownWakeTimer.unref?.();
  };
  let receiptCheckWakeTimer: ReturnType<typeof setTimeout> | null = null;
  const clearReceiptCheckWake = () => {
    if (receiptCheckWakeTimer) {
      clearTimeout(receiptCheckWakeTimer);
      receiptCheckWakeTimer = null;
    }
  };
  const scheduleReceiptCheckWake = (nextCheckAt: number | null) => {
    clearReceiptCheckWake();
    if (lifecycleState.stopped || nextCheckAt === null) return;
    receiptCheckWakeTimer = setTimeout(
      () => {
        receiptCheckWakeTimer = null;
        wake();
      },
      Math.min(2_147_483_647, Math.max(1, nextCheckAt - Date.now())),
    );
    receiptCheckWakeTimer.unref?.();
  };
  return {
    clearSiteCooldownWake,
    scheduleSiteCooldownWake,
    clearReceiptCheckWake,
    scheduleReceiptCheckWake,
  };
}
