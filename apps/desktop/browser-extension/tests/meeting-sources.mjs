/* global document, RTCPeerConnection, window, setInterval, Image, clearInterval, console */
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

const sources = [
  [
    "Meet",
    "https://meet.google.com/xyz-abcd-xyz",
    'data-participant-id="sample"',
    'data-is-presentation="true"',
    'aria-label="In-call messages"',
    "data-message-text",
  ],
  [
    "Teams",
    "https://teams.microsoft.com/meet/123",
    'data-tid="participant-tile"',
    'data-tid="shared-content"',
    'data-tid="meeting-chat"',
    'data-tid="message-body"',
  ],
  [
    "Zoom",
    "https://app.zoom.us/wc/123/join",
    'class="video-avatar__video-container"',
    'class="share-view-container"',
    'class="chat-container"',
    'class="chat-item__chat-info-msg"',
  ],
];

// All hosts are intercepted locally. Use actual tab capture and a loopback
// peer connection to exercise frame delivery without camera, mic or service login.
export async function checkSources({
  page: host,
  connect,
  settings,
  waitFor,
  packets,
  request,
  capture,
  disconnected,
  discover,
  closed,
}) {
  for (const [app, url, tile, share, pane, body] of sources) {
    await host.bringToFront();
    await host.goto(url);
    const page = app === "Zoom" ? await zoomClient(host) : host;
    await page.evaluate(
      ({ tile, share, pane, body }) => {
        document.body.innerHTML =
          '<main style="position:absolute;top:0;left:0;width:100%;height:100%;background:#883322">' +
          "<div " +
          tile +
          ' data-participant-name="Asha" data-speaking="true">Asha</div>' +
          '<div data-participant-id="b" data-muted="true" data-participant-name="Ben" data-hand-raised="true">Ben</div>' +
          '<button aria-label="Ben is presenting">Share</button>' +
          "<section " +
          pane +
          "><span " +
          body +
          ">Sample code 312</span></section>" +
          "<div " +
          share +
          '><video style="position:fixed;left:25%;width:640px;height:360px;top:25%" muted autoplay></video></div></main>';
      },
      { tile, share, pane, body },
    );
    assert.deepEqual(await discover(), { counts: { [app]: 1 } });
    packets.length = 0;
    await connect(false, app);
    const latest = () => packets.findLast((p) => p.type === "signals");
    await waitFor(() => latest()?.loading, app + " missing loading state");
    assert.equal(latest().people, undefined);
    assert.equal(latest().chat, undefined);
    assert.equal(latest().presenter, "Ben");
    assert.ok(latest().labels.includes("Active speaker: Asha"));
    const config = {
      ...settings,
      cropPresentation: true,
      meetingChat: true,
      participants: true,
    };
    request(config);
    await waitFor(
      () => latest()?.people?.length === 2,
      app + " missing people",
    );
    assert.equal(latest().chat[0].text, "Sample code 312");
    assert.deepEqual(latest().people[1], {
      name: "Ben",
      muted: true,
      hand: true,
    });
    await assert.rejects(capture());
    await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "blue";
      ctx.fillRect(0, 0, 640, 360);
      const sender = new RTCPeerConnection(),
        receiver = new RTCPeerConnection();
      const video = document.querySelector("video");
      const stream = canvas.captureStream(10);
      window.peers = [sender, receiver];
      sender.onicecandidate = (e) => {
        if (e.candidate) void receiver.addIceCandidate(e.candidate);
      };
      receiver.onicecandidate = (e) => {
        if (e.candidate) void sender.addIceCandidate(e.candidate);
      };
      receiver.ontrack = (e) => {
        video.srcObject = e.streams[0];
      };
      sender.addTrack(stream.getVideoTracks()[0], stream);
      await sender.setLocalDescription(await sender.createOffer());
      await receiver.setRemoteDescription(sender.localDescription);
      await receiver.setLocalDescription(await receiver.createAnswer());
      await sender.setRemoteDescription(receiver.localDescription);
      window.paint = setInterval(() => ctx.fillRect(0, 0, 640, 360), 100);
    });
    await waitFor(
      () => latest()?.resolution === "640×360",
      app + " no WebRTC frames",
      8500,
    );
    const jpeg = await capture();
    const result = await page.evaluate(async (data) => {
      const img = new Image();
      img.src = "data:image/jpeg;base64," + data;
      await img.decode();
      const c = document.createElement("canvas").getContext("2d");
      c.drawImage(img, -img.width / 2, -img.height / 2);
      return [img.width, img.height, c.getImageData(0, 0, 1, 1).data[2]];
    }, jpeg);
    assert.deepEqual(result.slice(0, 2), [640, 360]);
    assert.ok(result[2] > 180);
    if (app === "Zoom") {
      await host.evaluate(
        () => (document.querySelector("#webclient").style.left = "32px"),
      );
      await assert.rejects(capture());
      await host.evaluate(
        () => (document.querySelector("#webclient").style.left = "0"),
      );
    }
    if (app === "Meet")
      await checkMeetStage({ page, latest, capture, waitFor });
    const previousShare = latest().shareId;
    const t = Date.now();
    await page.evaluate(() => {
      document
        .querySelector("[data-speaking]")
        .removeAttribute("data-speaking");
      document
        .querySelector("button")
        .setAttribute("aria-label", "Asha is presenting");
      document.querySelector("[data-participant-id=b]").remove();
    });
    await waitFor(
      () => latest().presenter === "Asha" && latest().people.length === 1,
      app + " missed handoff",
    );
    const latency = Date.now() - t;
    assert.equal(latest().shareId, previousShare + 1);
    await page.evaluate(() =>
      document
        .querySelector("button")
        .setAttribute("aria-label", "You are sharing your screen"),
    );
    await waitFor(
      () => !latest().presenter,
      app + " local share treated as remote",
    );
    await assert.rejects(capture());
    if (app === "Teams")
      await checkLightMeeting({
        page,
        waitFor,
        latest,
        capture,
        request,
        config,
      });
    if (app === "Zoom") await checkZoomSelf({ page, latest, waitFor });
    request(settings);
    await waitFor(
      () => !latest()?.chat && !latest()?.people,
      app + " did not clear private options",
    );
    await page.evaluate((app) => {
      clearInterval(window.paint);
      window.peers.forEach((peer) => peer.close());
      if (app === "Zoom") return;
      document.body.innerHTML =
        app === "Teams"
          ? '<button data-tid="anon-meeting-end-screen-rejoin-button">Rejoin the call</button>'
          : app === "Meet"
            ? "<h1>You left the meeting</h1><button>Rejoin</button>"
            : '<button aria-label="Rejoin meeting">Rejoin</button>';
    }, app);
    if (app === "Zoom") await page.goto("https://app.zoom.us/wc/456/join");
    await waitFor(disconnected, app + " did not release on exit");
    await waitFor(closed, app + " capture resources left open");
    await sleep(100);
    console.log(
      app,
      "PASS, presenter change observed in",
      latency,
      "ms, WebRTC crop",
      result.slice(0, 2),
    );
  }
}

// The light Teams web client puts the name on a stream and renders the local
// preview outside the remote stage. It need not have a "presenting" label.
async function checkLightMeeting({
  page,
  waitFor,
  latest,
  capture,
  request,
  config,
}) {
  await page.evaluate(() => {
    const video = document.querySelector("video");
    document.body.innerHTML = `<div data-tid="stage-layout">
      <div data-stream-type="Video" data-tid="My Name">My Name</div>
      <div data-tid="only-videos-wrapper">
        <style>.ring::before { content: ""; border: 4px solid rgb(91,95,199); opacity: 1; }</style>
        <div data-stream-type="Video" data-tid="Guest">Guest<span class="ring" data-tid="voice-level-stream-outline"></span></div>
        <div data-stream-type="Video" data-tid="Second">Second<span data-tid="voice-level-stream-outline"></span></div>
        <div data-stream-type="Video" data-tid="Undisplayed">Other<span data-tid="voice-level-stream-outline"></span></div>
        <div data-stream-type="ScreenSharing" data-tid="Guest">Guest
          <div data-tid="calling-stream" data-type="screen-sharing"></div>
        </div>
      </div></div>`;
    video.style.objectFit = "contain";
    video.style.width = "800px";
    document.querySelector('[data-tid="calling-stream"]').append(video);
  });
  await waitFor(
    () => latest()?.presenter === "Guest" && latest()?.resolution === "640×360",
    "Teams light share missing",
  );
  assert.deepEqual(latest().people, [{ name: "Guest" }, { name: "Second" }]);
  assert.equal(latest().borderName, undefined);
  request({ ...config, visualSpeaker: true });
  await waitFor(
    () => latest().borderName === "Guest",
    "Teams voice ring missed",
  );
  // The light client moves self into the same grid and reorders remote
  // streams. Only a named stream with its own voice indicator qualifies.
  await page.evaluate(() => {
    const grid = document.querySelector('[data-tid="only-videos-wrapper"]');
    grid.prepend(document.querySelector('[data-tid="Second"]'));
    grid.append(document.querySelector('[data-tid="My Name"]'));
  });
  await waitFor(
    () => latest().people?.[0]?.name === "Second",
    "Teams reorder missed",
  );
  assert.deepEqual(latest().people, [{ name: "Second" }, { name: "Guest" }]);
  assert.equal(latest().borderName, "Guest");
  await page.evaluate(() =>
    document.querySelector('[data-tid="Second"] span').classList.add("ring"),
  );
  await waitFor(
    () => latest().mixed,
    "Overlapping rings attributed to one speaker",
  );
  assert.deepEqual([...latest().activePair].sort(), ["Guest", "Second"]);
  assert.equal(latest().borderName, undefined);
  await page.evaluate(() =>
    document.querySelector('[data-tid="Guest"] span').classList.remove("ring"),
  );
  await waitFor(
    () => latest().borderName === "Second",
    "Teams voice handoff missed",
  );
  await page.evaluate(() =>
    document.querySelector('[data-tid="Guest"]').remove(),
  );
  await waitFor(
    () => latest().people?.length === 1,
    "Stale guest after leaving",
  );
  assert.equal(latest().borderName, "Second");
  await page.evaluate(() =>
    document.querySelector(".ring").classList.remove("ring"),
  );
  await waitFor(
    () => !latest().borderName,
    "Teams speaker stuck after silence",
  );
  assert.ok(!latest().labels.some((x) => x.startsWith("Active speaker")));
  const browser = await page.context().newCDPSession(page);
  const { windowId, bounds } = await browser.send("Browser.getWindowForTarget");
  await browser.send("Browser.setWindowBounds", {
    windowId,
    bounds: { width: 1536, height: 900 },
  });
  await waitFor(async () => {
    try {
      const data = await capture();
      const dimensions = await page.evaluate(async (jpeg) => {
        const img = new Image();
        img.src = "data:image/jpeg;base64," + jpeg;
        await img.decode();
        return [img.width, img.height];
      }, data);
      // Chromium rounds the compositor dimensions to even pixels.
      return (
        Math.abs(dimensions[0] - 640) <= 1 && Math.abs(dimensions[1] - 360) <= 1
      );
    } catch {
      return false;
    }
  }, "Teams crop failed after a non-widescreen resize");
  await page.evaluate(
    () =>
      (document.querySelector('[data-type="screen-sharing"]').dataset.type =
        "video"),
  );
  await waitFor(() => !latest().presenter, "Camera mistaken for presentation");
  await assert.rejects(capture());
  await browser.send("Browser.setWindowBounds", {
    windowId,
    bounds: { width: bounds.width, height: bounds.height },
  });
  await browser.detach();
}

// Meet's presentation control sits beside the video, outside its ancestors.
// A participant camera can be visible at the same time, even for the presenter.
async function checkMeetStage({ page, latest, capture, waitFor }) {
  await page.evaluate(() => {
    const video = document.querySelector("video");
    const tile = video.parentElement;
    tile.removeAttribute("data-is-presentation");
    tile.dataset.participantId = "presentation";
    tile.dataset.tileMediaId = "slides";

    const camera = document.createElement("div");
    camera.dataset.participantId = "camera";
    camera.dataset.tileMediaId = "camera";
    camera.innerHTML =
      '<canvas width="360" height="240" style="position:fixed;top:0;left:0"></canvas>';
    document.querySelector("main").append(camera);
  });
  await waitFor(() => !latest().resolution, "Meet used an unlabeled tile");
  await assert.rejects(capture());
  await page.evaluate(() =>
    document
      .querySelector('[data-tile-media-id="slides"]')
      .insertAdjacentHTML(
        "beforeend",
        `<button hidden aria-label="Don't watch Ben's presentation"></button>`,
      ),
  );
  await waitFor(
    () => latest().resolution === "640×360",
    "Meet remote share not identified",
  );
  assert.ok((await capture()).startsWith("/9j/"));
  await page.evaluate(() =>
    document
      .querySelector('[data-tile-media-id="slides"] button')
      .setAttribute("aria-label", "Don’t watch Asha’s presentation"),
  );
  await waitFor(() => !latest().resolution, "Meet used a stale presenter");
  await assert.rejects(capture());
  await page.evaluate(() => {
    const video = document.querySelector("video");
    video.hidden = true;
    video.srcObject = null;
    document
      .querySelector('[data-tile-media-id="slides"] button')
      .setAttribute("aria-label", "Don’t watch Ben’s presentation");
  });
  await waitFor(() => !latest().presenter, "Meet kept a disconnected share");
  await assert.rejects(capture());
  await page.evaluate(() => {
    const video = document.querySelector("video");
    video.hidden = false;
    video.srcObject = new window.MediaStream([
      window.peers[1].getReceivers()[0].track,
    ]);
    document.querySelector('[data-tile-media-id="slides"] button').remove();
    document.querySelector('[data-tile-media-id="camera"]').remove();
    document.querySelector(
      '[data-tile-media-id="slides"]',
    ).dataset.isPresentation = "true";
  });
  await waitFor(
    () => latest().presenter === "Ben" && latest().resolution === "640×360",
    "Meet did not resume the video after reconnecting",
  );
  assert.equal(latest().shareId, 3);
}

// The real Zoom web client is embedded on the same route. The outer
// document and a different frame both contain misleading speaker labels.
async function zoomClient(host) {
  await host.evaluate(() => {
    const decoy = document.createElement("iframe");
    decoy.srcdoc = '<button aria-label="Toni is speaking">Toni</button>';
    const frame = document.createElement("iframe");
    frame.id = frame.name = "webclient";
    frame.src = document.location.href;
    frame.style.cssText =
      "position:fixed;inset:0;border:0;width:100%;height:100%";
    document.body.append(decoy, frame);
  });
  const client = await (
    await host.waitForSelector("#webclient")
  ).contentFrame();
  await client.waitForURL(host.url());
  return client;
}

async function checkZoomSelf({ page, latest, waitFor }) {
  await page.evaluate(() => {
    document.body.innerHTML = `<div class="footer-participants-button">
        <button aria-label="open the participants list pane,[1] particpants">Participants</button></div>
      <div class="video-avatar__avatar" data-speaking="true">
        <div class="video-avatar__avatar-title">Taylor</div></div>`;
  });
  await waitFor(
    () => latest().people?.length === 0,
    "Zoom counted self in solo room",
  );
  assert.deepEqual(latest().labels, []);
  await page.evaluate(() => {
    document
      .querySelector("button")
      .setAttribute(
        "aria-label",
        "open the participants list pane,[2] particpants",
      );
    document.body.insertAdjacentHTML(
      "beforeend",
      `<div class="participants-li"><div class="participants-item__name-section">
      <span class="participants-item__display-name">Jamie</span><span class="participants-item__name-label">(Me)</span>
      </div></div><div class="video-avatar__avatar" data-speaking="true">
        <div class="video-avatar__avatar-title">Jamie</div></div>`,
    );
  });
  await waitFor(
    () => latest().people?.[0]?.name === "Taylor",
    "Zoom roster marker did not update",
  );
  assert.deepEqual(latest().labels, ["Active speaker: Taylor"]);
  assert.equal(latest().people.length, 1);
  await page.evaluate(() => {
    document.querySelector(".participants-li").remove();
    document.querySelector(".video-avatar__avatar").dataset.speaking = "false";
  });
  await waitFor(
    () => !latest().labels.length,
    "Zoom lost self after roster closed",
  );
  assert.deepEqual(latest().people, [{ name: "Taylor" }]);
}
