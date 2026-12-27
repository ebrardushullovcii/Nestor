using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// One helper for a whole call. "guard": Nestor's shortcuts are caught here,
// press and release, so no app sees their keys, and Windows' own shortcut
// handling (which gives the release to the app in front) never runs.
// "type", while typing to Nestor, also: every other key is caught before any
// app gets it, and its letters go out on stdout, one JSON line each.
// "hide" also keeps the modifiers of those keys. Lock and media keys,
// Windows-key combinations and Alt+Tab still reach the system.
// A click, another window in front (one that stays), Escape,
// Enter or the typing shortcut end typing here, without waiting for Nestor. A key whose
// press was kept has its release and repeats kept too. When stdin closes
// or Nestor (the pid in args) ends, it stops catching and ends once no
// kept key is still down.
namespace Nestor.KeyCatcher
{
    internal static partial class Program
    {
        private const int WH_KEYBOARD_LL = 13, WH_MOUSE_LL = 14;
        private const int WM_LBUTTONDOWN = 0x0201, WM_RBUTTONDOWN = 0x0204, WM_MBUTTONDOWN = 0x0207, WM_XBUTTONDOWN = 0x020B;
        private const int WM_TIMER = 0x0113, WM_TYPING = 0x8000, WM_FINISH = 0x8001, WM_MOUSE_MODE = 0x8002;
        private const uint EVENT_SYSTEM_FOREGROUND = 3;
        private const int WM_KEYDOWN = 0x0100, WM_KEYUP = 0x0101, WM_SYSKEYDOWN = 0x0104, WM_SYSKEYUP = 0x0105;
        private const int FINISH_MS = 30000;
        private const int VK_BACK = 0x08, VK_TAB = 0x09, VK_RETURN = 0x0D, VK_ESCAPE = 0x1B, VK_INSERT = 0x2D, VK_DELETE = 0x2E;
        /** Page Up, Page Down, End, Home and the arrows are all from the first to the second. */
        private const int VK_PRIOR = 0x21, VK_DOWN = 0x28;
        private const int VK_SHIFT = 0x10, VK_CONTROL = 0x11, VK_MENU = 0x12, VK_CAPITAL = 0x14;
        /** A key that reaches the hook this late may already have gone on to the app (LowLevelHooksTimeout). */
        private const uint LATE_MS = 300;
        /**
         * A program that opens and closes a window is in front for some
         * milliseconds. Typing goes on when the meeting is back after this:
         * stopped, the rest of the words would go to the meeting.
         */
        private const uint AWAY_MS = 80;
        /** After Caps Lock is let go, its real state is read this much later. */
        private const uint CAPS_MS = 50;

        [StructLayout(LayoutKind.Sequential)]
        private struct KBDLLHOOKSTRUCT { public int vkCode; public int scanCode; public int flags; public int time; public IntPtr extra; }

        private delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);
        private delegate void WinEventProc(IntPtr hook, uint type, IntPtr window, int item, int child, uint thread, uint time);
        [DllImport("user32.dll")] private static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, WinEventProc proc, uint process, uint thread, uint flags);

        [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SetWindowsHookEx(int id, HookProc proc, IntPtr module, uint thread);
        [DllImport("user32.dll")] private static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")] private static extern bool UnhookWindowsHookEx(IntPtr hook);
        [DllImport("user32.dll")] private static extern int GetMessage(out MSG msg, IntPtr window, uint min, uint max);
        [DllImport("user32.dll")] private static extern bool PostThreadMessage(uint thread, int message, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")] private static extern IntPtr SetTimer(IntPtr window, IntPtr id, uint ms, IntPtr proc);
        [DllImport("user32.dll")] private static extern bool KillTimer(IntPtr window, IntPtr id);
        [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
        [DllImport("user32.dll")] private static extern short GetKeyState(int key);
        [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, IntPtr process);
        [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint attach, uint to, bool on);
        [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
        [DllImport("user32.dll")] private static extern IntPtr GetKeyboardLayout(uint thread);
        [DllImport("user32.dll")] private static extern int ToUnicodeEx(uint key, uint scan, byte[] state, [Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int size, uint flags, IntPtr layout);
        [DllImport("kernel32.dll")] private static extern IntPtr GetModuleHandle(string name);
        [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint count, INPUT[] inputs, int size);

        [StructLayout(LayoutKind.Sequential)]
        private struct MOUSEINPUT { public int dx; public int dy; public uint data; public uint flags; public uint time; public IntPtr extra; }
        [StructLayout(LayoutKind.Sequential)]
        private struct KEYBDINPUT { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }
        [StructLayout(LayoutKind.Explicit)]
        private struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mouse; [FieldOffset(0)] public KEYBDINPUT key; }
        [StructLayout(LayoutKind.Sequential)]
        private struct INPUT { public uint type; public INPUTUNION u; }

        [StructLayout(LayoutKind.Sequential)]
        private struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y; }

        private static readonly HookProc proc = Hook;
        private static readonly HookProc mouseProc = Mouse;
        private static readonly WinEventProc frontProc = Front;
        private static IntPtr hook, mouseHook;
        private static uint mainThread;
        /** Caps Lock as this helper follows it, read afresh whenever typing starts and after each press. */
        private static bool caps, capsDown;
        /** A dead key (an accent) waiting for the letter it goes on. */
        private static string dead;
        /** The first half of a character typed by software that needs two. */
        private static char high;
        /** Keys whose press was kept, so their repeats and release are kept too. Only the hook thread uses it. */
        private static readonly HashSet<int> held = new HashSet<int>();
        private static readonly BlockingCollection<string> lines = new BlockingCollection<string>();
        /** "vk:modifiers" of Nestor's shortcuts; modifiers 1 Alt, 2 Shift, 4 Control, 8 Windows. */
        private static readonly HashSet<string> guard = new HashSet<string>();
        /** The typing shortcut: typing switches here at once, not when Nestor gets to it. */
        private static string toggle = "";
        private static volatile bool typing, stopping;
        /** The window in front when typing started, and the look whether it still is. */
        private static IntPtr meeting, awayTimer;
        private static IntPtr capsTimer;
        /** Shortcuts held down now. */
        private static readonly HashSet<int> shortcuts = new HashSet<int>();

        private static bool Down(int key) { return (GetAsyncKeyState(key) & 0x8000) != 0; }

        /** Switches typing and has the hook thread follow. */
        private static void SetTyping(bool on)
        {
            if (on) meeting = GetForegroundWindow();
            typing = on;
            PostThreadMessage(mainThread, WM_TYPING, IntPtr.Zero, IntPtr.Zero);
        }

        // A kept key leaves Alt (or Windows) looking pressed alone, and its
        // release would open the app's menu (Chrome moves focus to its own) or
        // switch the keyboard's language. A tap of Control in between stops
        // that, as AutoHotkey does; apps see only a modifier.
        private static void Mask()
        {
            var inputs = new INPUT[2];
            inputs[0].type = 1;
            inputs[0].u.key.vk = 0xA2;
            inputs[0].u.key.scan = 0x1D;
            inputs[1].type = 1;
            inputs[1].u.key.vk = 0xA2;
            inputs[1].u.key.scan = 0x1D;
            inputs[1].u.key.flags = 2;
            Send(inputs);
        }

        private static bool Passes(int vk)
        {
            // Shift, Control, Alt and Windows keys, the lock keys, and browser,
            // volume and media keys.
            return (vk >= 0xA0 && vk <= 0xB7) || vk == VK_SHIFT || vk == VK_CONTROL || vk == VK_MENU ||
                vk == 0x5B || vk == 0x5C || vk == VK_CAPITAL || vk == 0x90 || vk == 0x91;
        }

        /** Moves in text or edits it, or a letter with Control. Control with Alt is AltGr, which types. */
        private static bool Edits(int vk, bool control, bool alt)
        {
            return vk == VK_BACK || vk == VK_DELETE || vk == VK_INSERT || (vk >= VK_PRIOR && vk <= VK_DOWN) ||
                (control && !alt && vk >= 'A' && vk <= 'Z');
        }

        private static string Quote(string text)
        {
            var sb = new StringBuilder("\"");
            foreach (var c in text)
            {
                if (c == '"' || c == '\\') sb.Append('\\').Append(c);
                else if (c < 32 || char.IsSurrogate(c)) sb.AppendFormat("\\u{0:x4}", (int)c);
                else sb.Append(c);
            }
            return sb.Append('"').ToString();
        }

        private static string Combining(string accent)
        {
            switch (accent)
            {
                case "´": case "'": return "\u0301";
                case "`": return "\u0300";
                case "^": return "\u0302";
                case "~": return "\u0303";
                case "¨": case "\"": return "\u0308";
                case "¸": return "\u0327";
                case "ˇ": return "\u030C";
                case "˚": return "\u030A";
                default: return null;
            }
        }

        /** A waiting accent goes on the letter if they make one character, else both are written. */
        private static string WithDead(string text)
        {
            var accent = dead;
            dead = null;
            if (accent == null) return text;
            if (text == " ") return accent;
            // US-International: ' then c is ç.
            if (accent == "'" && (text == "c" || text == "C")) return text == "c" ? "ç" : "Ç";
            var mark = Combining(accent);
            if (mark != null)
            {
                var composed = (text + mark).Normalize(NormalizationForm.FormC);
                if (composed.Length == 1) return composed;
            }
            return accent + text;
        }

        private static string Letters(KBDLLHOOKSTRUCT key, int modifiers)
        {
            // VK_PACKET: a character typed by software (on-screen keyboards, input methods).
            if (key.vkCode == 0xE7)
            {
                var c = (char)key.scanCode;
                if (char.IsHighSurrogate(c)) { high = c; return ""; }
                var pair = char.IsLowSurrogate(c) && high != 0 ? new string(new[] { high, c }) : c >= 32 ? c.ToString() : "";
                high = (char)0;
                return pair;
            }
            var state = new byte[256];
            if ((modifiers & Shift) != 0) state[VK_SHIFT] = 0x80;
            if ((modifiers & Control) != 0) state[VK_CONTROL] = 0x80;
            if ((modifiers & Alt) != 0) state[VK_MENU] = 0x80;
            if (caps) state[VK_CAPITAL] = 0x01;
            var layout = GetKeyboardLayout(GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero));
            var text = new StringBuilder(8);
            // 4: leaves the keyboard's dead-key state alone; accents are put on here.
            int count = ToUnicodeEx((uint)key.vkCode, (uint)key.scanCode, state, text, 8, 4, layout);
            if (count < 0)
            {
                // A second accent writes both, as Windows does.
                var accent = text.ToString();
                var both = dead == null ? "" : dead + accent;
                dead = dead == null && accent.Length > 0 ? accent : null;
                return both;
            }
            if (count == 0) return "";
            var result = text.ToString(0, count);
            foreach (var c in result) if (c < 32 || c == 127) return "";
            return WithDead(result);
        }

        /** Some key may have gone on to the app: typing stops and says so. */
        private static void Lost()
        {
            if (!typing) return;
            SetTyping(false);
            lines.Add("{\"lost\":true}");
        }

        private static IntPtr Hook(int code, IntPtr wParam, IntPtr lParam)
        {
            if (code < 0) return CallNextHookEx(hook, code, wParam, lParam);
            var key = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
            if (key.extra == replayTag) return CallNextHookEx(hook, code, wParam, lParam);
            int message = wParam.ToInt32();
            bool down = message == WM_KEYDOWN || message == WM_SYSKEYDOWN;
            bool up = message == WM_KEYUP || message == WM_SYSKEYUP;
            if (key.vkCode == VK_CAPITAL)
            {
                if (down && !capsDown) caps = !caps;
                capsDown = down;
                // Another program may keep the key for itself (a Hyper key): then nothing changed.
                if (up && typing) capsTimer = SetTimer(IntPtr.Zero, capsTimer, CAPS_MS, IntPtr.Zero);
            }
            // The Control that Windows lets go when the keyboard's language changes has no time.
            if (typing && key.time != 0 && (uint)Environment.TickCount - (uint)key.time > LATE_MS) Lost();
            if (Passes(key.vkCode))
            {
                if (KeepModifier(key, down)) return (IntPtr)1;
                return CallNextHookEx(hook, code, wParam, lParam);
            }
            if (up)
            {
                if (!held.Remove(key.vkCode)) return CallNextHookEx(hook, code, wParam, lParam);
                shortcuts.Remove(key.vkCode);
                // On the release, so that is kept from the meeting too; typing stops here at once.
                if (key.vkCode == VK_ESCAPE && typing)
                {
                    SetTyping(false);
                    lines.Add("{\"key\":\"escape\"}");
                }
                // It ends once this release is kept: exiting here would let Windows pass it on.
                if (stopping && held.Count == 0) PostThreadMessage(mainThread, WM_FINISH, IntPtr.Zero, IntPtr.Zero);
                return (IntPtr)1;
            }
            if (!down) return CallNextHookEx(hook, code, wParam, lParam);
            // A kept key held down repeats its press: kept too, until its release,
            // also when typing stopped meanwhile. A shortcut counts once.
            bool again = held.Contains(key.vkCode);
            if (again && (shortcuts.Contains(key.vkCode) || !typing)) return (IntPtr)1;
            int visible = VisibleModifiers();
            int modifiers = visible | HiddenModifiers();
            bool alt = (modifiers & Alt) != 0, shift = (modifiers & Shift) != 0;
            bool control = (modifiers & Control) != 0, windows = (modifiers & Windows) != 0;
            string id = key.vkCode + ":" + modifiers;
            // A shortcut of Nestor's: press and release are both kept from every app, so
            // Windows never thinks the key is still down. Nestor is told here.
            if (!stopping && guard.Contains(id))
            {
                shortcuts.Add(key.vkCode);
                held.Add(key.vkCode);
                lines.Add("{\"shortcut\":\"" + id + "\"}");
                if (id == toggle)
                {
                    SetTyping(!typing);
                    lines.Add(typing ? "{\"typing\":true}" : "{\"typing\":false}");
                }
                UseModifiers(visible);
                return (IntPtr)1;
            }
            // Otherwise only typing keeps keys, and never the system's: the
            // Windows key's and Alt+Tab (a window then comes to the front).
            if (!typing || windows || alt && (key.vkCode == VK_TAB || key.vkCode == VK_ESCAPE))
            {
                if (ReplayBefore(key)) return (IntPtr)1;
                return CallNextHookEx(hook, code, wParam, lParam);
            }
            held.Add(key.vkCode);
            if (!again) UseModifiers(visible);
            if (Edits(key.vkCode, control, alt))
            {
                // An accent waits on for its letter meanwhile, as in any text box.
                if (key.vkCode == VK_BACK) dead = null;
                lines.Add("{\"edit\":{\"code\":" + key.vkCode + ",\"modifiers\":" + modifiers + "}}");
            }
            else if (key.vkCode == VK_RETURN && shift)
            {
                lines.Add("{\"text\":" + Quote(dead + "\n") + "}");
                dead = null;
            }
            // Enter sends and stops typing here at once: the next keys are the meeting's.
            else if (key.vkCode == VK_RETURN) { SetTyping(false); lines.Add("{\"key\":\"enter\"}"); }
            else if (key.vkCode == VK_ESCAPE) { }
            // Control alone is a shortcut, never text; Control with Alt is AltGr.
            else if (!control || alt)
            {
                var text = Letters(key, modifiers);
                if (text.Length > 0) lines.Add("{\"text\":" + Quote(text) + "}");
            }
            return (IntPtr)1;
        }

        /** The person is working elsewhere: keys go where they are meant again, at once. */
        private static void Left()
        {
            if (!typing) return;
            SetTyping(false);
            lines.Add("{\"left\":true}");
        }

        private static IntPtr Mouse(int code, IntPtr wParam, IntPtr lParam)
        {
            int message = wParam.ToInt32();
            if (code >= 0)
            {
                bool button = message == WM_LBUTTONDOWN || message == WM_RBUTTONDOWN ||
                    message == WM_MBUTTONDOWN || message == WM_XBUTTONDOWN;
                // The mouse event follows SendInput on its own. Replaying it would click twice.
                if ((button || message == WM_MOUSEWHEEL || message == WM_MOUSEHWHEEL) && !usedByNestor && pending.Count != 0)
                    Replay();
                if (button) Left();
            }
            return CallNextHookEx(mouseHook, code, wParam, lParam);
        }

        private static void Front(IntPtr hook, uint type, IntPtr window, int item, int child, uint thread, uint time)
        {
            if (typing && awayTimer == IntPtr.Zero) awayTimer = SetTimer(IntPtr.Zero, IntPtr.Zero, AWAY_MS, IntPtr.Zero);
        }

        /**
         * Stops catching new keys, and ends once every key it kept is let go,
         * so no release or repeat of one reaches an app; at most after FINISH_MS.
         */
        private static void Finish()
        {
            stopping = true;
            SetTyping(false);
            PostThreadMessage(mainThread, WM_FINISH, IntPtr.Zero, IntPtr.Zero);
            Thread.Sleep(FINISH_MS);
            Environment.Exit(0);
        }

        /** Caps Lock as the window in front sees it: this thread's own view isn't kept up to date. */
        private static void ReadCaps()
        {
            uint front = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero);
            // The first read after Caps Lock changed elsewhere still gives the old state.
            GetKeyState(VK_CAPITAL);
            bool attached = front != 0 && front != mainThread && AttachThreadInput(mainThread, front, true);
            caps = (GetKeyState(VK_CAPITAL) & 1) != 0;
            if (attached) AttachThreadInput(mainThread, front, false);
        }

        /** Runs on the hook thread. */
        private static void Follow(uint message, IntPtr timer)
        {
            if (message == WM_TIMER && timer == modifierTimer)
            {
                CancelModifierTimer();
                if (!usedByNestor && !typing && pending.Count == 1) Replay();
                return;
            }
            if (message == WM_TIMER && timer == awayTimer)
            {
                KillTimer(IntPtr.Zero, timer);
                awayTimer = IntPtr.Zero;
                if (GetForegroundWindow() != meeting) Left();
                return;
            }
            if (message == WM_TIMER && timer == capsTimer)
            {
                KillTimer(IntPtr.Zero, timer);
                capsTimer = IntPtr.Zero;
                ReadCaps();
                return;
            }
            if (message == WM_TYPING || message == WM_MOUSE_MODE)
            {
                if (message == WM_TYPING && typing)
                {
                    ReadCaps();
                    dead = null;
                }
                bool listen = typing || hiding || pending.Count != 0;
                if (listen && mouseHook == IntPtr.Zero)
                    mouseHook = SetWindowsHookEx(WH_MOUSE_LL, mouseProc, GetModuleHandle(null), 0);
                else if (!listen && mouseHook != IntPtr.Zero)
                {
                    UnhookWindowsHookEx(mouseHook);
                    mouseHook = IntPtr.Zero;
                }
            }
            else if (message == WM_FINISH && held.Count == 0 && pending.Count == 0) Environment.Exit(0);
            // Windows drops a hook that once answered too slowly, without a word.
            // Don't wait for a release the old hook may have missed. Both hooks
            // share held: a suppressed press needn't show in GetAsyncKeyState.
            // Finish still gives a missing release at most 30 seconds.
            else if (message == WM_TIMER && !stopping)
            {
                var fresh = SetWindowsHookEx(WH_KEYBOARD_LL, proc, GetModuleHandle(null), 0);
                if (fresh != IntPtr.Zero)
                {
                    if (!UnhookWindowsHookEx(hook)) Lost();
                    hook = fresh;
                }
            }
        }

        [STAThread]
        private static int Main(string[] args)
        {
            Thread.CurrentThread.Priority = ThreadPriority.Highest;
            try { Process.GetCurrentProcess().PriorityClass = ProcessPriorityClass.AboveNormal; } catch { }
            mainThread = GetCurrentThreadId();
            // The detached helper has pipes but no console to set an encoding on.
            var output = Console.OpenStandardOutput();
            // The hook answers at once; writing can wait.
            var writer = new Thread(() => {
                foreach (var line in lines.GetConsumingEnumerable())
                {
                    var bytes = Encoding.UTF8.GetBytes(line + "\n");
                    output.Write(bytes, 0, bytes.Length);
                    output.Flush();
                }
            });
            writer.IsBackground = true;
            writer.Start();
            // args: Nestor's pid, "type" or "guard", the shortcuts, the typing shortcut.
            if (args.Length > 2)
                foreach (var one in args[2].Split(',')) if (one.Length > 0) AddShortcut(one);
            if (args.Length > 3) toggle = args[3];
            caps = (GetKeyState(VK_CAPITAL) & 1) != 0;
            hook = SetWindowsHookEx(WH_KEYBOARD_LL, proc, GetModuleHandle(null), 0);
            if (hook == IntPtr.Zero)
            {
                Console.Error.WriteLine("Couldn't catch the keyboard.");
                return 1;
            }
            SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, IntPtr.Zero, frontProc, 0, 0, 0);
            SetTimer(IntPtr.Zero, IntPtr.Zero, 2000, IntPtr.Zero);
            if (args.Length > 1 && args[1] == "type") SetTyping(true);
            if (args.Length > 0)
            {
                var parent = Process.GetProcessById(int.Parse(args[0]));
                var watch = new Thread(() => { parent.WaitForExit(); Finish(); });
                watch.IsBackground = true;
                watch.Start();
            }
            lines.Add(typing ? "{\"ready\":true,\"typing\":true}" : "{\"ready\":true}");
            // Only now, so a switch can't arrive before the start-up state is set.
            // "type" and "guard" switch what it does; the end of stdin ends it.
            var stdin = new Thread(() => {
                string line;
                var input = new System.IO.StreamReader(Console.OpenStandardInput(), Encoding.UTF8);
                while ((line = input.ReadLine()) != null)
                {
                    if (line == "hide" || line == "show")
                    {
                        hiding = line == "hide";
                        PostThreadMessage(mainThread, WM_MOUSE_MODE, IntPtr.Zero, IntPtr.Zero);
                        continue;
                    }
                    if (line != "type" && line != "guard") continue;
                    SetTyping(line == "type");
                    lines.Add(typing ? "{\"typing\":true}" : "{\"typing\":false}");
                }
                Finish();
            });
            stdin.IsBackground = true;
            stdin.Start();
            MSG msg;
            while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) Follow(msg.message, msg.wParam);
            UnhookWindowsHookEx(hook);
            if (mouseHook != IntPtr.Zero) UnhookWindowsHookEx(mouseHook);
            return 0;
        }
    }
}
