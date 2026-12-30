export type StopState = "stopped" | "skipped" | "failed";
export type StopReason = { state: StopState; text: string | null };

export const STOP_LABEL: Record<StopState, string> = {
  failed: "Couldn’t apply",
  stopped: "Apply stopped",
  skipped: "Apply skipped",
};
