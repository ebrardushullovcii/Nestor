# Live Assistant screen sharing privacy

Research notes for [phase 4 of the rebuild](live-assistant-rebuild.md), 15 December 2026.
The findings below come from platform documentation, source code and other projects’ reports.
We have not verified Nestor from a second device in Meet, Zoom or Teams.

**Can someone keep their pins and live answers visible while sharing the entire Mac display?**
Sometimes. No public macOS option we found guarantees that every meeting app will omit
an ordinary interactive window. If the contents must stay private, share a specific
tab or work window and check the receiving side. For several apps, share a dedicated
display and keep Nestor on the other one.

## What Nestor does today

- **Screen sharing protection** defaults on for new profiles. Electron requests protection
  for [the live popup and pins](../../apps/desktop/src/main/live-assistant/popup/popup-native.ts)
  and [the main window while it shows Live Assistant](../../apps/desktop/src/main/live-assistant/windows/window-protection.ts).
  The setting records what Nestor requests. It cannot tell us what another person sees.
- **Hide or restore** (Option+Shift+V on Mac by default) hides the popups locally and
  minimizes the workspace. Transcription can continue. Dimming a popup only changes its opacity.
- **Screenshot and answer** (Option+Shift+S by default) temporarily hides the assistant
  and [checks visibility before and after capture](../../apps/desktop/src/main/live-assistant/meeting/screen-capture.ts).
  Those checks apply only to the image Nestor sends to the model.

## Why results vary

On macOS, [Electron 44.2.0](https://github.com/electron/electron/blob/v44.2.0/shell/browser/native_window_mac.mm#L1236)
maps `setContentProtection(true)` to `NSWindowSharingNone`, also written as
`sharingType = .none`. [Apple calls the flag legacy](https://developer.apple.com/documentation/appkit/nswindow/sharingtype-swift.enum/none)
and advises against relying on it. [Electron warns](https://www.electronjs.org/docs/latest/api/browser-window#winsetcontentprotectionenable-macos-windows)
that ScreenCaptureKit can still capture the window. A floating `NSPanel` changes focus
and window behavior. Apple documents no additional capture protection for panels.

| Project using the same flag                                     | What its authors reported                                                                                                                   |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| [Murmury](https://github.com/GianlucaBave/murmury/pull/152)     | Local ScreenCaptureKit and screenshot tests on macOS 26.5.2 found zero protected test pixels. The ordinary control window remained visible. |
| [VoiceIQ](https://github.com/Srini-B/voiceiq-dictation/pull/25) | A separate process recorded the display with ScreenCaptureKit. The floating pill disappeared and reappeared as protection changed.          |
| [Wails](https://github.com/wailsapp/wails/pull/4241)            | The authors reported successful exclusion in Meet, Zoom, OBS and screenshots on macOS 15.3.2. That result covers an older OS release.       |

On Windows, Electron uses [display affinity](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwindowdisplayaffinity).
Windows 10 version 2004 and later support `WDA_EXCLUDEFROMCAPTURE`. Older versions
can show a blank window instead. Microsoft limits the protection to supported capture
paths. Nestor still needs testing on Windows.

### Cloakly on Windows

[Cloakly’s technical guide](https://getcloakly.com/help/using-cloakly/how-window-hiding-works)
describes the same `SetWindowDisplayAffinity` call and `WDA_EXCLUDEFROMCAPTURE` flag
that Electron uses. The difference is which windows it can manage. Windows requires
the calling process to own the top-level window. Cloakly’s
[privacy policy](https://getcloakly.com/privacy-policy) discloses DLL injection to
apply privacy settings to other apps. Nestor owns its windows and can use Electron
directly. We found no evidence that Cloakly provides stronger exclusion for those windows.

[Cloakly advertises](https://getcloakly.com/) automatic share detection and hiding
windows from the taskbar and Alt+Tab. It also offers [saved per-app rules](https://getcloakly.com/help/using-cloakly/persistent-rules).
These features control when protection is applied and where windows appear locally.
They do not extend capture coverage. Cloakly’s [OBS compatibility notes](https://getcloakly.com/help/compatibility/discord-and-obs)
say results vary with Game Capture and legacy screen capture. These are vendor claims.
We have not tested Cloakly independently.

## Other approaches

### Protected video layer

[Screening’s experimental Electron implementation](https://github.com/dimqsh/Screening/pull/11)
presents the overlay through Apple’s [AVSampleBufferDisplayLayer.preventsCapture](https://developer.apple.com/documentation/avfoundation/avsamplebufferdisplaylayer/preventscapture).
Chromium still handles input. The layer updates when the content changes, which makes
static pins a useful first performance test. Streaming answers and resizing change more often.

The authors **also kept the window flag**, so their results cannot isolate the layer’s
effect. On macOS 27.0.1, two local capture paths recorded zero marker pixels. ScreenCaptureKit
recorded 267 of 121,516. The count alone cannot establish whether any text was readable.
The [Meet test in their notes](https://github.com/dimqsh/Screening/blob/5b8501a419925217b93d798aebd448a55d33e74f/README.md#screen-sharing-protection)
used an earlier release. The new version still needs independent meeting tests.
Apple documents protection for the media layer only. Window borders, menus and other
UI need separate verification.

### Private macOS API

[Chromium](https://chromium-review.googlesource.com/c/chromium/src/+/5982882) adopted an
undocumented window capture exclusion API. [Otto](https://github.com/ottoappmac/otto/pull/20)
combined it with the existing flag. Its PR left the real browser sharing check open.
[Electron maintainers](https://github.com/electron/electron/issues/48258#issuecomment-3275806111)
raised Mac App Store review concerns. Apple can change private APIs without notice.
Avoid making this a dependency for Nestor.

### Share a dedicated workspace

[Meet](https://support.google.com/meet/answer/9308856?hl=en) supports a tab, window or
screen. [Teams](https://support.microsoft.com/en-us/office/share-content-in-microsoft-teams-meetings-fcc2bf59-aecd-4481-8f99-ce55dd836ce8)
also supports window sharing. For a one-monitor setup, [DeskPad](https://github.com/Stengo/DeskPad)
creates a virtual second display inside a window. Share the virtual display and keep
Nestor on the physical desktop. Selecting the physical display exposes that desktop again.

### Filter a recording Nestor controls

[Rewind](https://github.com/tnrjns/Rewind/pull/23) used Apple’s
[SCContentFilter](<https://developer.apple.com/documentation/screencapturekit/sccontentfilter/init(display:excludingwindows:)>)
to leave its status pill out of its own recordings. This could reduce flicker during
Nestor screenshots. Only the app creating a capture stream can set that stream’s filter.

## What to verify before making a stronger claim

1. Use synthetic notes and a second device receiving a test call. Check Meet, Zoom
   and Teams separately. Record the OS, browser or client version and sharing mode.
2. Compare protection off and on. Confirm the test content is visible locally and
   appears remotely in the unprotected full-display control. Check window sharing separately.
3. Watch the receiving device during startup, moving, resizing, streaming, opening
   quick settings, hiding and restoring. Record any brief exposure, blank rectangle
   or readable content. A single clean screenshot can miss a transition.
4. If evaluating the video layer, compare the flag alone, layer alone and both.
   Measure idle CPU and memory with several pins, then typing and scrolling responsiveness
   during a streamed answer. Keep native work behind `packages/os-integration`.

Until those results exist, describe protection as best effort. Screen sharing tests
say nothing about audio capture, focus changes or activity monitoring.
