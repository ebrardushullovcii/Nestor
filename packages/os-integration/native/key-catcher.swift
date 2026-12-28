import AppKit
import Carbon
import CoreGraphics

// Typing to Nestor without leaving the meeting. With Accessibility allowed,
// one helper guards shortcuts for a call. Without shortcuts it runs only for
// typing. Stdin lines "type" and "guard" switch it. Nestor's own shortcuts (args) are caught all call, press and release,
// before any app with the same shortcut gets them, and named on stdout. While
// typing, other keys are caught too and go out on stdout, one JSON line each:
// the letters they type, or the key that edits and its modifiers. Modifier keys and Command+Tab still reach the system;
// after "hide" (until "show") the app in front misses the modifiers that were for Nestor (HeldModifiers). A click, another
// app in front, Escape, Enter or the typing shortcut end typing here at once, and so
// does Secure Event Input (a password field somewhere), which keys would go to
// instead. A key whose press was kept has its release and repeats kept too.
// When stdin closes it stops catching and ends once no kept key is still down.
// args: Nestor's pid, "type" or "guard", the shortcuts as "keycode:modifiers"
// (1 Option, 2 Shift, 4 Control, 8 Command), the typing shortcut.

private func say(_ line: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: line) else { return }
    FileHandle.standardOutput.write(data + Data("\n".utf8))
}

/** Backspace, Delete, Home, End, Page Up, Page Down and the arrows, as Windows numbers them: Nestor knows keys by that. */
private let EDITING: [Int64: Int] = [
    51: 8, 117: 46, 115: 36, 119: 35, 116: 33, 121: 34, 123: 37, 124: 39, 125: 40, 126: 38,
]
private let args = CommandLine.arguments
private let shortcuts = Set((args.count > 3 ? args[3] : "").split(separator: ",").map(String.init))
private let toggle = args.count > 4 ? args[4] : ""

/** Key codes whose press was kept, so their repeats and release are kept too. */
private var held = Set<Int64>()
/** Kept presses that were Nestor's shortcuts: their repeats count once. */
private var shortcutsDown = Set<Int64>()
/** First the HID level, ahead of apps that keep keys there (Raycast); then the
 * session level, where keys typed by software (Hex) come in. */
private var taps: [CFMachPort] = []
/** Keys the HID tap let through, which the session tap sees again and leaves be. */
private var passed: [UInt64] = []
private var typing = false
private var secureTimer: Timer?
private var stopping = false
/** What the app in front doesn't get of the modifiers, and the tap for it: the last one, and only on when needed. */
private let modifiersBack = HeldModifiers(
    Set((shortcuts.union([toggle])).compactMap { $0.split(separator: ":").last.flatMap { Int($0) } }).map(flags))
private var lastTap: CFMachPort?
/** An accent waiting for the letter it goes on. */
private var deadState: UInt32 = 0

private func setTyping(_ on: Bool, _ why: String? = nil) {
    if typing == on { return }
    typing = on
    modifiersBack.typing = on
    deadState = 0
    secureTimer?.invalidate()
    secureTimer = on ? Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { _ in secureCheck() } : nil
    if let why { say([why: true]) }
}

private func modifiers(_ flags: CGEventFlags) -> Int {
    var mods = 0
    if flags.contains(.maskAlternate) { mods |= 1 }
    if flags.contains(.maskShift) { mods |= 2 }
    if flags.contains(.maskControl) { mods |= 4 }
    if flags.contains(.maskCommand) { mods |= 8 }
    return mods
}

private func flags(_ mods: Int) -> CGEventFlags {
    var flags: CGEventFlags = []
    if mods & 1 != 0 { flags.insert(.maskAlternate) }
    if mods & 2 != 0 { flags.insert(.maskShift) }
    if mods & 4 != 0 { flags.insert(.maskControl) }
    if mods & 8 != 0 { flags.insert(.maskCommand) }
    return flags
}

private func id(_ code: Int64, _ flags: CGEventFlags) -> String { "\(code):\(modifiers(flags))" }

/** The keyboard layout's letters for a key. `dead`: the accent before it, and after it. */
private func layoutLetters(_ code: Int64, _ mods: UInt32, _ dead: inout UInt32) -> String? {
    guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
          let raw = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData)
    else { return nil }
    let data = Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue() as Data
    var length = 0
    var chars = [UniChar](repeating: 0, count: 8)
    let status = data.withUnsafeBytes { buffer -> OSStatus in
        guard let layout = buffer.bindMemory(to: UCKeyboardLayout.self).baseAddress else { return -1 }
        return UCKeyTranslate(
            layout, UInt16(code), UInt16(kUCKeyActionDown), mods, UInt32(LMGetKbdType()), 0,
            &dead, 8, &length, &chars)
    }
    return status == noErr ? String(utf16CodeUnits: chars, count: length) : nil
}

/** Not a control character, nor what stands for a key like F1. */
private func typed(_ text: String) -> Bool {
    text.unicodeScalars.allSatisfy { $0.value >= 32 && $0.value != 127 && !(0xF700...0xF7FF).contains($0.value) }
}

/** What a key types, accents put on as an app's text field does. */
private func letters(_ event: CGEvent, _ code: Int64) -> String {
    // The event's own string can still follow a Shift or Control let go just before; this doesn't.
    let given = NSEvent(cgEvent: event)?.characters ?? ""
    let waiting = deadState != 0
    var mods: UInt32 = 0
    if event.flags.contains(.maskShift) { mods |= UInt32(shiftKey >> 8) }
    if event.flags.contains(.maskAlphaShift) { mods |= UInt32(alphaLock >> 8) }
    if event.flags.contains(.maskAlternate) { mods |= UInt32(optionKey >> 8) }
    let made = layoutLetters(code, mods, &deadState)
    // Characters typed by software or an input method come with the event itself.
    let text = (made == nil || (!waiting && !given.isEmpty && made != given && typed(given))) ? given : made!
    return typed(text) ? text : ""
}

/** A key that moves or deletes, or a letter with Command or Control, by the letter the layout gives it under Command. */
private func editing(_ code: Int64, _ flags: CGEventFlags) -> Int? {
    if let key = EDITING[code] { return key }
    guard flags.contains(.maskCommand) || flags.contains(.maskControl) else { return nil }
    var none: UInt32 = 0
    let letter = layoutLetters(code, UInt32(cmdKey >> 8), &none)?.uppercased().unicodeScalars.first
    return letter.flatMap { ("A"..."Z").contains($0) ? Int($0.value) : nil }
}

private func keyDown(_ event: CGEvent, _ code: Int64) -> Unmanaged<CGEvent>? {
    let flags = event.flags
    let again = held.contains(code)
    if again && (shortcutsDown.contains(code) || !typing) { return nil }
    if stopping { return Unmanaged.passUnretained(event) }
    let shortcut = id(code, flags)
    // One of Nestor's: another app with the same shortcut never sees it. Nestor is told here.
    if shortcuts.contains(shortcut) || shortcut == toggle {
        held.insert(code)
        shortcutsDown.insert(code)
        say(["shortcut": shortcut])
        if shortcut == toggle {
            // Switches here at once; Nestor follows.
            setTyping(!typing)
            say(["typing": typing])
        }
        return nil
    }
    if !typing { return Unmanaged.passUnretained(event) }
    // Command+Tab and Command+Space are the system's. Another app comes to the front after
    // the first; a launcher doesn't, and the next keys are for it.
    if flags.contains(.maskCommand) && (code == 48 || code == 49) {
        if code == 49 { setTyping(false, "left") }
        modifiersBack.leaveCommand()
        return Unmanaged.passUnretained(event)
    }
    held.insert(code)
    if code == 53 { return nil }
    if (code == 36 || code == 76) && flags.contains(.maskShift) {
        say(["text": "\n"])
    } else if code == 36 || code == 76 {
        // Enter sends and stops typing here at once: the next keys are the meeting's.
        setTyping(false)
        say(["key": "enter"])
    } else if let key = editing(code, flags) {
        deadState = 0
        say(["edit": ["code": key, "modifiers": modifiers(flags)]])
    } else if !flags.contains(.maskCommand) && !flags.contains(.maskControl) {
        let text = letters(event, code)
        if !text.isEmpty { say(["text": text]) }
    }
    return nil
}

private func disabled(_ type: CGEventType) -> Bool {
    guard type == .tapDisabledByTimeout || type == .tapDisabledByUserInput else { return false }
    // Keys may have reached an app meanwhile: typing stops and says so.
    for tap in taps where !CGEvent.tapIsEnabled(tap: tap) { CGEvent.tapEnable(tap: tap, enable: true) }
    setTyping(false, "lost")
    return true
}

private let hidCallback: CGEventTapCallBack = { _, type, event, _ in
    if disabled(type) { return Unmanaged.passUnretained(event) }
    let result = handle(type, event)
    if result != nil && (type == .keyDown || type == .keyUp) {
        passed.append(event.timestamp)
        if passed.count > 64 { passed.removeFirst() }
    }
    return result
}

private let sessionCallback: CGEventTapCallBack = { _, type, event, _ in
    if disabled(type) { return Unmanaged.passUnretained(event) }
    if let seen = passed.firstIndex(of: event.timestamp) {
        passed.remove(at: seen)
        return Unmanaged.passUnretained(event)
    }
    return handle(type, event)
}

private let lastCallback: CGEventTapCallBack = { proxy, type, event, _ in
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        modifiersBack.forget()
        followHiding()
        return Unmanaged.passUnretained(event)
    }
    let result = modifiersBack.pass(proxy, type, event)
    if !modifiersBack.on && modifiersBack.isEmpty { followHiding() }
    endIfDone()
    return result.map { Unmanaged.passUnretained($0) }
}

private func followHiding() {
    guard let lastTap else { return }
    let needed = modifiersBack.on || !modifiersBack.isEmpty
    // Disabling even an already disabled tap sends another disabled callback.
    guard CGEvent.tapIsEnabled(tap: lastTap) != needed else { return }
    CGEvent.tapEnable(tap: lastTap, enable: needed)
}

/** Once the last release is kept: exiting in the tap would let it through. */
private func endIfDone() {
    if stopping && held.isEmpty && modifiersBack.isEmpty { DispatchQueue.main.async { exit(0) } }
}

private func handle(_ type: CGEventType, _ event: CGEvent) -> Unmanaged<CGEvent>? {
    if type == .flagsChanged {
        modifiersBack.pressed(event.flags)
        return Unmanaged.passUnretained(event)
    }
    if type == .leftMouseDown || type == .rightMouseDown || type == .otherMouseDown {
        setTyping(false, "left")
        return Unmanaged.passUnretained(event)
    }
    let code = event.getIntegerValueField(.keyboardEventKeycode)
    if type == .keyUp {
        guard held.remove(code) != nil else { return Unmanaged.passUnretained(event) }
        shortcutsDown.remove(code)
        // On the release, so that is kept from the meeting too; typing stops here at once.
        if code == 53 && typing {
            setTyping(false)
            say(["key": "escape"])
        }
        endIfDone()
        return nil
    }
    guard type == .keyDown else { return Unmanaged.passUnretained(event) }
    let result = keyDown(event, code)
    if result == nil { modifiersBack.use() }
    return result
}

/** Keys go to a password field instead while any app holds Secure Event Input. */
private func secureCheck() {
    if typing && IsSecureEventInputEnabled() { setTyping(false, "lost") }
}

private func readStdin() {
    Thread.detachNewThread {
        while let line = readLine() {
            if line == "hide" || line == "show" {
                DispatchQueue.main.async {
                    modifiersBack.on = line == "hide"
                    followHiding()
                }
                continue
            }
            guard line == "type" || line == "guard" else { continue }
            DispatchQueue.main.async {
                setTyping(line == "type")
                say(["typing": typing])
                secureCheck()
            }
        }
        finish()
    }
}

/**
 * Stops catching new keys, and ends once every key it kept is let go, so no
 * release or repeat of one reaches an app; at most after 30 seconds.
 */
private func finish() {
    DispatchQueue.main.async {
        stopping = true
        modifiersBack.on = false
        setTyping(false)
        if held.isEmpty && modifiersBack.isEmpty { exit(0) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) { exit(0) }
    }
}

@main
struct KeyCatcher {
    static func main() {
        let mask = { (kinds: [CGEventType]) in CGEventMask(kinds.reduce(0) { $0 | (1 << $1.rawValue) }) }
        let keys: [CGEventType] = [.keyDown, .keyUp]
        for (place, kinds, callback) in [
            (CGEventTapLocation.cghidEventTap, keys + [.flagsChanged, .leftMouseDown, .rightMouseDown, .otherMouseDown], hidCallback),
            (CGEventTapLocation.cgSessionEventTap, keys, sessionCallback),
        ] {
            guard let made = CGEvent.tapCreate(
                tap: place, place: .headInsertEventTap, options: .defaultTap,
                eventsOfInterest: mask(kinds), callback: callback, userInfo: nil)
            else {
                FileHandle.standardError.write(Data("Allow Nestor under Privacy & Security → Accessibility.".utf8))
                exit(77)
            }
            taps.append(made)
            CFRunLoopAddSource(CFRunLoopGetCurrent(), CFMachPortCreateRunLoopSource(nil, made, 0), .commonModes)
            CGEvent.tapEnable(tap: made, enable: true)
        }
        // Without it the shortcuts work as before, and only the modifiers show.
        lastTap = CGEvent.tapCreate(
            tap: .cgAnnotatedSessionEventTap, place: .tailAppendEventTap, options: .defaultTap,
            eventsOfInterest: mask([
                .flagsChanged, .keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel,
                .leftMouseUp, .rightMouseUp, .otherMouseUp,
                .mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged,
            ]), callback: lastCallback, userInfo: nil)
        if let lastTap {
            CFRunLoopAddSource(CFRunLoopGetCurrent(), CFMachPortCreateRunLoopSource(nil, lastTap, 0), .commonModes)
            followHiding()
        }
        NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: nil
        ) { _ in setTyping(false, "left") }
        if args.count > 2 && args[2] == "type" { setTyping(true) }
        // Ends with Nestor, also when stdin isn't closed.
        let parent = args.count > 1 ? Int32(args[1]) ?? 0 : 0
        let watch = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit, queue: .main)
        watch.setEventHandler { finish() }
        if parent > 0 { watch.resume() }
        secureCheck()
        say(typing ? ["ready": true, "typing": true] : ["ready": true])
        readStdin()
        CFRunLoopRun()
    }
}
