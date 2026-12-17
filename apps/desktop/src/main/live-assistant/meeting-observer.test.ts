import { afterEach, expect, test, vi } from "vitest";
import { LiveAssistantSettingsSchema } from "@nestor/contracts";
import { MeetingObserver, signalSettings } from "./meeting-observer";

afterEach(() => {
  vi.useRealTimers();
});
test("fallbacks require speaker names and call audio", () => {
  for (const [systemAudio, speakerNames] of [
    [false, true],
    [true, false],
  ]) {
    const options = signalSettings(
      LiveAssistantSettingsSchema.parse({
        questions: { captionNames: true, visualSpeaker: true, speakerNames },
        capture: { systemAudio },
      }),
    );
    expect(options).toEqual({
      speakerNames: false,
      captionNames: false,
      visualSpeaker: false,
      detectSharing: false,
      meetingChat: false,
      participants: false,
      cropPresentation: false,
    });
  }
});
test("only unambiguous speakers from enabled sources count and stale labels clear", () => {
  vi.useFakeTimers();
  const publish = vi.fn();
  const observer = new MeetingObserver(publish);
  const on = {
    speakerNames: true,
    captionNames: true,
    visualSpeaker: true,
    paused: false,
    detectSharing: true,
  };
  const data = {
    labels: ["Mira is speaking", "Lina is presenting"],
    captionName: "Anna",
    borderName: "Jake",
  };
  observer.read(data, on);
  expect(publish).toHaveBeenLastCalledWith(true, "Mira");
  observer.read({ ...data, labels: [] }, on);
  expect(publish).toHaveBeenLastCalledWith(false, "Anna");
  observer.read({ ...data, labels: [] }, { ...on, captionNames: false });
  expect(publish).toHaveBeenLastCalledWith(false, "Jake");
  observer.read({ ...data, mixed: true }, on);
  expect(observer.details.mixed).toBe(true);
  expect(publish).toHaveBeenLastCalledWith(true, null);
  observer.read({ labels: [], captionName: "You", borderName: "Jake" }, on);
  expect(observer.details.mixed).toBeUndefined();
  expect(publish).toHaveBeenLastCalledWith(false, null);
  observer.read(data, on);
  vi.advanceTimersByTime(2501);
  expect(observer.fresh()).toBe(false);
  expect(publish).toHaveBeenLastCalledWith();
});
test("meeting details require independent opt-ins and expire when the tab stops responding", () => {
  vi.useFakeTimers();
  const publish = vi.fn();
  const observer = new MeetingObserver(publish);
  const sample = {
    labels: ["Ria is speaking", "Pavel is presenting"],
    people: [{ name: "Ria", hand: true }],
    chat: [{ text: "Which test?" }],
  };
  const off = {
    paused: false,
    ...signalSettings(LiveAssistantSettingsSchema.parse({})),
  };
  observer.read(sample, off);
  expect(observer.details).toEqual({});
  const options = {
    ...off,
    participants: true,
    meetingChat: true,
    detectSharing: true,
    speakerNames: true,
  };
  observer.read(sample, options);
  expect(publish).toHaveBeenLastCalledWith(true, "Ria");
  expect(observer.details).toMatchObject({
    presenter: "Pavel",
    chat: sample.chat,
    people: sample.people,
  });
  expect(
    observer.switched(
      {
        sharing: true,
        speaker: "Ria",
        title: "Test",
        detail: null,
        presenter: "Mira",
      },
      true,
    ),
  ).toBe(true);
  vi.advanceTimersByTime(2501);
  expect(observer.details).toEqual({});
  observer.read(sample, {
    ...options,
    meetingChat: false,
    participants: false,
  });
  expect(observer.details.people).toBeUndefined();
  expect(observer.details.chat).toBeUndefined();
});

test("requires selected tab audio, live Parakeet and both opt-ins to read remote tracks", () => {
  function enabled(
    tab = true,
    speakerNames = true,
    recoverOverlap = true,
    streaming = true,
  ) {
    return signalSettings(
      LiveAssistantSettingsSchema.parse({
        questions: { speakerNames, recoverOverlap },
        transcription: { model: "parakeet", streaming },
        capture: {
          systemAudio: true,
          application: tab
            ? { id: "nestor.meeting-tab", label: "Connected meeting tab" }
            : null,
        },
      }),
    ).participantAudio;
  }
  expect(enabled()).toBe(true);
  expect(enabled(false)).toBeFalsy();
  expect(enabled(true, false)).toBeFalsy();
  expect(enabled(true, true, false)).toBeFalsy();
  expect(enabled(true, true, true, false)).toBeFalsy();
});
