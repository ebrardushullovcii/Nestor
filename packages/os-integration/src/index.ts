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
export { createParakeetDecoder } from "./parakeet";
export {
  meetingWindows,
  MeetingUnavailable,
  meetingImage,
  displayImage,
  lookedAtImage,
  takenShortcuts,
  watchMeeting,
  type MeetingLabels,
  type MeetingProblem,
  type MeetingTarget,
} from "./meeting-window";
export {
  catchKeys,
  type CaughtKey,
  type KeyCatch,
  type KeyCatchOptions,
  type KeyHelper,
} from "./key-catcher";
export { helperKey, macKey, windowsKey } from "./key-ids";
