import CoreGraphics

/// Browsers built on Chromium stop drawing a window nothing shows of. macOS
/// then still hands out its last picture, with nothing to tell it is old.
func stopsWhenCovered(_ appId: String?) -> Bool {
    guard let appId else { return false }
    return ["com.google.Chrome", "org.chromium.Chromium", "com.microsoft.edgemac", "com.brave.Browser",
            "company.thebrowser.Browser", "com.vivaldi.Vivaldi", "com.operasoftware.Opera"]
        .contains { appId == $0 || appId.hasPrefix($0 + ".") }
}

/// Whether the windows in front leave nothing of `window` to see. Its rounded
/// corners don't count: an equally large window in front still hides it.
func fullyCovered(_ window: CGRect, by front: [CGRect]) -> Bool {
    let corner: CGFloat = 12
    guard window.width > corner * 2, window.height > corner * 2 else { return false }
    var open = [window.insetBy(dx: corner, dy: corner)]
    for cover in front {
        open = open.flatMap { left($0, after: cover) }
        if open.isEmpty { return true }
    }
    return false
}

/// What remains of `area` beside `cover`, as up to four parts.
private func left(_ area: CGRect, after cover: CGRect) -> [CGRect] {
    let hit = area.intersection(cover)
    guard !hit.isNull, hit.width > 0, hit.height > 0 else { return [area] }
    return [
        CGRect(x: area.minX, y: area.minY, width: area.width, height: hit.minY - area.minY),
        CGRect(x: area.minX, y: hit.maxY, width: area.width, height: area.maxY - hit.maxY),
        CGRect(x: area.minX, y: hit.minY, width: hit.minX - area.minX, height: hit.height),
        CGRect(x: hit.maxX, y: hit.minY, width: area.maxX - hit.maxX, height: hit.height),
    ].filter { $0.width > 0 && $0.height > 0 }
}
