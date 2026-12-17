import AppKit
import ScreenCaptureKit

private func output<T: Encodable>(_ value: T) throws {
    let data = try JSONEncoder().encode(value)
    FileHandle.standardOutput.write(data + Data([10]))
}

private func windows(_ id: UInt32 = 0) -> [Target] {
    let options: CGWindowListOption = id == 0 ? [.optionOnScreenOnly, .excludeDesktopElements] : [.optionIncludingWindow]
    let all = CGWindowListCopyWindowInfo(options, id) as? [[String: Any]] ?? []
    return all.compactMap { item in
        guard item[kCGWindowIsOnscreen as String] as? Bool == true,
              item[kCGWindowLayer as String] as? Int == 0,
              let number = item[kCGWindowNumber as String] as? UInt32,
              let pid = item[kCGWindowOwnerPID as String] as? Int32,
              pid != getppid(),
              let title = item[kCGWindowName as String] as? String,
              !title.isEmpty, title.count < 512 else { return nil }
        var target = Target(id: number, pid: pid, title: title)
        let app = NSRunningApplication(processIdentifier: pid)
        target.appId = app?.bundleIdentifier
        if id == 0 {
            target.appName = app?.localizedName ?? item[kCGWindowOwnerName as String] as? String
        }
        return target
    }
}

private func selectedWindow(_ target: Target) -> Target? {
    windows(target.id).first(where: target.matches)
}

private func attribute<T>(_ element: AXUIElement, _ name: String) -> T? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value as? T
}


private func frame(_ node: AXUIElement) -> CGRect? {
    guard let position: AXValue = attribute(node, kAXPositionAttribute),
          let size: AXValue = attribute(node, kAXSizeAttribute) else { return nil }
    var point = CGPoint.zero
    var dimensions = CGSize.zero
    guard AXValueGetValue(position, .cgPoint, &point),
          AXValueGetValue(size, .cgSize, &dimensions) else { return nil }
    return CGRect(origin: point, size: dimensions)
}

// Only dedicated caption-author controls may supply their visible text.
// Text fields and the actual caption transcript never leave the application.
private func scan(_ window: AXUIElement, captions: Bool, borders: Bool, zoom: Bool) -> SpeakerCandidates {
    var queue = [window]
    var index = 0
    var candidates = SpeakerCandidates(captions: captions, borders: borders)
    let start = ProcessInfo.processInfo.systemUptime
    while index < queue.count && ProcessInfo.processInfo.systemUptime - start < 0.45 {
        let node = queue[index]
        index += 1
        let role: String = attribute(node, kAXRoleAttribute) ?? ""
        if ["AXTextField","AXTextArea","AXSecureTextField"].contains(role) { continue }
        let author = captions && captionAuthorID(attribute(node, kAXIdentifierAttribute) ?? "")
        if role == "AXStaticText" && !author { continue }
        let keys = author ? [kAXValueAttribute, kAXTitleAttribute] : [kAXTitleAttribute, kAXDescriptionAttribute]
        for key in keys {
            guard let label: String = attribute(node,key), !label.isEmpty else { continue }
            let presentation = zoom ? zoomPresenter(label, role: role) : nil
            candidates.inspect(presentation ?? label, authorID: author) { frame(node) }
            if author { break }
        }
        if queue.count < 400, let children: [AXUIElement] = attribute(node,kAXChildrenAttribute) {
            queue.append(contentsOf: children.prefix(400 - queue.count))
        }
    }
    return candidates
}

private func observe(_ target: Target, captions: Bool, borders: Bool, watch: inout PresentationWatch) async throws {
    guard AXIsProcessTrusted() else { try output(["error":"access"]); return }
    let app = AXUIElementCreateApplication(target.pid)
    AXUIElementSetMessagingTimeout(app, 0.15)
    let list: [AXUIElement] = attribute(app, kAXWindowsAttribute) ?? []
    let matches = list.filter { (attribute($0, kAXTitleAttribute) as String?) == target.title }
    guard matches.count == 1 else { try output(["error":"ambiguous"]); return }
    let zoom = target.appId == "us.zoom.xos"
    var candidates = watch.read(zoom: zoom) {
        autoreleasepool { scan(matches[0], captions: captions, borders: borders, zoom: zoom) }
    }
    if candidates.needsImage, #available(macOS 14.0, *), CGPreflightScreenCaptureAccess(),
       let (image, bounds) = try? await readImage(target, maxEdge: 960, maxScale: 1) {
        autoreleasepool { candidates.classify(image, window: bounds) }
    }
    guard selectedWindow(target) != nil else { exit(2) }
    try output(candidates.sample)
}

@available(macOS 14.0, *)
private func readImage(_ target: Target, maxEdge: CGFloat, maxScale: CGFloat) async throws -> (CGImage, CGRect) {
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    guard let window = content.windows.first(where: {
        $0.windowID == target.id && $0.owningApplication?.processID == target.pid && $0.title == target.title
    }) else { exit(2) }
    let config = SCStreamConfiguration()
    let scale = min(maxScale, maxEdge / max(window.frame.width, window.frame.height, 1))
    config.width = max(1,Int(window.frame.width * scale))
    config.height = max(1,Int(window.frame.height * scale))
    config.showsCursor = false
    let image = try await SCScreenshotManager.captureImage(
        contentFilter: SCContentFilter(desktopIndependentWindow: window), configuration: config)
    guard selectedWindow(target) != nil else { exit(2) }
    return (image, window.frame)
}

@available(macOS 14.0, *)
private func capture(_ target: Target) async throws {
    let (image, _) = try await readImage(target, maxEdge: 1920, maxScale: 2)
    guard let jpeg = NSBitmapImageRep(cgImage: image).representation(using: .jpeg, properties: [.compressionFactor:0.85])
    else { exit(2) }
    FileHandle.standardOutput.write(jpeg)
}

@main
struct MeetingWindow {
    static func main() async {
        do {
            let args = CommandLine.arguments
            guard args.count >= 2 else { exit(2) }
            if args[1] == "passive" {
                try output(CGPreflightScreenCaptureAccess() ? windows() : [])
                return
            }
            if args[1] == "list" {
                if !CGPreflightScreenCaptureAccess() && !CGRequestScreenCaptureAccess() { exit(2) }
                try output(windows())
                return
            }
            guard let line = readLine() else { return }
            let target = try JSONDecoder().decode(Target.self, from:Data(line.utf8))
            if args[1] == "capture" {
                guard #available(macOS 14.0, *) else { exit(2) }
                guard let target = selectedWindow(target) else { exit(2) }
                _ = NSApplication.shared
                try await capture(target)
                return
            }
            guard args[1] == "watch" else { exit(2) }
            let borders = args.contains("--visual-speaker")
            let captions = args.contains("--caption-names")
            if borders { _ = NSApplication.shared }
            var watch = PresentationWatch()
            while readLine() != nil {
                guard let current = selectedWindow(target) else { exit(2) }
                try await observe(current, captions: captions, borders: borders, watch: &watch)
            }
        } catch { exit(2) }
    }
}
