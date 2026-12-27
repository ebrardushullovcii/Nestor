import AppKit
import AVFoundation
import ScreenCaptureKit

// stdout is either a list of applications or 16 kHz mono Float32 audio.
// No screen output is registered. The filter includes only the requested app.
private func fail(_ error: Error) -> Never {
    let failure = error as NSError
    let denied = failure.domain == SCStreamErrorDomain &&
        (failure.code == SCStreamError.Code.userDeclined.rawValue ||
         failure.code == SCStreamError.Code.missingEntitlements.rawValue)
    fail("Can’t hear the chosen app.\n\(failure.domain) \(failure.code) \(failure.localizedDescription)", denied: denied)
}

private func fail(_ message: String, denied: Bool = false) -> Never {
    FileHandle.standardError.write(Data(message.utf8))
    exit(denied ? 77 : 1)
}

private struct Source: Codable {
    let id: String
    let label: String
}

private final class AudioOutput: NSObject, SCStreamOutput, SCStreamDelegate {
    func stream(_ stream: SCStream, didStopWithError error: Error) {
        fail(error)
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer,
                of type: SCStreamOutputType) {
        guard type == .audio, sample.isValid, sample.numSamples > 0 else { return }
        guard let description = sample.formatDescription,
              let format = CMAudioFormatDescriptionGetStreamBasicDescription(description)?.pointee,
              format.mSampleRate == 16000, format.mChannelsPerFrame == 1,
              format.mBitsPerChannel == 32, format.mFormatFlags & kAudioFormatFlagIsFloat != 0
        else { fail("Can’t hear the chosen app.\nUnsupported audio format") }
        do {
            try sample.withAudioBufferList { buffers, _ in
                guard let first = buffers.first, let data = first.mData else { return }
                FileHandle.standardOutput.write(Data(bytes: data, count: Int(first.mDataByteSize)))
            }
        } catch { fail(error) }
    }
}

/**
 * Whether this Mac lets Nestor hear all of its sound, without asking. macOS has
 * no public way to know: a refused app only hears silence. Empty when it can't tell.
 */
private func allSoundAccess() -> String {
    typealias Preflight = @convention(c) (CFString, CFDictionary?) -> Int
    guard let tcc = dlopen("/System/Library/PrivateFrameworks/TCC.framework/TCC", RTLD_LAZY),
          let found = dlsym(tcc, "TCCAccessPreflight") else { return "" }
    switch unsafeBitCast(found, to: Preflight.self)("kTCCServiceAudioCapture" as CFString, nil) {
    case 0: return "granted"
    case 1: return "denied"
    default: return ""
    }
}

@main
struct CallAudio {
    static func main() async {
        let args = CommandLine.arguments
        guard args.count == 2 else { fail("Choose an application.") }
        let id = args[1]
        if id == "--access" {
            FileHandle.standardOutput.write(Data(allSoundAccess().utf8))
            return
        }
        let apps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }
        if id == "--list" {
            let sources = apps.compactMap { app -> Source? in
                guard let id = app.bundleIdentifier, let name = app.localizedName else { return nil }
                return Source(id: id, label: name)
            }
            FileHandle.standardOutput.write((try? JSONEncoder().encode(sources)) ?? Data("[]".utf8))
            return
        }
        guard let selected = apps.first(where: { $0.bundleIdentifier == id }) else {
            fail("The chosen app isn’t open.")
        }
        FileHandle.standardInput.readabilityHandler = { handle in
            if handle.availableData.isEmpty { exit(0) }
        }
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
            let matches = content.applications.filter { $0.processID == selected.processIdentifier }
            guard !matches.isEmpty, let display = content.displays.first else {
                fail("The chosen app has no open window.")
            }
            let filter = SCContentFilter(display: display, including: matches, exceptingWindows: [])
            let config = SCStreamConfiguration()
            config.capturesAudio = true
            config.sampleRate = 16000
            config.channelCount = 1
            config.width = 2
            config.height = 2
            let output = AudioOutput()
            defer { withExtendedLifetime(output) {} }
            let stream = SCStream(filter: filter, configuration: config, delegate: output)
            try stream.addStreamOutput(output, type: .audio, sampleHandlerQueue: DispatchQueue(label: "nestor.audio"))
            try await stream.startCapture()
            while !selected.isTerminated {
                try await Task.sleep(nanoseconds: 200_000_000)
            }
            try await stream.stopCapture()
            fail("The chosen app was closed.")
        } catch { fail(error) }
    }
}
