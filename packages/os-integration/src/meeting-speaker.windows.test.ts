import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const fixture = `
using System;
using System.Drawing;
class GalleryTest {
    static System.Windows.Rect Tile(int index) {
        return new System.Windows.Rect(index * 200, 0, 200, 100);
    }
    static void Main() {
        using (var image = new Bitmap(800,100))
        using (var g = Graphics.FromImage(image))
        using (var pen = new Pen(Color.FromArgb(127,133,245),3)) {
            for (int mask=0; mask<4; mask++) {
                g.Clear(Color.FromArgb(40,40,40));
                var detector = new MeetingSpeaker(false,true);
                detector.InspectGalleryTile("Sam (Guest), Context menu is available", Tile(0));
                detector.InspectGalleryTile("Alex (External), Context menu is available", Tile(1));
                detector.InspectGalleryTile("Jo (Guest), muted, Context menu is available", Tile(2));
                detector.InspectGalleryTile("Myself video, Self, Muted, Has context menu", Tile(3));
                for (int i=0;i<4;i++) if (i>=2 || (mask & (1<<i))!=0)
                    g.DrawRectangle(pen, i*200+3,4,193,91);
                detector.Classify(image,0,0);
                Console.WriteLine(detector.Mixed ? String.Join("+", detector.ActivePair) : detector.BorderName ?? "none");
            }
            var disabled = new MeetingSpeaker(false,false);
            var duplicate = new MeetingSpeaker(false,true);
            foreach (var d in new []{disabled,duplicate}) {
                d.InspectGalleryTile("Sam (Guest), Context menu is available", Tile(0));
                d.InspectGalleryTile("Alex, Context menu is available", Tile(1));
            }
            duplicate.InspectGalleryTile("Sam (Unverified), Context menu is available", Tile(2));
            if (disabled.NeedsImage || duplicate.NeedsImage) throw new Exception();
        }
    }
}`;

test.runIf(process.platform === "win32")(
  "Teams gallery borders exclude self, muted and ambiguous tiles",
  () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-gallery-"));
    const framework = path.join(
      process.env.SystemRoot!,
      "Microsoft.NET",
      "Framework64",
      "v4.0.30319",
    );
    try {
      const exe = path.join(dir, "gallery.exe");
      const testFile = path.join(dir, "gallery.cs");
      writeFileSync(testFile, fixture);
      execFileSync(path.join(framework, "csc.exe"), [
        "/nologo",
        "/codepage:65001",
        "/reference:System.Drawing.dll",
        "/reference:" + path.join(framework, "WPF", "WindowsBase.dll"),
        "/out:" + exe,
        fileURLToPath(
          new URL("../native/windows/MeetingSpeaker.cs", import.meta.url),
        ),
        testFile,
      ]);
      expect(
        execFileSync(exe, { encoding: "utf8" })
          .trim()
          .split(/\r?\n/),
      ).toEqual(["none", "Sam", "Alex", "Sam+Alex"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
