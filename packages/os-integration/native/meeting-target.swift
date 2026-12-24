import CoreGraphics
import Foundation

/// Drop what a browser adds around a page title: status symbols such as the
/// speaker icon, an unread count and the "- Google Chrome - Profile" suffix.
func meetingTitle(_ raw: String) -> String {
    let kept = raw.unicodeScalars.filter {
        ![.otherSymbol, .format, .control].contains($0.properties.generalCategory) && $0.value != 0xFE0F
    }
    let browser = #/\s[-–—]\s(?:Google Chrome|Chromium|Microsoft\s?Edge|Brave|Arc|Vivaldi|Opera|Mozilla Firefox|Firefox|Safari)\b.*$/#
    return String(String.UnicodeScalarView(kept))
        .replacing(#/^\s*\(\d+\)\s*/#, with: "")
        .replacing(#/\s+/#, with: " ")
        .replacing(browser, with: "")
        .trimmingCharacters(in: .whitespaces)
}

/// The same meeting under a changed title, never just another tab in the
/// same browser window. Browsers insert notes after the page title, as in
/// "Meet - code - Camera and microphone recording".
func sameMeeting(_ first: String, _ second: String) -> Bool {
    let a = meetingTitle(first), b = meetingTitle(second)
    let code = #/\b[a-z]{3}-[a-z]{4}-[a-z]{3}\b/#
    let codes = [a, b].map { $0.firstMatch(of: code).map { String($0.0) } }
    if codes[0] != nil || codes[1] != nil { return codes[0] == codes[1] }
    if a == b { return !a.isEmpty }
    let (short, long) = a.count < b.count ? (a, b) : (b, a)
    guard short.count >= 4, long.hasPrefix(short) else { return false }
    return long.dropFirst(short.count).prefixMatch(of: #/\s[-–—|]\s/#) != nil
}

struct Target: Codable {
    let id: UInt32
    let pid: Int32
    let title: String
    var appId: String?
    var appName: String?
    /// Listed for its title only: minimized, or on another desktop.
    var hidden: Bool?

    // Zoom adds a time limit when a guest joins and removes it when they leave.
    // Other changes must still name the same meeting, so the selection cannot
    // follow a window into another view.
    func matches(_ current: Target) -> Bool {
        guard id == current.id, pid == current.pid,
              appId == nil || appId == current.appId else { return false }
        if title == current.title || sameMeeting(title, current.title) { return true }
        let meeting = #/^Zoom Meeting(?: Info)?(?:\s+\d+-minutes)?$/#
        return appId == "us.zoom.xos" &&
            title.wholeMatch(of: meeting) != nil &&
            current.title.wholeMatch(of: meeting) != nil
    }
}

/// Which accessibility window is the selected one. Position identifies a window
/// better than its title, which the two system APIs report differently. Two
/// possible answers mean none: never read a window nobody chose.
func matchingWindow(_ frames: [(title: String, bounds: CGRect?)], title: String, bounds: CGRect,
                    neighbours: Int) -> Int? {
    func only(_ test: (Int) -> Bool) -> Int? {
        let found = frames.indices.filter(test)
        return found.count == 1 ? found[0] : nil
    }
    func placed(_ index: Int) -> Bool {
        guard let other = frames[index].bounds else { return false }
        return abs(other.minX - bounds.minX) <= 2 && abs(other.minY - bounds.minY) <= 2 &&
            abs(other.width - bounds.width) <= 2 && abs(other.height - bounds.height) <= 2
    }
    if let index = only({ placed($0) && sameMeeting(frames[$0].title, title) }) { return index }
    if let index = only({ frames[$0].title == title || sameMeeting(frames[$0].title, title) }) { return index }
    // Titles can disagree entirely. One window of this app in this exact place
    // on both lists is still the same window.
    return neighbours == 1 ? only(placed) : nil
}
