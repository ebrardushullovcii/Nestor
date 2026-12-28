# Live Assistant in Nestor Browser Companion

Job Finder and Live Assistant share one browser installation and desktop connection. It works with Meet, Teams and Zoom web tabs in Chrome or Edge 125 or newer. Safari and the meeting apps use their window instead.

## Setup

The extension is optional. Without it, Nestor takes pictures of the meeting window. With it, Nestor can also see a meeting in Chrome or Edge behind other tabs and windows, and hear only that tab.

In **Settings → Answers → Advanced → Browser extension**, press **Set it up**. Two steps remain in the browser: turn on Developer mode on the Extensions page, then drag the highlighted folder onto it. Nestor connects by itself. If it doesn’t, the panel shows a code to type into the extension. Do it once per browser profile. Job Finder uses the same installation and may then use that browser when a site doesn’t work in its own. Its settings have the switch.

Leave Developer mode on. Chrome turns an unpacked extension off without it.

The extension loads its new files by itself after a Nestor update, from version 0.3.3 on. An older one needs one press of the reload arrow on the Extensions page. Until then it works with a note, but it can’t say that the meeting is covered. Remove the old standalone Nestor Meeting Tab extension if you installed it.

## During a call

1. Start a call. When a Meet, Teams or Zoom tab is open, Nestor asks whether it may see that meeting. **Allow** connects it. With more than one open, Nestor asks you to choose. A Teams tab is offered during a call only, which Nestor sees by the button that leaves it. Nestor shows **Tab connected** or **Window connected** after a test picture arrives.
2. Without another click, pictures work while the meeting is the tab showing and some of its window can be seen. Behind another tab, minimized, fully covered or on another desktop, Chrome stops drawing the page. Nestor notices within about a second and says so before a question comes. A shared screen that is still playing can be read even then, from its own video. The status says when only the shared screen can be seen. No other tab is ever sent in its place.
3. To see the meeting from anywhere, and to hear only this tab, open the meeting tab and choose **Nestor** in the browser’s **Extensions** menu, or click the pinned Nestor icon. It works at any time during the call and needs no step in Nestor first. More clicks change nothing while it works; if the tab gives no picture any more, a click connects it anew. **Stop using it** in Nestor ends it. The badge shows LIVE while pictures work.
4. For tab-only sound, enable **Call audio** and choose **Browser meeting tab** under **Call source**. The microphone stays separate.
5. The answer mode decides when a picture is sent. In **Automatic** it goes with a question about something on screen, in **Ask first** it waits for you, in **On demand** nothing is sent by itself. Turn off **Automatic screenshots** beside the answer mode to keep spoken answers and use the camera manually. When someone shares their screen, **Answer this screen** appears beside the status. Nothing is sent until you press it. The whole visible tab can appear, including chat and names.
6. Pausing suspends pictures, speaker checks and sound. Ending the call releases the tab. If the page reloads, the tab is reopened, or the browser or Nestor restarts, Nestor connects again by itself, but only to the same meeting. If the tab stays away for about ten seconds, a window with the same Google Meet code stands in until the tab is back, and Nestor says so. Teams and Zoom windows don’t name their meeting, so they never stand in. Any other open meeting is only offered. In the next call Nestor connects the meeting of the call before by itself only while you are in it and no other meeting is open; it sees the first by the page’s button to leave the call.

## Options

These are off by default and sit under **Settings → Answers**.

- **Speaker names** (Advanced) uses the names the meeting itself marks as speaking, captions that changed during the sentence, or in Zoom the only other person in a call of two. Meet’s captions must be on and in English, and a line under about three seconds is too short to be sure from captions. When it is unsure, the line stays "Interviewer" or "Them".
- **Meeting chat** (Advanced) adds a line above the chat box that opens the last three visible messages of up to 1,200 characters. Click one to add it to the chat box. The reader does not open panels, follow links or submit messages.
- **Send only the shared screen** (Advanced) needs one identifiable remote screen-share video or canvas. Nestor checks its location before and after capture, looks again for about a second while the layout settles and retakes a frame once if the page moved. If the region is unavailable or ambiguous, it gives the reason and offers to send the whole tab this time. Controls inside that rectangle can still appear. It does not limit window or screen pictures.

A connected Companion also reports how many meeting tabs are open per service, never their addresses or titles. Only when you open **Choose another** in Nestor does it tell the titles of those tabs, so you can pick one by name. The connected tab adds a fingerprint of its meeting code, so Nestor can tell the same meeting from another. A matching address can be a lobby or an ended call.

## Implementation and checks

The meeting module uses a separate message type over the authenticated local connection. Both ways of connecting bind capture to one document of a regular tab. The module uses isolated scripts, `captureVisibleTab` while the tab is showing (Chrome allows two a second) and tab capture after a toolbar click. `captureVisibleTab` returns an old picture without an error when the page is not being drawn, so the page must draw two frames right before each one. A shared screen in a page that isn’t drawn is read from its video element, only while new frames arrive. It does not open a debugger, navigate, mute, group or close the selected tab. Browser Companion also has broad site and debugger permissions for Job Finder.

A document-scoped observer coalesces changes and checks again once per second. Speaker detection reads labels, participant activity fields and recent caption authors. Names need consistent evidence across a speech interval. Browser participant IDs stay in the document. No WebRTC connection interception or voice matching is used. Ambiguity leaves the speaker unnamed. Layout, language and provider changes affect detection. Names can appear in saved transcripts and AI context. The video track is disabled between requests. Tab audio normally uses one local 16 kHz mono stream with separate playback. No video or raw audio recording is written by this module.

### Pairing

The connection listens on this computer only. While Nestor waits for the extension, it writes a one-time code into its own copy of the extension’s folder, readable by this user only. The extension reads it from there and both sides prove they know it. It is removed after use or five minutes. Web pages and other extensions can’t read that file, and a program that can write to the folder could already replace the extension itself. An extension loaded from another folder needs the code typed in.

The extension keeps up to five pairings and tells each Nestor by its own identity. It skips one it isn’t paired with and keeps looking on the other ports. It forgets a pairing only when that same Nestor, proven by the handshake, says it was removed.

### Checks

Run from the repository root with a recent Playwright Chrome for Testing installation. Set CHROMIUM_BIN if needed. The browser check uses disposable profiles, intercepted Meet, Teams and Zoom layouts, local WebRTC video, generated sound in separate tabs and the desktop relay. It exercises the actual extension against synthetic pages. The finder check covers finding, connecting and getting back to the meeting, without a browser. Real service layouts need separate checks.

```sh
node apps/desktop/browser-extension/build.mjs
pnpm exec vitest run apps/desktop/browser-extension
node apps/desktop/browser-extension/tests/browser.mjs
node apps/desktop/browser-extension/tests/pairing.mjs
node apps/desktop/browser-extension/tests/meeting-finder.mjs
```
