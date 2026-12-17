using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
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
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static Target Read(IntPtr window) {
        if (!IsWindowVisible(window) || IsIconic(window)) return null;
        uint pid;
        GetWindowThreadProcessId(window, out pid);
        var title = new StringBuilder(513);
        int size = GetWindowText(window, title, title.Capacity);
        if (size == 0 || size >= 512) return null;
        return new Target { id = window.ToInt64(), pid = pid, title = title.ToString() };
    }
    static void Check(IntPtr window, Target expected) {
        var target = Read(window);
        if (target == null || target.pid != expected.pid || target.title != expected.title)
            throw new InvalidOperationException();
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
    static int Main(string[] args) {
        try {
            Console.OutputEncoding = new UTF8Encoding(false);
            Console.InputEncoding = new UTF8Encoding(false);
            SetProcessDPIAware();
            if (args[0]=="list" || args[0]=="passive") {
                int host = args.Length > 1 ? Int32.Parse(args[1]) : 0;
                var apps = Nestor.CallAudio.AppSource.List(host).ToDictionary(app => app.Pid);
                var list = new List<Target>();
                EnumWindows(delegate(IntPtr handle, IntPtr data) {
                    var item = Read(handle);
                    if (item==null || item.pid==host) return true;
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
            var window = new IntPtr(target.id);
            Check(window,target);
            if (args[0]=="capture") { Render(window,target,null); return 0; }
            if (args[0]!="watch") return 2;
            bool captions = args.Contains("--caption-names"), borders = args.Contains("--visual-speaker");
            bool gallery = borders && IsTeams(target.pid);
            while (Console.ReadLine()!=null) {
                Check(window,target);
                Observe(window,target,captions,borders,gallery);
            }
            return 0;
        } catch { return 2; }
    }
}
