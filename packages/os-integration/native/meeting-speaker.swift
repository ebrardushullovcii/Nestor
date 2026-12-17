import AppKit

// Only explicit name labels are considered. Do not split arbitrary caption or chat text.
private let captionID = #/^(?:live[-_ ]?|closed[-_ ]?)?captions?[-_ ]?(?:speaker|author|participant)(?:[-_ ]?(?:name|label))?$/#
private let captionLabel = #/^(?:(?:live|closed) )?captions? (?:speaker|author|from)[: ]+(.+)$/#
private let videoLabel = #/^(?:video (?:tile )?(?:of|for)|video tile|participant video)[: ]+(.+)$/#
private let videoSuffix = #/^(.+?)(?:[’']s video|, (?:video tile|camera on|video on))$/#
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
    var borderName: String?
    var mixed = false
    var activePair: [String]?
}

struct SpeakerCandidates {
    let captions: Bool
    let borders: Bool
    private(set) var sample = SpeakerSample()
    private var tiles: [String: CGRect] = [:]
    private var active = false
    private var ambiguous = false

    init(captions: Bool, borders: Bool) {
        self.captions = captions
        self.borders = borders
    }

    mutating func inspect(_ raw: String, authorID: Bool, bounds: () -> CGRect?) {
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
        let speaking = label.wholeMatch(of: directSpeech.ignoresCase()) != nil
        let ownShare = label.wholeMatch(of: #/^(?:stop (?:sharing|presenting)|you(?: are|[’']re)? (?:presenting|sharing))(?: .*)?$/#.ignoresCase()) != nil
        if ownShare { sample.labels.append("Stop sharing"); return }
        if speaking || label.wholeMatch(of: sharingLabel.ignoresCase()) != nil {
            if speaking { active = true }
            sample.labels.append(label)
            return
        }
        guard borders && !ambiguous else { return }
        let prefix = label.wholeMatch(of: videoLabel.ignoresCase())?.1
        guard let key = prefix ?? label.wholeMatch(of: videoSuffix.ignoresCase())?.1 else { return }
        let name = String(key)
        guard accepted(name), let rect = bounds(), rect.width >= 80, rect.height >= 45 else { return }
        if let known = tiles[name], known != rect { ambiguous = true }
        if tiles.count >= 25 { ambiguous = true }
        tiles[name] = rect
    }

    var needsImage: Bool {
        borders && !active && !ambiguous && !sample.mixed && sample.captionName == nil && tiles.count >= 2
    }

    // Only an outer accent on at least three sides, with a different interior,
    // counts. Multiple matches or incomplete geometry leave the speaker unknown.
    mutating func classify(_ image: CGImage, window: CGRect) {
        guard needsImage && window.width > 0 && window.height > 0 else { return }
        let width = image.width, height = image.height
        let mode = CGImageAlphaInfo.premultipliedLast.rawValue
        guard let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                  bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: mode), let bytes = ctx.data else { return }
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        let pixels = bytes.assumingMemoryBound(to: UInt8.self)
        func accent(_ x: Int, _ y: Int) -> Int {
            guard x >= 0 && y >= 0 && x < width && y < height else { return 0 }
            let i = (y * width + x) * 4
            let r = Int(pixels[i]), g = Int(pixels[i+1]), b = Int(pixels[i+2])
            if g >= 120 && g-r >= 35 && g-b >= 25 { return 1 }
            if b >= 145 && b-r >= 35 && b-g >= 15 { return 2 }
            return 0
        }
        var matches: [String] = []
        for (name, rect) in tiles {
            guard window.contains(rect) else { sample.borderName = nil; return }
            let scaleX = CGFloat(width) / window.width
            let scaleY = CGFloat(height) / window.height
            let frame = rect.offsetBy(dx: -window.minX, dy: -window.minY)
                .applying(CGAffineTransform(scaleX: scaleX, y: scaleY)).integral
            guard marked(frame, accent) else { continue }
            matches.append(name)
        }
        sample.mixed = matches.count > 1
        sample.borderName = matches.count == 1 ? matches.first : nil
        sample.activePair = matches.count == 2 ? matches : nil
    }
}

private func marked(_ rect: CGRect, _ accent: (Int, Int) -> Int) -> Bool {
    let x = Int(rect.minX), y = Int(rect.minY)
    let w = Int(rect.width), h = Int(rect.height)
    if w < 40 || h < 26 { return false }
    var edges = [0, 0, 0]
    for side in 0..<4 {
        var hits = [0, 0, 0]
        for n in 2...13 {
            func color(_ inset: Int) -> Int {
                switch side {
                case 0: return accent(x+w*n/15, y+inset)
                case 1: return accent(x+w*n/15, y+h-1-inset)
                case 2: return accent(x+inset, y+h*n/15)
                default: return accent(x+w-1-inset, y+h*n/15)
                }
            }
            let inside = color(7)
            for offset in 0...3 {
                let value = color(offset)
                if value > 0 && value != inside { hits[value] += 1; break }
            }
        }
        for color in 1...2 where hits[color] >= 9 { edges[color] += 1 }
    }
    return edges[1] >= 3 || edges[2] >= 3
}
