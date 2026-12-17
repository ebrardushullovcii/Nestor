import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const fixture = `
let title = "Zoom Meeting"
let timed = "Zoom Meeting  40-minutes"
func window(_ label: String, id: UInt32 = 3, pid: Int32 = 5, app: String? = "us.zoom.xos") -> Target {
    Target(id: id, pid: pid, title: label, appId: app)
}
let meeting = window(title)
precondition(meeting.matches(window(timed)) && window(timed).matches(meeting))
precondition(window(title, app: nil).matches(meeting))
precondition(!window(title, app: nil).matches(window(timed)))
for other in [window("Chat"), window(timed + " - Chat"), window(timed, id: 4),
              window(timed, pid: 6), window(title, app: "other"), window(timed, app: "other")] {
    precondition(!meeting.matches(other))
}
precondition(!window(title, app: "other").matches(window(timed, app: "other")))

let selected = "Nestor QA's screen, selected"
let presenter = zoomPresenter(selected, role: "AXButton")
precondition(presenter == "Nestor QA is presenting")
precondition(zoomPresenter("Zoë’s screen, selected", role: "AXButton") == "Zoë is presenting")
precondition(zoomPresenter(selected, role: "AXMenuItem") == nil)
for label in ["My screen, selected", "Alex's screen", "Alex's screen, unselected",
              "You's screen, selected", "Myself's screen, selected", "My's screen, selected",
              "Your's screen, selected", "Unknown's screen, selected"] {
    precondition(zoomPresenter(label, role: "AXButton") == nil)
}

var watch = PresentationWatch()
func read(_ samples: [String?], zoom: Bool = true) -> [String] {
    var reads = 0
    let result = watch.read(zoom: zoom) {
        var candidates = SpeakerCandidates(captions: false, borders: false)
        if let label = samples[reads] { candidates.inspect(label, authorID: false) { nil } }
        reads += 1
        return candidates
    }
    precondition(reads == samples.count)
    return result.sample.labels
}
precondition(read([nil]).isEmpty)
precondition(read([presenter]) == [presenter!])
precondition(read([nil, presenter]) == [presenter!])
precondition(read([nil, nil]).isEmpty)
precondition(read([nil]).isEmpty)
precondition(read([presenter]) == [presenter!])
precondition(read(["Stop sharing"]) == ["Stop sharing"])
precondition(read([presenter], zoom: false) == [presenter!])
precondition(read([nil], zoom: false).isEmpty)
print("ok")
`;

test.runIf(process.platform === "darwin")(
  "Zoom follows only its selected meeting and confirms lost shares without reusing a label",
  () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-zoom-"));
    const native = fileURLToPath(new URL("../native/", import.meta.url));
    try {
      const exe = path.join(dir, "zoom");
      const source = path.join(dir, "main.swift");
      writeFileSync(source, fixture);
      execFileSync("swiftc", [
        "-target",
        (process.arch === "arm64" ? "arm64" : "x86_64") + "-apple-macos13",
        path.join(native, "meeting-target.swift"),
        path.join(native, "meeting-speaker.swift"),
        source,
        "-o",
        exe,
      ]);
      expect(execFileSync(exe, { encoding: "utf8" }).trim()).toBe("ok");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  30_000,
);
