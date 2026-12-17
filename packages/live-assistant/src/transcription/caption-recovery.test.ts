import { expect, test, vi } from "vitest";
import {
  LiveAssistantSettingsSchema,
  type LiveAssistantEvent,
} from "@nestor/contracts";
import { setup, packet } from "../../test/meeting-fixture";
import type { StreamingEngine } from "../live-routes";
import { createLiveCaptions } from "./live-captions";
import { vocabulary } from "./vocabulary";

function fixture() {
  const close = vi.fn();
  const open = vi.fn<StreamingEngine["open"]>(() => ({
    write: vi.fn(),
    finish: vi.fn(),
    close,
  }));
  const events: LiveAssistantEvent[] = [];
  const append = vi.fn();
  const settings = LiveAssistantSettingsSchema.parse({});
  let now = 0;
  const captions = createLiveCaptions(
    {
      settings: () => settings,
      clock: () => now,
      newId: () => crypto.randomUUID(),
      emit: (e) => events.push(e),
    },
    append,
  );
  const chunk = packet("test");
  const push = () => captions.push({ label: "test", open }, chunk);
  const advance = (ms: number) => {
    now += ms;
    push();
  };
  const lanes = () =>
    events.flatMap((e) => (e.type === "lane" ? [e.lane] : []));
  return { close, open, push, chunk, advance, lanes, append, captions };
}
test("silence stays quiet, sustained sound warns once, text clears the warning", () => {
  const { open, push, chunk, lanes } = fixture();
  for (let i = 0; i < 500; i++) push();
  expect(lanes()).toEqual([]);
  chunk.bytes.fill(12);
  for (let i = 0; i < 300; i++) push();
  expect(lanes()).toMatchObject([{ speaker: "them", state: "error" }]);
  open.mock.calls[0]![0](chunk, "heard");
  expect(lanes().at(-1)?.state).toBe("idle");
  expect(open).toHaveBeenCalledOnce();
});
test("a failed worker closes, backs off and ignores stale captions", () => {
  const { close, open, push, advance, chunk, append, lanes } = fixture();
  push();
  const [stale, reject] = open.mock.calls[0]!;
  reject("Worker exited");
  expect(close).toHaveBeenCalledOnce();
  advance(999);
  expect(open).toHaveBeenCalledOnce();
  advance(1);
  expect(open).toHaveBeenCalledTimes(2);
  const final = { ...chunk, endOfUtterance: true };
  stale(final, "Old");
  reject("stale");
  open.mock.calls[1]![0](final, "New question?");
  expect(append).toHaveBeenCalledOnce();
  expect(lanes().at(-1)?.state).toBe("idle");
});
test("persistent failure stops after two retries, a resume allows a fresh start", () => {
  const { open, push, advance, captions } = fixture();
  push();
  for (let i = 0; i < 3; i++) {
    open.mock.calls[i]![1]("Error");
    advance(20000);
  }
  expect(open).toHaveBeenCalledTimes(3);
  captions.stop();
  push();
  expect(open).toHaveBeenCalledTimes(4);
});
test("spelling replacements are literal, longest first, Unicode-aware, and never cascade", () => {
  const spell = vocabulary();
  const rules =
    "see = C\nsee plus plus = C++\nC++ = other\n.* = literal\nélan = Élan";
  expect(spell(rules, "See plus plus, see. foreseeing élan .*")).toBe(
    "C++, C. foreseeing Élan literal",
  );
  expect(spell("", "see")).toBe("see");
});

test("switching and disabling a mic keeps an unfinished remote question in the same stream", () => {
  const { assistant, captions } = setup();
  assistant.updateSettings({
    transcription: { streaming: true },
    questions: { mode: "manual" },
  });
  const chunk = packet(assistant.startSession({}).id);
  assistant.receiveAudio(chunk);
  assistant.updateSettings({
    capture: { microphoneId: "headset" },
    questions: { waitForPauseMs: 400 },
  });
  assistant.updateSettings({ capture: { microphone: false } });
  expect(assistant.getState().questionPreview).toBe("How do");
  captions[0]!({ ...chunk, endOfUtterance: true }, "How do you test?");
  expect(assistant.getState().lines).toMatchObject([
    { text: "How do you test?", speaker: "them" },
  ]);
  assistant.receiveAudio(chunk);
  expect(captions).toHaveLength(1);
});
