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
    fail(error.localizedDescription, denied: denied)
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
        else { fail("The selected app returned an unsupported audio format.") }
        do {
            try sample.withAudioBufferList { buffers, _ in
                guard let first = buffers.first, let data = first.mData else { return }
                FileHandle.standardOutput.write(Data(bytes: data, count: Int(first.mDataByteSize)))
            }
        } catch { fail(error) }
    }
}

@main
struct CallAudio {
    static func main() async {
        let args = CommandLine.arguments
        guard args.count == 2 else { fail("Choose an application.") }
        let id = args[1]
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
            fail("The selected application is not running.")
        }
        FileHandle.standardInput.readabilityHandler = { handle in
            if handle.availableData.isEmpty { exit(0) }
        }
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
            let matches = content.applications.filter { $0.processID == selected.processIdentifier }
            guard !matches.isEmpty, let display = content.displays.first else {
                fail("Cannot access the selected application. Check Screen & System Audio Recording permission.")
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
                try await Task.sleep(nanoseconds: 500_000_000)
            }
            try await stream.stopCapture()
            fail("The selected application closed. Reopen it and resume transcription.")
        } catch { fail(error) }
    }
}
