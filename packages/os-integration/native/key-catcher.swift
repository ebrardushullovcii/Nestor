import AppKit
import CoreGraphics

// Typing to Nestor without leaving the meeting: keys are caught before any app
// gets them, and their letters go out on stdout, one JSON line each.
// Modifier keys, and keys pressed with Option and Shift together (Nestor's
// shortcuts), still reach the system. Everything else is kept from every app.
// A click or another app coming to the front ends that at once, since the
// person is working elsewhere then. It stops when stdin closes, so it never
// outlives Nestor.

private func say(_ line: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: line) else { return }
    FileHandle.standardOutput.write(data + Data("\n".utf8))
}

private let NAMED: [Int64: String] = [
    51: "backspace", 117: "delete", 36: "enter", 76: "enter", 53: "escape",
]

/** Key codes whose press was kept, so their release is kept too. */
private var held = Set<Int64>()
private var tap: CFMachPort?
/** The person is working elsewhere: every key goes where it is meant again. */
private var left = false

private func leave() {
    if left { return }
    left = true
    say(["left": true])
}

private func shortcut(_ flags: CGEventFlags) -> Bool {
    flags.contains(.maskAlternate) && flags.contains(.maskShift) &&
        !flags.contains(.maskCommand) && !flags.contains(.maskControl)
}

private func letters(_ event: CGEvent) -> String {
    var length = 0
    var chars = [UniChar](repeating: 0, count: 8)
    event.keyboardGetUnicodeString(maxStringLength: 8, actualStringLength: &length, unicodeString: &chars)
    let text = String(utf16CodeUnits: chars, count: length)
    return text.unicodeScalars.allSatisfy { $0.value >= 32 && $0.value != 127 } ? text : ""
}

private let callback: CGEventTapCallBack = { _, type, event, _ in
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        // Keys may have reached an app meanwhile: Nestor stops typing.
        if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
        say(["lost": true])
        return Unmanaged.passUnretained(event)
    }
    if type == .flagsChanged { return Unmanaged.passUnretained(event) }
    if type == .leftMouseDown || type == .rightMouseDown || type == .otherMouseDown {
        leave()
        return Unmanaged.passUnretained(event)
    }
    let code = event.getIntegerValueField(.keyboardEventKeycode)
    if type == .keyUp {
        guard held.remove(code) != nil else { return Unmanaged.passUnretained(event) }
        // On the release, so that is kept from the meeting too before typing stops.
        if code == 53 { say(["key": "escape"]) }
        return nil
    }
    guard type == .keyDown, !left else { return Unmanaged.passUnretained(event) }
    let flags = event.flags
    if shortcut(flags) { return Unmanaged.passUnretained(event) }
    held.insert(code)
    if code == 53 { return nil }
    if code == 51 && flags.contains(.maskAlternate) {
        say(["key": "word"])
    } else if code == 9 && flags.contains(.maskCommand) {
        say(["key": "paste"])
    } else if let name = NAMED[code] {
        say(["key": name])
    } else if !flags.contains(.maskCommand) && !flags.contains(.maskControl) {
        let text = letters(event)
        if !text.isEmpty { say(["text": text]) }
    }
    return nil
}

@main
struct KeyCatcher {
    static func main() {
        let mask = (1 << CGEventType.keyDown.rawValue) | (1 << CGEventType.keyUp.rawValue) |
            (1 << CGEventType.flagsChanged.rawValue) | (1 << CGEventType.leftMouseDown.rawValue) |
            (1 << CGEventType.rightMouseDown.rawValue) | (1 << CGEventType.otherMouseDown.rawValue)
        guard let made = CGEvent.tapCreate(
            tap: .cgSessionEventTap, place: .headInsertEventTap, options: .defaultTap,
            eventsOfInterest: CGEventMask(mask), callback: callback, userInfo: nil)
        else {
            FileHandle.standardError.write(Data("Allow Nestor under Privacy & Security → Accessibility.".utf8))
            exit(77)
        }
        tap = made
        let source = CFMachPortCreateRunLoopSource(nil, made, 0)
        CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .commonModes)
        CGEvent.tapEnable(tap: made, enable: true)
        Thread.detachNewThread {
            _ = FileHandle.standardInput.readDataToEndOfFile()
            exit(0)
        }
        NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: nil
        ) { _ in leave() }
        say(["ready": true])
        CFRunLoopRun()
    }
}
