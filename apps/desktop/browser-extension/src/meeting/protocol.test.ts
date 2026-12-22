import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { fingerprint, provider, parseCommand } from "./protocol";

test("provider requires a supported HTTPS meeting host", () => {
  for (const [host, app] of Object.entries({
    "meet.google.com": "Meet",
    "teams.microsoft.com": "Teams",
    "teams.live.com": "Teams",
    "teams.cloud.microsoft": "Teams",
    "app.zoom.us": "Zoom",
    "zoom.com": "Zoom",
  }))
    expect(provider("https://" + host + "/my-room")).toBe(app);
  for (const url of [
    null,
    "",
    "not a url",
    "http://meet.google.com",
    "https://meet.google.com.example.org",
    "https://notzoom.us",
    "https://test@zoom.us",
    "https://zoom.us:8080",
  ])
    expect(provider(url)).toBeUndefined();
});

test("a fingerprint is the same for one meeting only and never shows its code", async () => {
  const meet = "https://meet.google.com/";
  const one = await fingerprint(meet + "abc-defg-hij");
  expect(one).toMatch(/^[0-9a-f]{64}$/);
  expect(await fingerprint(meet + "ABC-defg-hij?authuser=1")).toBe(one);
  expect(await fingerprint(meet + "xyz-abcd-xyz")).not.toBe(one);
  expect(await fingerprint(meet + "landing")).toBeUndefined();
  expect(await fingerprint("https://example.com/abc-defg-hij")).toBeUndefined();
});

test("only bounded captures and complete boolean settings reach the tab", () => {
  const settings = {
    type: "settings",
    paused: true,
    speakerNames: true,
    detectSharing: true,
  };
  const request = { type: "capture", id: randomUUID() };
  expect(
    parseCommand(JSON.stringify({ ...settings, visualSpeaker: false })),
  ).toEqual(settings);
  expect(parseCommand(JSON.stringify({ ...request, tabId: 99 }))).toEqual(
    request,
  );
  for (const raw of [
    null,
    "garbage",
    "x".repeat(1025),
    JSON.stringify({ ...settings, paused: 1 }),
    JSON.stringify({ type: "settings" }),
    JSON.stringify({ type: "capture", id: "nope" }),
    JSON.stringify({ type: "start" }),
  ])
    expect(parseCommand(raw)).toBeUndefined();
});

test("optional settings pass only as booleans, and a sample only when true", () => {
  const settings = {
    type: "settings",
    paused: false,
    speakerNames: true,
    detectSharing: false,
  };
  expect(
    parseCommand(
      JSON.stringify({
        ...settings,
        meetingChat: true,
        cropPresentation: "yes",
      }),
    ),
  ).toEqual({ ...settings, meetingChat: true });
  const id = randomUUID();
  expect(
    parseCommand(JSON.stringify({ type: "capture", id, sample: true })),
  ).toEqual({ type: "capture", id, sample: true });
  expect(
    parseCommand(JSON.stringify({ type: "capture", id, sample: false })),
  ).toEqual({ type: "capture", id });
});

test("a capture names its kept frame only with a sample and a valid id", () => {
  const id = randomUUID();
  const since = randomUUID();
  const capture = (extra: object) =>
    parseCommand(JSON.stringify({ type: "capture", id, ...extra }));
  expect(capture({ sample: true, since })).toEqual({
    type: "capture",
    id,
    sample: true,
    since,
  });
  expect(capture({ sample: false, since })).toEqual({ type: "capture", id });
  expect(capture({ sample: true, since: "nope" })).toEqual({
    type: "capture",
    id,
    sample: true,
  });
});
