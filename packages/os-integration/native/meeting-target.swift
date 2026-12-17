import Foundation

struct Target: Codable {
    let id: UInt32
    let pid: Int32
    let title: String
    var appId: String?
    var appName: String?

    // Zoom adds a time limit when a guest joins and removes it when they leave.
    // No other title changes can follow the selection into another view.
    func matches(_ current: Target) -> Bool {
        guard id == current.id, pid == current.pid,
              appId == nil || appId == current.appId else { return false }
        if title == current.title { return true }
        let meeting = #/^Zoom Meeting(?:\s+\d+-minutes)?$/#
        return appId == "us.zoom.xos" &&
            title.wholeMatch(of: meeting) != nil &&
            current.title.wholeMatch(of: meeting) != nil
    }
}
