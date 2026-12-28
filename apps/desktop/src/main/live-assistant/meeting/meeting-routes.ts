import {
  LIVE_ASSISTANT_CHANNELS,
  LiveMeetingTabActionSchema,
  LiveScreenshotQuestionSchema,
  LiveSuggestionPictureInputSchema,
  NonEmptyStringSchema,
  type LiveAssistantEvent,
} from "@nestor/contracts";
import type { IpcMainInvokeEvent } from "electron";
import type { LiveAssistantHost } from "../live-assistant-host";
import { captureWindow, screenshotToChat } from "./screen-capture";

type Host = Pick<LiveAssistantHost, "access" | "core" | "meeting" | "popup">;

/** Choosing the meeting and the pictures taken from it. */
export const meetingRoutes = {
  testScreenshot: ({ access }: Host) => {
    access.asked();
    return captureWindow(undefined);
  },
  suggestionPicture: ({ core }: Host, input: unknown) =>
    core.suggestionPicture(LiveSuggestionPictureInputSchema.parse(input)),
  /** The detached strip has no chat box, so its picture goes to the popup's. */
  addScreenshot: (
    { access, popup }: Host,
    _input: unknown,
    { sender }: IpcMainInvokeEvent,
  ) => {
    const tell = (event: LiveAssistantEvent) => {
      const chat = popup.chatFor(sender);
      if (!chat.isDestroyed()) chat.send(LIVE_ASSISTANT_CHANNELS.event, event);
    };
    return screenshotToChat(popup.bounds, () => access.asked(), tell);
  },
  meetingTab: ({ meeting }: Host, input: unknown) =>
    meeting.tabAction(LiveMeetingTabActionSchema.parse(input)),
  listMeetingWindows: ({ meeting }: Host) => meeting.list(),
  selectMeetingWindow: async ({ meeting }: Host, input: unknown) => {
    await meeting.select(NonEmptyStringSchema.nullable().parse(input));
  },
  screenshotWholeTab: async ({ core }: Host, input: unknown) => {
    await core.screenshotAndAnswer(
      LiveScreenshotQuestionSchema.parse(input),
      "whole-tab",
    );
  },
  answerMeetingScreen: async ({ core }: Host) => {
    await core.screenshotAndAnswer("", "meeting");
  },
  readTurnImages: ({ core }: Host, input: unknown) =>
    core.turnImages(NonEmptyStringSchema.parse(input)),
};
