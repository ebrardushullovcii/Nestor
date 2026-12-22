import AppKit
import Carbon
import ScreenCaptureKit

private func output<T: Encodable>(_ value: T) throws {
    let data = try JSONEncoder().encode(value)
    FileHandle.standardOutput.write(data + Data([10]))
}

// Exit codes and watch errors share one list with packages/os-integration/src.
private enum Unavailable: String, Error {
    case hidden, changed, closed, permission, covered
    var code: Int32 {
        switch self {
        case .hidden: return 3
        case .changed: return 4
        case .closed: return 5
        case .permission: return 6
        case .covered: return 7
        }
    }
}

private func windows(_ id: UInt32 = 0) -> [Target] {
    // Asking for one window by id leaves out minimized ones, which would then look closed.
    let options: CGWindowListOption = id == 0 ? [.optionOnScreenOnly, .excludeDesktopElements] : [.optionAll]
    let all = CGWindowListCopyWindowInfo(options, 0) as? [[String: Any]] ?? []
    return all.compactMap { item in
        guard id == 0 || item[kCGWindowNumber as String] as? UInt32 == id,
              id != 0 || item[kCGWindowIsOnscreen as String] as? Bool == true,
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

/// Key codes and modifiers of the shortcuts macOS keeps for itself, such as
/// Spotlight and screenshots. Reading them needs no permission.
private func systemShortcuts() -> [[Int]] {
    var list: Unmanaged<CFArray>?
    guard CopySymbolicHotKeys(&list) == noErr,
          let all = list?.takeRetainedValue() as? [[String: Any]] else { return [] }
    return all.compactMap { item in
        guard item[kHISymbolicHotKeyEnabled] as? Bool == true,
              let code = item[kHISymbolicHotKeyCode] as? Int,
              let modifiers = item[kHISymbolicHotKeyModifiers] as? Int else { return nil }
        return [code, modifiers]
    }
}

/// Shortcuts another app holds for itself alone, so nobody else hears them.
/// Taking each one for an instant is the only way to ask. Apps that merely
/// share a shortcut can't be seen this way, or any other.
private func heldShortcuts(_ asked: [String]) -> [[Int]] {
    asked.compactMap { text in
        let parts = text.split(separator: ":").compactMap { UInt32($0) }
        guard parts.count == 2 else { return nil }
        var held: EventHotKeyRef?
        let result = RegisterEventHotKey(
            parts[0], parts[1], EventHotKeyID(signature: 0x4e53_5452, id: 1),
            GetEventDispatcherTarget(), OptionBits(kEventHotKeyExclusive), &held)
        if let held { UnregisterEventHotKey(held) }
        return result == OSStatus(eventHotKeyExistsErr) ? parts.map(Int.init) : nil
    }
}

private struct TakenShortcuts: Encodable {
    let system: [[Int]]
    let held: [[Int]]
}

private enum Sight { case hidden, covered, shown }

/// The list runs from front to back, so what comes before the window is over it.
private func sight(of target: Target) -> Sight {
    let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly], 0) as? [[String: Any]] ?? []
    guard let index = all.firstIndex(where: { $0[kCGWindowNumber as String] as? UInt32 == target.id })
    else { return .hidden }
    guard stopsWhenCovered(target.appId), let place = bounds(all[index]) else { return .shown }
    let front = all[..<index].filter {
        $0[kCGWindowLayer as String] as? Int == 0 && ($0[kCGWindowAlpha as String] as? Double ?? 1) >= 1
    }
    return fullyCovered(place, by: front.compactMap(bounds)) ? .covered : .shown
}

// Another Space, a full-screen app or a window in front hides it for a while.
// Say so instead of treating it as gone.
private func selectedWindow(_ target: Target) throws -> Target {
    guard let current = windows(target.id).first(where: { $0.pid == target.pid }) else { throw Unavailable.closed }
    guard target.matches(current) else { throw Unavailable.changed }
    switch sight(of: current) {
    case .hidden: throw Unavailable.hidden
    case .covered: throw Unavailable.covered
    case .shown: return current
    }
}

private func bounds(_ item: [String: Any]) -> CGRect? {
    guard let value = item[kCGWindowBounds as String] as? NSDictionary else { return nil }
    return CGRect(dictionaryRepresentation: value)
}

private func accessibilityWindow(_ target: Target, in app: AXUIElement) -> AXUIElement? {
    let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], 0) as? [[String: Any]] ?? []
    let own = all.filter {
        $0[kCGWindowOwnerPID as String] as? Int32 == target.pid && $0[kCGWindowLayer as String] as? Int == 0
    }
    guard let place = own.first(where: { $0[kCGWindowNumber as String] as? UInt32 == target.id }).flatMap(bounds)
    else { return nil }
    let list: [AXUIElement] = attribute(app, kAXWindowsAttribute) ?? []
    let frames = list.map { (title: attribute($0, kAXTitleAttribute) ?? "", bounds: frame($0)) }
    let index = matchingWindow(frames, title: target.title, bounds: place,
                               neighbours: own.filter { bounds($0) == place }.count)
    return index.map { list[$0] }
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
    guard let window = accessibilityWindow(target, in: app) else { try output(["error":"ambiguous"]); return }
    let zoom = target.appId == "us.zoom.xos"
    var candidates = watch.read(zoom: zoom) {
        autoreleasepool { scan(window, captions: captions, borders: borders, zoom: zoom) }
    }
    if candidates.needsImage, #available(macOS 14.0, *), CGPreflightScreenCaptureAccess(),
       let (image, bounds) = try? await readImage(target, maxEdge: 960, maxScale: 1) {
        autoreleasepool { candidates.classify(image, window: bounds) }
    }
    _ = try selectedWindow(target)
    try output(candidates.sample)
}

@available(macOS 14.0, *)
private func readImage(_ target: Target, maxEdge: CGFloat, maxScale: CGFloat) async throws -> (CGImage, CGRect) {
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    guard let window = content.windows.first(where: {
        $0.windowID == target.id && $0.owningApplication?.processID == target.pid
    }) else { throw Unavailable.hidden }
    let config = SCStreamConfiguration()
    let scale = min(maxScale, maxEdge / max(window.frame.width, window.frame.height, 1))
    config.width = max(1,Int(window.frame.width * scale))
    config.height = max(1,Int(window.frame.height * scale))
    config.showsCursor = false
    let image = try await SCScreenshotManager.captureImage(
        contentFilter: SCContentFilter(desktopIndependentWindow: window), configuration: config)
    // A tab can change while the image is taken. Discard it then.
    _ = try selectedWindow(target)
    return (image, window.frame)
}

private func write(_ image: CGImage) {
    guard let jpeg = NSBitmapImageRep(cgImage: image).representation(using: .jpeg, properties: [.compressionFactor:0.85])
    else { exit(2) }
    FileHandle.standardOutput.write(jpeg)
}

@available(macOS 14.0, *)
private func capture(_ target: Target) async throws {
    write(try await readImage(target, maxEdge: 1920, maxScale: 2).0)
}

private struct Shown: Encodable { let app: String? }

/// "x,y,width,height" of the display to look at, in points.
private func area(_ text: String) -> CGRect? {
    let n = text.split(separator: ",").compactMap { Double($0) }
    return n.count == 4 ? CGRect(x: n[0], y: n[1], width: n[2], height: n[3]) : nil
}

/// The window the person is looking at: the front one on `display`, or the
/// front app's when no display is given. Never one of Nestor's own.
private func lookedAt(_ display: CGRect?) -> (id: UInt32, app: String?)? {
    let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], 0) as? [[String: Any]] ?? []
    let ordinary = all.filter { item in
        guard item[kCGWindowLayer as String] as? Int == 0,
              item[kCGWindowOwnerPID as String] as? Int32 != getppid(),
              (item[kCGWindowAlpha as String] as? Double ?? 1) > 0,
              let place = bounds(item), place.width >= 120, place.height >= 80 else { return false }
        return display.map { $0.contains(CGPoint(x: place.midX, y: place.midY)) } ?? true
    }
    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let focused = display == nil ? ordinary.first { $0[kCGWindowOwnerPID as String] as? Int32 == front } : nil
    guard let item = focused ?? ordinary.first, let id = item[kCGWindowNumber as String] as? UInt32 else { return nil }
    return (id, item[kCGWindowOwnerName as String] as? String)
}

@available(macOS 14.0, *)
private func captureLookedAt(_ display: CGRect?) async throws {
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    let config = SCStreamConfiguration()
    config.showsCursor = false
    func image(_ filter: SCContentFilter, _ size: CGSize) async throws -> CGImage {
        let scale = min(2, 1920 / max(size.width, size.height, 1))
        config.width = max(1, Int(size.width * scale))
        config.height = max(1, Int(size.height * scale))
        return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
    }
    if let found = lookedAt(display), let window = content.windows.first(where: { $0.windowID == found.id }) {
        let picture = try await image(SCContentFilter(desktopIndependentWindow: window), window.frame.size)
        try output(Shown(app: found.app))
        return write(picture)
    }
    let middle = display.map { CGPoint(x: $0.midX, y: $0.midY) } ?? CGEvent(source: nil)?.location ?? .zero
    guard let screen = content.displays.first(where: { $0.frame.contains(middle) }) ?? content.displays.first
    else { throw Unavailable.hidden }
    let own = content.applications.filter { $0.processID == getppid() }
    let picture = try await image(
        SCContentFilter(display: screen, excludingApplications: own, exceptingWindows: []), screen.frame.size)
    try output(Shown(app: nil))
    write(picture)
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
                if !CGPreflightScreenCaptureAccess() && !CGRequestScreenCaptureAccess() { throw Unavailable.permission }
                try output(windows())
                return
            }
            if args[1] == "shortcuts" {
                try output(TakenShortcuts(system: systemShortcuts(), held: heldShortcuts(Array(args.dropFirst(3)))))
                return
            }
            if args[1] == "looked-at" {
                guard #available(macOS 14.0, *) else { exit(2) }
                guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess()
                else { throw Unavailable.permission }
                _ = NSApplication.shared
                try await captureLookedAt(args.count > 3 ? area(args[3]) : nil)
                return
            }
            guard let line = readLine() else { return }
            let target = try JSONDecoder().decode(Target.self, from:Data(line.utf8))
            if args[1] == "capture" {
                guard #available(macOS 14.0, *) else { exit(2) }
                guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess()
                else { throw Unavailable.permission }
                let current = try selectedWindow(target)
                _ = NSApplication.shared
                try await capture(current)
                return
            }
            guard args[1] == "watch" else { exit(2) }
            let borders = args.contains("--visual-speaker")
            let captions = args.contains("--caption-names")
            if borders { _ = NSApplication.shared }
            var watch = PresentationWatch()
            while readLine() != nil {
                do {
                    let current = try selectedWindow(target)
                    try await observe(current, captions: captions, borders: borders, watch: &watch)
                } catch let reason as Unavailable {
                    try output(["error": reason.rawValue])
                    if reason == .closed { return }
                }
            }
        } catch let reason as Unavailable { exit(reason.code) } catch { exit(2) }
    }
}
