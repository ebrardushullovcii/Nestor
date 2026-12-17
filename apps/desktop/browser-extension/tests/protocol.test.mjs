import { URL } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { provider, parseCommand } from "../src/meeting/protocol.mjs";
test("provider requires a supported HTTPS meeting host", () => {
  for (const [host, app] of Object.entries({
    "meet.google.com": "Meet",
    "teams.microsoft.com": "Teams",
    "teams.live.com": "Teams",
    "teams.cloud.microsoft": "Teams",
    "app.zoom.us": "Zoom",
    "zoom.com": "Zoom",
  }))
    assert.equal(provider("https://" + host + "/my-room"), app);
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
    assert.equal(provider(url), undefined);
});

test("only bounded captures and complete boolean settings reach the tab", () => {
  const settings = {
    type: "settings",
    paused: true,
    speakerNames: true,
    captionNames: false,
    detectSharing: true,
    visualSpeaker: false,
  };
  const request = { type: "capture", id: randomUUID() };
  assert.deepEqual(
    parseCommand(JSON.stringify({ ...settings, unrelated: "discard" })),
    settings,
  );
  assert.deepEqual(
    parseCommand(JSON.stringify({ ...request, tabId: 99 })),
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
    assert.equal(parseCommand(raw), undefined);
});
