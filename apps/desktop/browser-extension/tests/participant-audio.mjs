/* global document, AudioContext, RTCPeerConnection, window, console */
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

export async function checkParticipantAudio({
  page,
  connect,
  settings,
  waitFor,
  packets,
  request,
  disconnected,
}) {
  await page.bringToFront();
  await page.goto("https://meet.google.com/abc-defg-hij");
  await page.evaluate(async () => {
    const ctx = new AudioContext();
    await ctx.resume();
    const sender = new RTCPeerConnection(),
      receiver = new RTCPeerConnection();
    window.peers = [sender, receiver];
    sender.onicecandidate = (e) =>
      e.candidate && receiver.addIceCandidate(e.candidate);
    receiver.onicecandidate = (e) =>
      e.candidate && sender.addIceCandidate(e.candidate);
    const names = new Map();
    document.body.innerHTML = "";
    receiver.ontrack = (e) => {
      const name = names.get(e.streams[0].id);
      const tile = document.createElement("div");
      tile.dataset.participantId = name;
      tile.dataset.participantName = name;
      tile.dataset.speaking = "true";
      tile.textContent = name;
      if (name === "Casey") tile.dataset.isSelf = "true";
      const audio = document.createElement("audio");
      audio.autoplay = true;
      audio.srcObject = e.streams[0];
      tile.append(audio);
      document.body.append(tile);
    };
    for (const [name, frequency] of [
      ["Sam", 440],
      ["Alex", 880],
      ["Casey", 600],
    ]) {
      const dest = ctx.createMediaStreamDestination();
      const tone = ctx.createOscillator(),
        gain = ctx.createGain();
      tone.frequency.value = frequency;
      gain.gain.value = 0.01;
      tone.connect(gain).connect(dest);
      tone.start();
      names.set(dest.stream.id, name);
      sender.addTrack(dest.stream.getAudioTracks()[0], dest.stream);
    }
    await sender.setLocalDescription(await sender.createOffer());
    await receiver.setRemoteDescription(sender.localDescription);
    await receiver.setLocalDescription(await receiver.createAnswer());
    await sender.setRemoteDescription(receiver.localDescription);
  });
  await page.waitForFunction(
    () =>
      document.querySelectorAll("audio").length === 3 &&
      [...document.querySelectorAll("audio")].every((a) => !a.paused),
  );
  packets.length = 0;
  await connect(true);
  const parts = () => packets.filter((p) => p.type === "participantAudio");
  await waitFor(
    () => packets.some((p) => p.type === "signals" && p.mixed),
    "No concurrent speakers",
  );
  await sleep(300);
  assert.equal(parts().length, 0);
  request({ ...settings, participantAudio: true });
  await waitFor(
    () => new Set(parts().map((p) => p.name)).size === 2,
    "No separate remote audio",
  );
  assert.deepEqual([...new Set(parts().map((p) => p.name))].sort(), [
    "Alex",
    "Sam",
  ]);
  const active = packets.filter((p) => p.type === "signals" && p.mixed).at(-1);
  assert.deepEqual([...active.activePair].sort(), ["Alex", "Sam"]);
  await page.evaluate(() => {
    document.querySelector(
      '[data-participant-id="Sam"]',
    ).dataset.participantName = "Taylor";
  });
  await waitFor(
    () => packets.some((p) => p.activePair?.includes("Taylor")),
    "Tile never changed",
  );
  await sleep(350);
  assert.ok(
    !parts().some((p) => p.name === "Taylor"),
    "Reused track misattributed",
  );
  request({ ...settings, participantAudio: true, paused: true });
  await sleep(180);
  const count = parts().length;
  await sleep(300);
  assert.equal(parts().length, count);
  request({ ...settings, participantAudio: true });
  await waitFor(() => parts().length > count, "No separate audio on resume");
  await page.goto("https://meet.google.com/xyz-abcd-xyz");
  await waitFor(disconnected, "Participant streams did not close");
  console.log("Participant tracks PASS");
}
