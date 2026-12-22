import {
  LiveApplicationCaptureSchema,
  LiveAudioChunkInputSchema,
  LiveAudioTestSchema,
  LivePrivacyPageSchema,
  LiveSoundReportSchema,
  LiveSpeakerSchema,
  NonEmptyStringSchema,
} from "@nestor/contracts";
import type { IpcMainInvokeEvent } from "electron";
import type { LiveAssistantHost } from "../live-assistant-host";
import {
  audioApplications,
  startApplication,
  stopApplication,
} from "./application-audio";
import { openPrivacy, privacyAccess } from "./privacy-access";

type Host = Pick<
  LiveAssistantHost,
  "core" | "meeting" | "audioTest" | "broadcast"
>;

/** The call's sound: testing it, recording it, and saying when it stops. */
export const soundRoutes = {
  cancelAudioTest: ({ audioTest }: Host) => audioTest.cancel(),
  testAudio: ({ audioTest }: Host, input: unknown) =>
    audioTest.run(LiveAudioTestSchema.parse(input)),
  listAudioApplications: async (
    { meeting }: Host,
    _input: unknown,
    event: IpcMainInvokeEvent,
  ) => meeting.suggestAudio(await audioApplications(event.sender)),
  captureApplication: (
    host: Host,
    input: unknown,
    { sender }: IpcMainInvokeEvent,
  ) =>
    startApplication(host, sender, LiveApplicationCaptureSchema.parse(input)),
  stopApplication: (
    _host: Host,
    input: unknown,
    { sender }: IpcMainInvokeEvent,
  ) => stopApplication(sender, NonEmptyStringSchema.parse(input)),
  sendAudio: ({ core }: Host, input: unknown) =>
    core.receiveAudio(LiveAudioChunkInputSchema.parse(input)),
  reportSound: ({ core }: Host, input: unknown) =>
    core.reportSound(LiveSoundReportSchema.parse(input)),
  retrySound: ({ core }: Host, input: unknown) =>
    core.retrySound(LiveSpeakerSchema.parse(input)),
  readAccess: () => privacyAccess(),
  openPrivacy: (_host: Host, input: unknown) =>
    openPrivacy(LivePrivacyPageSchema.parse(input)),
  finishCapture: (
    { broadcast }: Host,
    input: unknown,
    { sender }: IpcMainInvokeEvent,
  ) => broadcast.captureFinished(sender, NonEmptyStringSchema.parse(input)),
};
