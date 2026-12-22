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
import { explainInChat } from "../popup/popup-problem";
import { captureScreen } from "./screen-capture";

type Host = Pick<LiveAssistantHost, "core" | "meeting" | "popup">;

/** Choosing the meeting and the pictures taken from it. */
export const meetingRoutes = {
  suggestionPicture: ({ core }: Host, input: unknown) =>
    core.suggestionPicture(LiveSuggestionPictureInputSchema.parse(input)),
  /** The detached strip has no chat box, so its picture goes to the popup's. */
  addScreenshot: (
    { popup }: Host,
    _input: unknown,
    { sender }: IpcMainInvokeEvent,
  ) =>
    explainInChat(popup, sender, async () => {
      const image = await captureScreen(popup.bounds());
      const chat = popup.chatFor(sender);
      const event: LiveAssistantEvent = { type: "draft-image", image };
      if (!chat.isDestroyed()) chat.send(LIVE_ASSISTANT_CHANNELS.event, event);
    }),
  meetingTab: ({ meeting }: Host, input: unknown) =>
    meeting.tabAction(LiveMeetingTabActionSchema.parse(input)),
  listMeetingWindows: ({ meeting }: Host) => meeting.list(),
  selectMeetingWindow: ({ meeting }: Host, input: unknown) => {
    meeting.select(NonEmptyStringSchema.nullable().parse(input));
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
