export { unprotectWindowsCurrentUserData } from "./windows-dpapi";
export {
  activateWindowsBrowserWindow,
  browserProcessCandidates,
  type WindowsBrowserForegroundInput,
} from "./windows-foreground";
export { createSpeechDecoder } from "./streaming-speech";
export {
  callAudioHelper,
  listAudioApplications,
  captureApplicationAudio,
} from "./call-audio";
export { recoverOverlap } from "./overlap";
export { createParakeetDecoder, transcribePair } from "./parakeet";
export {
  meetingWindows,
  meetingImage,
  watchMeeting,
  type MeetingLabels,
  type MeetingTarget,
} from "./meeting-window";
