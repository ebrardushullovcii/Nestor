using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;

// Never infer a name from free-form caption text. Only labelled author controls
// supply fallback names.
sealed class MeetingSpeaker {
    static Regex Pattern(string text) {
        return new Regex(text, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    }
    static readonly Regex CaptionId = Pattern(@"^(?:live[-_ ]?|closed[-_ ]?)?captions?[-_ ]?(?:speaker|author|participant)(?:[-_ ]?(?:name|label))?$");
    static readonly Regex Caption = Pattern(@"^(?:(?:live|closed) )?captions? (?:speaker|author|from)[: ]+(.+)$");
    static readonly Regex OwnShare = Pattern(@"^(?:stop (?:sharing|presenting)|you(?: are|[’']re)? (?:presenting|sharing))(?: .*)?$");
    static readonly Regex Sharing = Pattern(@"^(?:(?:(?:you(?:[’']re| are) )?(?:viewing|watching) .+?[’']s (?:shared )?screen)|.+? is (?:now )?(?:presenting|sharing (?:their |the |a )?(?:screen|window|presentation|content))|.+? \(presenting\)|shared (?:screen|content) (?:from|by) .+?)[.!]?$");
    static readonly Regex Speaking = Pattern(@"^(?:(?:active speaker|speaking|talking)\s*[:：]\s*.+|.+?(?: is |, |, currently | \()(?:(?:currently )?speaking|talking)\)?[.]?)$");
    static readonly Regex Name = Pattern(@"^[\p{L}\p{M}][\p{L}\p{M}\p{N} .’'_-]{0,69}$");
    static readonly Regex Unknown = Pattern(@"\b(?:you|me|muted|not|nobody|someone|no one|participants?|unknown|everyone|speaker|unidentified|stop|start)\b");
    static bool Accepted(string name) { return Name.IsMatch(name) && !Unknown.IsMatch(name); }

    internal readonly List<string> Labels = new List<string>();
    internal string CaptionName;
    internal bool Mixed;
    readonly bool captions;

    internal MeetingSpeaker(bool captions) { this.captions = captions; }

    internal void Inspect(string label, string id) {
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
        if (Speaking.IsMatch(label) || Sharing.IsMatch(label)) Labels.Add(label);
    }
}
