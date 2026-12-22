# Live Assistant in Nestor Browser Companion

Job Finder and Live Assistant share one browser installation and desktop connection. It works with Meet, Teams and Zoom web tabs in Chrome or Edge 125 or newer. Safari and the meeting apps use their window instead.

## Setup

In Nestor settings, select **Job Finder** and find **Where searches and applications run**. Connect the desired browser profile. Follow the prompts to load the bundled extension and enter the one-time pairing code. Pin the selected profile and make the Nestor toolbar button visible. If already paired, use the same profile. Check the Job Finder browser mode after first pairing, which may enable automatic switching to that browser.

When upgrading an unpacked Companion, reload the extension from the updated build. Check that it shows version 0.3.1 or newer. Version 0.3.0 still connects but can’t say why a screenshot failed or make a one-time whole-tab exception. It now requests permission for tab capture and offscreen processing. Remove the old standalone Nestor Meeting Tab extension if you installed it.

## During a call

The extension is optional. Without it, Nestor uses the meeting window, which works while it is covered but not while it is minimized or another tab is showing.

1. Start a call. When a Meet, Teams or Zoom tab is open, Nestor shows **Use this Google Meet call?** Press **Use it**. That is the only step. Nestor says **Connected** after a real test picture arrived.
2. Pictures work while the meeting is the tab showing in its Chrome window, including when Chrome is covered, minimized or on another desktop. No other tab is ever sent in its place: if another one is in front, Nestor says so before a question comes.
3. For pictures while another tab is showing, or to hear only this tab, click the Nestor icon on the meeting tab. It works at any time during the call and needs no step in Nestor first. The badge shows LIVE.
4. For tab-only sound, enable **Call audio** and choose **Connected meeting tab** under **Call source**. The microphone stays separate.
5. The answer mode decides when a picture is sent. In **Automatic** it goes with a question about something on screen, in **Suggest** it waits for you, in **Manual** nothing is sent by itself. **Screen questions** turns it off altogether. The whole visible tab can appear, including chat and names.
6. Pausing suspends pictures, speaker checks and sound. Ending the call, leaving the page, closing the tab or losing the connection releases it. Nestor then falls back to the meeting window if it can, and otherwise offers **Reconnect**.

## Options

All are off by default and sit under **Settings → Questions**.

- **Speaker names** uses the names the meeting itself marks as speaking or captioning. When it is unsure, the line stays "Interviewer" or "Them".
- **Meeting chat** (Advanced) shows the last three visible messages of up to 1,200 characters. Select one to add it to your draft. The reader does not open panels, follow links or submit messages.
- **Send only the shared screen** (Advanced) needs one identifiable remote screen-share video or canvas. Nestor checks its location before and after capture, looks again for about a second while the layout settles and retakes a frame once if the page moved. If the region is unavailable or ambiguous, it gives the reason and offers to send the whole tab this time. Controls inside that rectangle can still appear. It does not limit window or screen pictures.

A connected Companion also reports how many meeting tabs are open per service, never their addresses or titles. A matching address can be a lobby or an ended call.

## Implementation and checks

The meeting module uses a separate message type over the authenticated local connection. Both ways of connecting bind capture to one document of a regular tab. The module uses isolated scripts, `captureVisibleTab` while the tab is showing (Chrome allows two a second) and tab capture after a toolbar click. It does not open a debugger, navigate, mute, group or close the selected tab. Browser Companion also has broad site and debugger permissions for Job Finder.

A document-scoped observer coalesces changes and checks again once per second. Speaker detection reads labels, participant activity fields and recent caption authors. Names need consistent evidence across a speech interval. Browser participant IDs stay in the document. No WebRTC connection interception or voice matching is used. Ambiguity leaves the speaker unnamed. Layout, language and provider changes affect detection. Names can appear in saved transcripts and AI context. The video track is disabled between requests. Tab audio normally uses one local 16 kHz mono stream with separate playback. No video or raw audio recording is written by this module.

**Separate overlapping voices** is an additional opt-in under **Settings → Questions → Advanced**, shown once **Speaker names** is on. With live English Parakeet and **Connected meeting tab** audio, the extension can also send two individually labeled, playing remote audio tracks to the local desktop app. This requires the service to expose them on distinct participant tiles. Nestor keeps a rolling 12-second audio buffer in memory. A pause, source change or disconnect clears it. If only mixed audio is available, the local separation model can attempt to recover two unnamed lines. Check the wording before sending. Two visible names alone cannot establish who said each part.

Run from the repository root with a recent Playwright Chrome for Testing installation. Set CHROMIUM_BIN if needed. The browser check uses disposable profiles, intercepted Meet, Teams and Zoom layouts, local WebRTC video, generated sound in separate tabs and the desktop relay. It exercises the actual extension against synthetic pages. Real service layouts need separate checks.

```sh
node apps/desktop/browser-extension/build.mjs
pnpm exec vitest run apps/desktop/browser-extension
node apps/desktop/browser-extension/tests/browser.mjs
```
