# Live Assistant in Nestor Browser Companion

Job Finder and Live Assistant share one browser installation and desktop connection. Select an individual Meet, Teams or Zoom web tab in Chrome or Edge 125 or newer. Use a dedicated window for Safari and native meeting apps.

## Setup

In Nestor settings, select **Job Finder** and find **Where searches and applications run**. Connect the desired browser profile. Follow the prompts to load the bundled extension and enter the one-time pairing code. Pin the selected profile and make the Nestor toolbar button visible. If already paired, use the same profile. Check the Job Finder browser mode after first pairing, which may enable automatic switching to that browser.

When upgrading an unpacked Companion, reload the extension from the updated build. Check that it shows version 0.3.0 or newer. It now requests permission for tab capture and offscreen processing. Remove the old standalone Nestor Meeting Tab extension if you installed it.

## During a call

1. For tab-only sound, enable **Call audio** and choose **Connected meeting tab** under **Call source**. The microphone remains independent. With this source selected, transcription of other speakers waits for a connected tab. Other source settings keep their own audio paths.
2. Start or resume a Live Assistant call. Under **Quick settings → Meeting window & automation → Connect browser tab**, choose the tab option. Within two minutes, click Nestor in the browser toolbar while the actual meeting tab is active. The badge shows LIVE. Switch tabs freely.
3. Keep **Visual questions** on **Manual** for explicit screenshots. **Suggest** asks first. With visual questions and answers both automatic, screenshots may go to AI during detected sharing. The whole visible tab can appear, including chats and names. Check consent and close unrelated panels.
4. Pause to suspend screenshots, speaker checks and audio delivery. The browser can still display a capture indicator because playback stays connected. Click the toolbar button again to release the tab, or end the Nestor call. Navigating, closing the tab or losing the connection releases it too. A visible call-ended or rejoin indicator can release capture on the same page. If the provider exposes no such indicator, leaving the meeting may keep the tab connected. Disconnect it explicitly in that case.
5. An unexpected disconnection blocks screenshots. Clearing the source in Nestor restores display screenshots. Changing to or from tab audio requires a new selection.

## Browser tab options

All three options start off and are available under Questions and in Quick settings. They apply to the connected browser tab. Browser Companion 0.3.0 adds them without additional extension permissions.

- **Show visible participants** shows up to 24 visible names and available indicators for a muted mic, camera off and raised hand. Tiles can disappear when the meeting layout changes. This list cannot establish who joined or left. The current presenter and active speaker are tracked separately. When the presenter changes, Nestor clears the recent share images.
- **Use meeting chat** shows up to three visible messages of up to 1,200 characters each in Answers. Expand Meeting chat and select one to append it to the editable draft. The reader does not open panels, follow links or submit messages. Check the draft before sending. Screenshots still include anything visible in their capture area.
- **Capture presentation only** requires one identifiable remote screen-share video or canvas. Nestor checks its location before and after capture. It blocks tab screenshots when the region is unavailable or ambiguous. Meeting controls and overlays inside that rectangle can still appear. This option does not limit native window or display screenshots.

With **Suggest meeting sources** enabled, a connected Companion also reports counts of likely meeting tabs by service at start or resume. A matching address can be a lobby or an ended call. The toolbar click selects the exact tab.

## Implementation and checks

The meeting module uses a separate message type over the authenticated local connection. The toolbar action selects a regular tab and binds capture to that document. The module uses isolated scripts and tab capture. It does not open a debugger, navigate, mute, group or close the selected tab. Browser Companion also has broad site and debugger permissions for Job Finder.

A document-scoped observer coalesces changes and checks again once per second. Speaker detection reads enabled labels, participant activity fields, recent caption authors and optionally a distinctive tile highlight. Names need consistent evidence across a speech interval. Browser participant IDs stay in the document. No WebRTC connection interception or voice matching is used. Ambiguity leaves the speaker unnamed. Layout, language and provider changes affect detection. Names can appear in saved transcripts and AI context. The video track is disabled between requests. Tab audio normally uses one local 16 kHz mono stream with separate playback. No video or raw audio recording is written by this module.

**Separate overlapping voices** is an additional opt-in under **Settings → Questions → Advanced**, with the other speaker-name sources. Turning it on also turns on **Show speaker names**. With live English Parakeet and **Connected meeting tab** audio, the extension can also send two individually labeled, playing remote audio tracks to the local desktop app. This requires the service to expose them on distinct participant tiles. Nestor keeps a rolling 12-second audio buffer in memory. A pause, source change or disconnect clears it. If only mixed audio is available, the local separation model can attempt to recover two unnamed lines. Check the wording before sending. Two visible names alone cannot establish who said each part.

Run from the repository root with a recent Playwright Chrome for Testing installation. Set CHROMIUM_BIN if needed. The browser check uses disposable profiles, intercepted Meet, Teams and Zoom layouts, local WebRTC video, generated sound in separate tabs and the desktop relay. It exercises the actual extension against synthetic pages. Real service layouts need separate checks.

```sh
node apps/desktop/browser-extension/build.mjs
pnpm exec vitest run apps/desktop/browser-extension
node apps/desktop/browser-extension/tests/browser.mjs
```
