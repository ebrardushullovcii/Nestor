import CoreGraphics

/**
 * In stealth the app in front misses the modifiers of Nestor's shortcuts too.
 * One is held back until it is clear what it is for: with a shortcut of
 * Nestor's, or while typing to Nestor, the app never hears of it; before
 * anything else it gets it first, as it was pressed. Only the app in front:
 * this tap is the last one, so the system and tools that listen for a held
 * Option (Hex) know at once.
 */
final class HeldModifiers {
    /** Key code: its flag, and its bit for this key of the two (IOLLEvent.h). */
    private static let KEYS: [Int64: (CGEventFlags, UInt64)] = [
        58: (.maskAlternate, 0x20), 61: (.maskAlternate, 0x40), 56: (.maskShift, 0x2), 60: (.maskShift, 0x4),
        59: (.maskControl, 0x1), 62: (.maskControl, 0x2000), 55: (.maskCommand, 0x8), 54: (.maskCommand, 0x10),
    ]
    private static let SIDES: UInt64 = KEYS.values.reduce(0) { $0 | $1.1 }
    /** Switched by Nestor. What is held back already stays so until it is let go. */
    var on = false
    /** While typing every modifier is Nestor's. */
    var typing = false
    /** The sets of modifiers Nestor's shortcuts are pressed with. */
    private let sets: [CGEventFlags]
    /** Held back and still down, in the order pressed. */
    private var back: [(code: Int64, event: CGEvent)] = []
    /** The modifiers down now were for Nestor. */
    private var used = false
    private var anyDown = false

    init(_ sets: [CGEventFlags]) { self.sets = sets }

    var isEmpty: Bool { back.isEmpty }

    /** From the first tap, before anything else: the keys down belong together until all are let go. */
    func pressed(_ flags: CGEventFlags) {
        let down = !HeldModifiers.held(flags).isEmpty
        if down && !anyDown { used = false }
        anyDown = down
    }

    /** A key pressed with them was kept: they were for Nestor. */
    func use() { used = true }

    func forget() { back = [] }

    /** Command+Tab is the system's, which has to hear of its release. */
    func leaveCommand() { back.removeAll { $0.code == 54 || $0.code == 55 } }

    private static func held(_ flags: CGEventFlags) -> CGEventFlags {
        flags.intersection([.maskAlternate, .maskShift, .maskControl, .maskCommand])
    }

    /** Shift alone is for capitals. Others are held back while a shortcut can still follow. */
    private func wanted(_ flags: CGEventFlags) -> Bool {
        guard on else { return false }
        if typing { return true }
        let held = HeldModifiers.held(flags)
        return held != .maskShift && sets.contains { $0.isSuperset(of: held) }
    }

    /** Which of the eight keys are down. Keys pressed by software don't say which side: the left one then. */
    private static func sides(_ flags: CGEventFlags) -> UInt64 {
        var sides = flags.rawValue & SIDES
        for code in [58, 56, 59, 55] as [Int64] {
            let (flag, left) = KEYS[code]!
            let both = KEYS.values.reduce(0) { $1.0 == flag ? $0 | $1.1 : $0 }
            if flags.contains(flag) && sides & both == 0 { sides |= left }
        }
        return sides
    }

    /** Without those the app doesn't know of. */
    private func cleaned(_ flags: CGEventFlags) -> CGEventFlags {
        var sides = HeldModifiers.sides(flags)
        for (code, _) in back { sides &= ~HeldModifiers.KEYS[code]!.1 }
        return HeldModifiers.with(sides, flags)
    }

    private static func with(_ sides: UInt64, _ flags: CGEventFlags) -> CGEventFlags {
        var made = CGEventFlags(rawValue: flags.rawValue & ~SIDES)
        made.subtract([.maskAlternate, .maskShift, .maskControl, .maskCommand])
        for (flag, side) in KEYS.values where sides & side != 0 { made.formUnion([flag, CGEventFlags(rawValue: side)]) }
        return made
    }

    /** The app gets them now, before what comes next. */
    private func give(_ proxy: CGEventTapProxy, _ now: CGEventFlags) {
        var sides = HeldModifiers.sides(cleaned(now))
        for (code, event) in back {
            sides |= HeldModifiers.KEYS[code]!.1
            event.flags = HeldModifiers.with(sides, event.flags)
            event.tapPostEvent(proxy)
        }
        back = []
    }

    private func modifier(_ proxy: CGEventTapProxy, _ event: CGEvent) -> CGEvent? {
        let code = event.getIntegerValueField(.keyboardEventKeycode)
        guard let (_, side) = HeldModifiers.KEYS[code] else { return other(event) }
        let flags = event.flags
        let down = HeldModifiers.sides(flags)
        if down & side != 0 {
            if wanted(flags), let copy = event.copy() {
                back.append((code, copy))
                return nil
            }
            if !used { give(proxy, HeldModifiers.with(down & ~side, flags)) }
            return other(event)
        }
        guard let at = back.firstIndex(where: { $0.code == code }) else { return other(event) }
        if used || typing {
            back.remove(at: at)
            return nil
        }
        // Pressed and let go for nothing of Nestor's: the app gets both.
        give(proxy, flags)
        return event
    }

    private func other(_ event: CGEvent) -> CGEvent {
        if !back.isEmpty { event.flags = cleaned(event.flags) }
        return event
    }

    /** What the app in front gets of an event: nil for none of it. */
    func pass(_ proxy: CGEventTapProxy, _ type: CGEventType, _ event: CGEvent) -> CGEvent? {
        if type == .flagsChanged { return modifier(proxy, event) }
        if back.isEmpty { return event }
        switch type {
        case .keyDown: give(proxy, event.flags)
        case .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel: if !used { give(proxy, event.flags) }
        default: break
        }
        return other(event)
    }
}
