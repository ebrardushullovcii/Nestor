using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Linq;
using System.Web.Script.Serialization;
using System.Windows.Automation;

class MeetingWindow {
    public class Target {
        public long id { get; set; }
        public uint pid { get; set; }
        public string title { get; set; }
        public string appId { get; set; }
        public string appName { get; set; }
        /// Stays above other windows, like a meeting's picture-in-picture.
        public bool floating { get; set; }
    }
    // Exit codes and watch errors share one list with packages/os-integration/src.
    class Unavailable : Exception {
        public readonly int Code;
        public Unavailable(int code) : base(code == 3 ? "hidden" : code == 4 ? "changed" : "closed") { Code = code; }
    }
    delegate bool Visitor(IntPtr window, IntPtr data);
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern bool EnumWindows(Visitor visit, IntPtr data);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect bounds);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetLastActivePopup(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static Target Read(IntPtr window) {
        if (!IsWindowVisible(window) || IsIconic(window)) return null;
        uint pid;
        GetWindowThreadProcessId(window, out pid);
        var title = new StringBuilder(513);
        int size = GetWindowText(window, title, title.Capacity);
        if (size == 0 || size >= 512) return null;
        return new Target {
            id = window.ToInt64(), pid = pid, title = title.ToString(),
            floating = (GetWindowLong(window, -20) & 0x8) != 0 // WS_EX_TOPMOST
        };
    }
    // What Alt+Tab offers: no suspended apps or windows on other virtual desktops
    // (both cloaked), tool windows, shell surfaces or windows owned by another.
    static bool Switchable(IntPtr window) {
        int cloaked;
        if (DwmGetWindowAttribute(window, 14, out cloaked, 4) == 0 && cloaked != 0) return false;
        if (window == GetShellWindow()) return false;
        int style = GetWindowLong(window, -20);
        if ((style & 0x40000) != 0) return true; // WS_EX_APPWINDOW
        if ((style & (0x80 | 0x08000000)) != 0) return false; // WS_EX_TOOLWINDOW, WS_EX_NOACTIVATE
        var walk = GetAncestor(window, 3); // GA_ROOTOWNER
        while (true) {
            var next = GetLastActivePopup(walk);
            if (next == walk || IsWindowVisible(next)) { walk = next; break; }
            walk = next;
        }
        return walk == window;
    }
    // Drop what a browser adds around a page title: status symbols, an unread
    // count and the "- Google Chrome - Profile" suffix. Keep this and
    // SameMeeting in step with meeting-target.swift.
    static string Plain(string raw) {
        var text = new StringBuilder();
        for (int i = 0; i < raw.Length; i++) {
            var kind = CharUnicodeInfo.GetUnicodeCategory(raw, i);
            bool pair = Char.IsSurrogatePair(raw, i);
            if (kind != UnicodeCategory.OtherSymbol && kind != UnicodeCategory.Format &&
                kind != UnicodeCategory.Control && raw[i] != '\uFE0F') {
                text.Append(raw[i]);
                if (pair) text.Append(raw[i + 1]);
            }
            if (pair) i++;
        }
        string title = Regex.Replace(text.ToString(), @"^\s*\(\d+\)\s*", "");
        title = Regex.Replace(title, @"\s+", " ");
        title = Regex.Replace(title,
            @"\s[-\u2013\u2014]\s(?:Google Chrome|Chromium|Microsoft\s?Edge|Brave|Arc|Vivaldi|Opera|Mozilla Firefox|Firefox)\b.*$", "");
        return title.Trim();
    }
    static string Code(string title) {
        return Regex.Match(title, @"\b[a-z]{3}-[a-z]{4}-[a-z]{3}\b").Value;
    }
    // The same meeting under a changed title, never just another browser tab.
    static bool SameMeeting(string first, string second) {
        string a = Plain(first), b = Plain(second);
        if (Code(a) != "" || Code(b) != "") return Code(a) == Code(b);
        if (a == b) return a != "";
        // Zoom adds a time limit when a guest joins and removes it when they leave.
        const string zoom = @"^Zoom Meeting(?:\s+\d+-minutes)?$";
        if (Regex.IsMatch(a, zoom) && Regex.IsMatch(b, zoom)) return true;
        string small = a.Length < b.Length ? a : b, large = a.Length < b.Length ? b : a;
        return small.Length >= 4 && large.StartsWith(small, StringComparison.Ordinal) &&
            Regex.IsMatch(large.Substring(small.Length), @"^\s[-\u2013\u2014|]\s");
    }
    static bool NamesMeeting(string title) {
        return Code(title) != "" || Regex.IsMatch(title, @"^(?:Google )?Meet\s[-\u2013\u2014|]\s\S|\bZoom (?:Meeting|Webinar)\b");
    }
    static bool Matches(Target found, Target expected) {
        return found != null && found.pid == expected.pid &&
            (found.title == expected.title || SameMeeting(found.title, expected.title));
    }
    static void Check(IntPtr window, Target expected) {
        if (expected == null) return;
        var found = Read(window);
        if (Matches(found, expected)) return;
        if (found != null && found.pid == expected.pid) throw new Unavailable(4);
        throw new Unavailable(IsWindow(window) ? 3 : 5);
    }
    // Meet moves between its tab and a picture-in-picture window, which closes
    // the selected one. Follow only when the same program shows the same named
    // meeting in exactly one other window. Otherwise ask the user to choose.
    static IntPtr Locate(Target expected) {
        var window = new IntPtr(expected.id);
        try { Check(window, expected); return window; }
        catch (Unavailable) {
            if (!NamesMeeting(expected.title)) throw;
            var found = new List<IntPtr>();
            EnumWindows(delegate(IntPtr handle, IntPtr data) {
                if (handle != window && Switchable(handle) && Matches(Read(handle), expected)) found.Add(handle);
                return true;
            }, IntPtr.Zero);
            if (found.Count != 1) throw;
            return found[0];
        }
    }
    static bool IsTeams(uint pid) {
        using (var app = System.Diagnostics.Process.GetProcessById((int)pid)) {
            return String.Equals(app.ProcessName, "ms-teams", StringComparison.OrdinalIgnoreCase);
        }
    }
    static void Observe(IntPtr window, Target target, bool captions, bool borders, bool gallery) {
        var candidates = new MeetingSpeaker(captions,borders);
        var root = AutomationElement.FromHandle(window);
        Condition condition = new OrCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button),
            new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Group),
            new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.ListItem),
            new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Pane),
            new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Custom));
        if (gallery) condition = new OrCondition(condition,
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuItem));
        if (captions) {
            // Do not request arbitrary text, even with the caption option enabled.
            string[] names = { "caption-speaker", "caption-speaker-name", "caption-author", "caption-author-name",
                               "live-caption-speaker-name", "captionSpeaker", "captionSpeakerName", "captionAuthor" };
            var authors = names.Select(name => (Condition)new PropertyCondition(
                AutomationElement.AutomationIdProperty,name,PropertyConditionFlags.IgnoreCase));
            condition = new OrCondition(condition, new AndCondition(
                new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Text),
                new OrCondition(authors.ToArray())));
        }
        var cache = new CacheRequest();
        if (captions) cache.Add(AutomationElement.AutomationIdProperty);
        if (gallery) cache.Add(AutomationElement.ControlTypeProperty);
        if (borders) cache.Add(AutomationElement.BoundingRectangleProperty);
        cache.Add(AutomationElement.NameProperty);
        cache.Add(AutomationElement.IsOffscreenProperty);
        cache.AutomationElementMode = AutomationElementMode.None;
        using (cache.Activate()) {
            foreach (AutomationElement item in root.FindAll(TreeScope.Descendants,condition)) {
                if (item.Cached.IsOffscreen) continue;
                if (gallery && item.Cached.ControlType == ControlType.MenuItem) {
                    candidates.InspectGalleryTile(item.Cached.Name, item.Cached.BoundingRectangle);
                    continue;
                }
                candidates.Inspect(item.Cached.Name, captions ? item.Cached.AutomationId : null,
                    borders ? item.Cached.BoundingRectangle : System.Windows.Rect.Empty);
                if (candidates.Labels.Count >= 400) break;
            }
        }
        Check(window,target);
        if (candidates.NeedsImage) {
            try { Render(window,target,candidates); }
            catch (ExternalException) { }
            catch (InvalidOperationException) { }
            Check(window,target);
        }
        Console.WriteLine(Json.Serialize(new {
            labels = candidates.Labels, captionName = candidates.CaptionName,
            borderName = candidates.BorderName, mixed = candidates.Mixed, activePair = candidates.ActivePair
        }));
    }
    static void Render(IntPtr window, Target target, MeetingSpeaker candidates) {
        Rect bounds;
        if (!GetWindowRect(window,out bounds)) throw new InvalidOperationException();
        int w = bounds.Right - bounds.Left, h = bounds.Bottom - bounds.Top;
        if (w < 1 || h < 1 || (long)w*h > (candidates == null ? 36000000 : 9000000)) throw new InvalidOperationException();
        using (var full = new Bitmap(w,h,PixelFormat.Format24bppRgb)) {
            using (var graphics = Graphics.FromImage(full)) {
                var dc = graphics.GetHdc();
                try { if (!PrintWindow(window,dc,2)) throw new InvalidOperationException(); }
                finally { graphics.ReleaseHdc(dc); }
            }
            Check(window,target);
            if (candidates != null) {
                candidates.Classify(full,bounds.Left,bounds.Top);
                return;
            }
            double scale = Math.Min(1.0,1920.0/Math.Max(w,h));
            using (var result = new Bitmap(full,Math.Max(1,(int)(w*scale)),Math.Max(1,(int)(h*scale)))) {
                bool content = false;
                for (int x=0;x<result.Width;x+=20)
                    for (int y=0;y<result.Height;y+=20)
                        if (result.GetPixel(x,y).GetBrightness()>0.05) content = true;
                if (!content) throw new InvalidOperationException();
                using (var buffer = new System.IO.MemoryStream()) {
                    result.Save(buffer,ImageFormat.Jpeg);
                    buffer.WriteTo(Console.OpenStandardOutput());
                }
            }
        }
    }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    // The window the person is looking at: the front one on the display given as
    // "x,y,width,height" in pixels, or the focused one. Never one of Nestor's.
    static IntPtr LookedAt(uint host, Rectangle? display) {
        var found = IntPtr.Zero;
        Func<IntPtr, bool> usable = delegate(IntPtr window) {
            uint pid; Rect r;
            GetWindowThreadProcessId(window, out pid);
            if (pid == host || !IsWindowVisible(window) || IsIconic(window) || !Switchable(window) || !GetWindowRect(window, out r)) return false;
            if (r.Right - r.Left < 120 || r.Bottom - r.Top < 80) return false;
            return display == null || display.Value.Contains((r.Left + r.Right) / 2, (r.Top + r.Bottom) / 2);
        };
        if (display == null && usable(GetForegroundWindow())) return GetForegroundWindow();
        // Windows are listed front to back.
        EnumWindows(delegate(IntPtr window, IntPtr data) {
            if (!usable(window)) return true;
            found = window;
            return false;
        }, IntPtr.Zero);
        return found;
    }
    static void CaptureLookedAt(uint host, string area) {
        Rectangle? display = null;
        if (area != null) {
            var n = area.Split(',').Select(part => Int32.Parse(part, CultureInfo.InvariantCulture)).ToArray();
            display = new Rectangle(n[0], n[1], n[2], n[3]);
        }
        var window = LookedAt(host, display);
        string app = null;
        if (window != IntPtr.Zero) {
            uint pid;
            GetWindowThreadProcessId(window, out pid);
            var known = Nestor.CallAudio.AppSource.List((int)host).FirstOrDefault(item => item.Pid == (int)pid);
            if (known != null) app = known.Label;
        }
        // With no window there is only the desktop behind Nestor.
        else window = GetShellWindow();
        var head = new UTF8Encoding(false).GetBytes(Json.Serialize(new { app = app }) + "\n");
        Console.OpenStandardOutput().Write(head, 0, head.Length);
        Render(window, null, null);
    }
    static int Main(string[] args) {
        try {
            Console.OutputEncoding = new UTF8Encoding(false);
            Console.InputEncoding = new UTF8Encoding(false);
            // Per-monitor, so window positions match the display area Nestor sends.
            try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); }
            catch (EntryPointNotFoundException) { SetProcessDPIAware(); }
            if (args[0]=="looked-at") {
                CaptureLookedAt(UInt32.Parse(args[1]), args.Length > 2 ? args[2] : null);
                return 0;
            }
            if (args[0]=="list" || args[0]=="passive") {
                int host = args.Length > 1 ? Int32.Parse(args[1]) : 0;
                var apps = Nestor.CallAudio.AppSource.List(host).ToDictionary(app => app.Pid);
                var list = new List<Target>();
                EnumWindows(delegate(IntPtr handle, IntPtr data) {
                    var item = Read(handle);
                    if (item==null || item.pid==host || !Switchable(handle)) return true;
                    Nestor.CallAudio.AppSource app;
                    if (apps.TryGetValue((int)item.pid, out app)) {
                        item.appId = app.Id;
                        item.appName = app.Label;
                    }
                    list.Add(item);
                    return true;
                },IntPtr.Zero);
                Console.WriteLine(Json.Serialize(list));
                return 0;
            }
            var target = Json.Deserialize<Target>(Console.ReadLine());
            if (args[0]=="capture") { Render(Locate(target),target,null); return 0; }
            if (args[0]!="watch") return 2;
            bool captions = args.Contains("--caption-names"), borders = args.Contains("--visual-speaker");
            bool gallery = borders && IsTeams(target.pid);
            while (Console.ReadLine()!=null) {
                try { Observe(Locate(target),target,captions,borders,gallery); }
                catch (Unavailable reason) {
                    // A hidden or renamed window can come back. A closed one can't.
                    Console.WriteLine(Json.Serialize(new { error = reason.Message }));
                    if (reason.Code == 5) return 0;
                }
                catch (ElementNotAvailableException) {
                    Console.WriteLine(Json.Serialize(new { error = "ambiguous" }));
                }
            }
            return 0;
        } catch (Unavailable reason) { return reason.Code; }
        catch { return 2; }
    }
}
