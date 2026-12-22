import AppKit

// Only explicit name labels are considered. Do not split arbitrary caption or chat text.
private let captionID = #/^(?:live[-_ ]?|closed[-_ ]?)?captions?[-_ ]?(?:speaker|author|participant)(?:[-_ ]?(?:name|label))?$/#
private let captionLabel = #/^(?:(?:live|closed) )?captions? (?:speaker|author|from)[: ]+(.+)$/#
private let sharingLabel = #/^(?:(?:(?:you(?:[’']re| are) )?(?:viewing|watching) .+?[’']s (?:shared )?screen)|.+? is (?:now )?(?:presenting|sharing (?:their |the |a )?(?:screen|window|presentation|content))|.+? \(presenting\)|shared (?:screen|content) (?:from|by) .+?)[.!]?$/#
private let directSpeech = #/^(?:(?:active speaker|speaking|talking)\s*[:：]\s*.+|.+?(?: is |, |, currently | \()(?:(?:currently )?speaking|talking)\)?[.]?)$/#
private let validName = #/^[\p{L}\p{M}][\p{L}\p{M}\p{N} .’'_-]{0,69}$/#
private let unknownName = #/\b(?:you|me|muted|not|nobody|someone|no one|participants?|unknown|everyone|speaker|unidentified|stop|start)\b/#

private func accepted(_ text: String) -> Bool {
    text.wholeMatch(of: validName) != nil &&
    text.firstMatch(of: unknownName.ignoresCase()) == nil
}

// Zoom exposes the selected share as a button, alongside other screen
// choices. Never infer presentation from a participant, menu or idle tab.
func zoomPresenter(_ label: String, role: String) -> String? {
    guard role == "AXButton",
          let match = label.wholeMatch(of: #/^(.+?)[’']s screen, selected$/#.ignoresCase()) else { return nil }
    let name = String(match.1)
    guard accepted(name), !["my", "your", "myself"].contains(name.lowercased()) else { return nil }
    return name + " is presenting"
}

// Zoom can briefly remove the selected button while updating the share.
// Confirm a disappearance once, without carrying forward a stale label.
struct PresentationWatch {
    private var wasPresenting = false

    mutating func read(zoom: Bool, scan: () -> SpeakerCandidates) -> SpeakerCandidates {
        var current = scan()
        if zoom && wasPresenting && current.sample.labels.isEmpty {
            current = scan()
        }
        wasPresenting = zoom && current.sample.labels.contains { $0.hasSuffix(" is presenting") }
        return current
    }
}

func captionAuthorID(_ id: String) -> Bool {
    id.wholeMatch(of: captionID.ignoresCase()) != nil
}

struct SpeakerSample: Encodable {
    var labels: [String] = []
    var captionName: String?
    var mixed = false
}

struct SpeakerCandidates {
    let captions: Bool
    private(set) var sample = SpeakerSample()

    init(captions: Bool) { self.captions = captions }

    mutating func inspect(_ raw: String, authorID: Bool) {
        let label = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !label.isEmpty && label.count <= 180 else { return }
        let author = label.wholeMatch(of: captionLabel.ignoresCase())
        if authorID || author != nil {
            guard captions else { return }
            let name = author.map { String($0.1) } ?? label
            if !accepted(name) || (sample.captionName != nil && sample.captionName != name) {
                sample.mixed = true
                sample.captionName = nil
            } else if !sample.mixed {
                sample.captionName = name
            }
            return
        }
        let ownShare = label.wholeMatch(of: #/^(?:stop (?:sharing|presenting)|you(?: are|[’']re)? (?:presenting|sharing))(?: .*)?$/#.ignoresCase()) != nil
        if ownShare { sample.labels.append("Stop sharing"); return }
        if label.wholeMatch(of: directSpeech.ignoresCase()) != nil ||
            label.wholeMatch(of: sharingLabel.ignoresCase()) != nil {
            sample.labels.append(label)
        }
    }
}
