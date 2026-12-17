using System;
using System.Collections.Generic;
using System.Drawing;
using System.Text.RegularExpressions;

// Never infer a name from free-form caption text. Only labelled author controls
// and explicit participant video tiles supply fallback names.
sealed class MeetingSpeaker {
    static Regex Pattern(string text) {
        return new Regex(text, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    }
    static readonly Regex CaptionId = Pattern(@"^(?:live[-_ ]?|closed[-_ ]?)?captions?[-_ ]?(?:speaker|author|participant)(?:[-_ ]?(?:name|label))?$");
    static readonly Regex Caption = Pattern(@"^(?:(?:live|closed) )?captions? (?:speaker|author|from)[: ]+(.+)$");
    static readonly Regex Video = Pattern(@"^(?:video (?:tile )?(?:of|for)|video tile|participant video)[: ]+(.+)$");
    static readonly Regex Suffix = Pattern(@"^(.+?)(?:[’']s video|, (?:video tile|camera on|video on))$");
    static readonly Regex GalleryTile = Pattern(@"^([^,()]+?)(?: \((?:guest|unverified|external)\))?(, muted)?, context menu is available$");
    static readonly Regex OwnShare = Pattern(@"^(?:stop (?:sharing|presenting)|you(?: are|[’']re)? (?:presenting|sharing))(?: .*)?$");
    static readonly Regex Sharing = Pattern(@"^(?:(?:(?:you(?:[’']re| are) )?(?:viewing|watching) .+?[’']s (?:shared )?screen)|.+? is (?:now )?(?:presenting|sharing (?:their |the |a )?(?:screen|window|presentation|content))|.+? \(presenting\)|shared (?:screen|content) (?:from|by) .+?)[.!]?$");
    static readonly Regex Speaking = Pattern(@"^(?:(?:active speaker|speaking|talking)\s*[:：]\s*.+|.+?(?: is |, |, currently | \()(?:(?:currently )?speaking|talking)\)?[.]?)$");
    static readonly Regex Name = Pattern(@"^[\p{L}\p{M}][\p{L}\p{M}\p{N} .’'_-]{0,69}$");
    static readonly Regex Unknown = Pattern(@"\b(?:you|me|muted|not|nobody|someone|no one|participants?|unknown|everyone|speaker|unidentified|stop|start)\b");
    static bool Accepted(string name) { return Name.IsMatch(name) && !Unknown.IsMatch(name); }

    internal readonly List<string> Labels = new List<string>();
    internal string CaptionName, BorderName;
    internal bool Mixed;
    internal string[] ActivePair;
    readonly bool captions, borders;
    readonly Dictionary<string,Rectangle> tiles = new Dictionary<string,Rectangle>();
    bool active, ambiguous;
    readonly HashSet<string> muted = new HashSet<string>();

    internal MeetingSpeaker(bool captions, bool borders) {
        this.captions = captions;
        this.borders = borders;
    }

    internal void Inspect(string label, string id, System.Windows.Rect rect) {
        if (String.IsNullOrWhiteSpace(label) || label.Length > 180) return;
        label = label.Trim();
        var author = Caption.Match(label);
        if (author.Success || (captions && id != null && CaptionId.IsMatch(id))) {
            if (!captions) return;
            string name = author.Success ? author.Groups[1].Value : label;
            if (!Accepted(name) || (CaptionName != null && CaptionName != name)) {
                Mixed = true;
                CaptionName = null;
            } else if (!Mixed) CaptionName = name;
            return;
        }
        if (OwnShare.IsMatch(label)) { Labels.Add("Stop sharing"); return; }
        bool speaking = Speaking.IsMatch(label);
        if (speaking || Sharing.IsMatch(label)) {
            if (speaking) active = true;
            Labels.Add(label);
            return;
        }
        if (!borders || ambiguous || rect.IsEmpty || rect.Width < 80 || rect.Height < 45) return;
        var tile = Video.Match(label);
        if (!tile.Success) tile = Suffix.Match(label);
        if (!tile.Success || !Accepted(tile.Groups[1].Value)) return;
        AddTile(tile.Groups[1].Value,rect);
    }

    // Teams 2 exposes the remote gallery as menu items. Only use the label
    // to locate a tile. A roster entry or an unmuted mic never means speech.
    internal void InspectGalleryTile(string label, System.Windows.Rect rect) {
        if (!borders || ambiguous || String.IsNullOrWhiteSpace(label) || label.Length > 180 ||
            rect.IsEmpty || rect.Width < 80 || rect.Height < 45) return;
        var tile = GalleryTile.Match(label.Trim());
        if (!tile.Success) return;
        var name = tile.Groups[1].Value.Trim();
        if (!Accepted(name)) return;
        if (tile.Groups[2].Success) muted.Add(name);
        AddTile(name,rect);
    }

    void AddTile(string key, System.Windows.Rect rect) {
        var bounds = new Rectangle((int)rect.Left,(int)rect.Top,(int)rect.Width,(int)rect.Height);
        Rectangle known;
        if ((tiles.TryGetValue(key, out known) && known != bounds) || tiles.Count >= 25) ambiguous = true;
        tiles[key] = bounds;
    }

    internal bool NeedsImage {
        get { return borders && !active && !ambiguous && !Mixed && CaptionName == null && tiles.Count >= 2 && muted.Count < tiles.Count; }
    }

    internal void Classify(Bitmap image, int left, int top) {
        if (!NeedsImage) return;
        var area = new Rectangle(left, top, image.Width, image.Height);
        var matches = new List<string>();
        foreach (var pair in tiles) {
            if (muted.Contains(pair.Key)) continue;
            var rect = pair.Value;
            if (!area.Contains(rect)) { BorderName = null; return; }
            rect.Offset(-left,-top);
            if (!Marked(image,rect)) continue;
            matches.Add(pair.Key);
        }
        Mixed = matches.Count > 1;
        BorderName = matches.Count == 1 ? matches[0] : null;
        ActivePair = matches.Count == 2 ? matches.ToArray() : null;
    }

    // Sample narrow border strips only. Require a blue or green outline
    // with contrasting interior on at least three sides of a single tile.
    static int Accent(Bitmap image, Rectangle rect, int side, int n, int inset) {
        int x = side < 2 ? rect.Left + rect.Width*n/15 : side == 2 ? rect.Left+inset : rect.Right-1-inset;
        int y = side >= 2 ? rect.Top + rect.Height*n/15 : side == 0 ? rect.Top+inset : rect.Bottom-1-inset;
        var c = image.GetPixel(x,y);
        if (c.G >= 120 && c.G-c.R >= 35 && c.G-c.B >= 25) return 1;
        if (c.B >= 145 && c.B-c.R >= 35 && c.B-c.G >= 15) return 2;
        return 0;
    }

    static bool Marked(Bitmap image, Rectangle rect) {
        var edges = new int[3];
        for (int side=0; side<4; side++) {
            var hits = new int[3];
            for (int n=2; n<=13; n++) {
                int inside = Accent(image,rect,side,n,7);
                for (int offset=0; offset<=3; offset++) {
                    int value = Accent(image,rect,side,n,offset);
                    if (value > 0 && value != inside) { hits[value]++; break; }
                }
            }
            for (int color=1; color<=2; color++) if (hits[color] >= 9) edges[color]++;
        }
        return edges[1] >= 3 || edges[2] >= 3;
    }
}
