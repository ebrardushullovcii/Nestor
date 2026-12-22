export { unprotectWindowsCurrentUserData } from "./windows-dpapi";
export {
  activateWindowsBrowserWindow,
  browserProcessCandidates,
  type WindowsBrowserForegroundInput,
} from "./windows-foreground";
export {
  callAudioHelper,
  listAudioApplications,
  captureApplicationAudio,
} from "./call-audio";
export { recoverOverlap } from "./overlap";
export { createParakeetDecoder, transcribePair } from "./parakeet";
export {
  meetingWindows,
  MeetingUnavailable,
  meetingImage,
  lookedAtImage,
  takenShortcuts,
  watchMeeting,
  type MeetingLabels,
  type MeetingProblem,
  type MeetingTarget,
} from "./meeting-window";
