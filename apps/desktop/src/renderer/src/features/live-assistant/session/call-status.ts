import type { LiveViewState } from "../state/apply-live-event";

export function callStatus(view: LiveViewState): string {
  if (view.session?.status === "paused") return "Paused";
  const { microphone, systemAudio } = view.settings.capture;
  if (!view.status.transcription.ready || !(microphone || systemAudio))
    return "Audio off";
  if (view.lanes.them?.state === "error" || view.lanes.me?.state === "error")
    return "Transcription error";
  if (!systemAudio) return "Mic only";
  return microphone ? "Listening" : "Call audio only";
}
