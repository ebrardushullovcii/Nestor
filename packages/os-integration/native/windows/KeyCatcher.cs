using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// Two jobs. "guard", for a whole call: Nestor's shortcuts are caught here,
// press and release, so no app sees their keys, and Windows' own shortcut
// handling (which gives the release to the app in front) never runs.
// "type", while typing to Nestor, also: keys are caught
// before any app gets them, and their letters go out on stdout, one JSON line
// each. Modifier and lock keys, and keys pressed with Alt and Shift together,
// still reach the system. A click or another window coming to the front ends
// typing at once, since the person is working elsewhere then. It stops when
// stdin closes or Nestor (the pid in args) is gone.
namespace Nestor.KeyCatcher
{
    internal static class Program
    {
        private const int WH_KEYBOARD_LL = 13, WH_MOUSE_LL = 14;
        private const int WM_LBUTTONDOWN = 0x0201, WM_RBUTTONDOWN = 0x0204, WM_MBUTTONDOWN = 0x0207, WM_XBUTTONDOWN = 0x020B;
        private const uint EVENT_SYSTEM_FOREGROUND = 3;
        private const int WM_KEYDOWN = 0x0100, WM_KEYUP = 0x0101, WM_SYSKEYDOWN = 0x0104, WM_SYSKEYUP = 0x0105;
        private const int VK_BACK = 0x08, VK_RETURN = 0x0D, VK_ESCAPE = 0x1B, VK_DELETE = 0x2E;
        private const int VK_SHIFT = 0x10, VK_CONTROL = 0x11, VK_MENU = 0x12, VK_CAPITAL = 0x14;

        [StructLayout(LayoutKind.Sequential)]
        private struct KBDLLHOOKSTRUCT { public int vkCode; public int scanCode; public int flags; public int time; public IntPtr extra; }

        private delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);
        private delegate void WinEventProc(IntPtr hook, uint type, IntPtr window, int item, int child, uint thread, uint time);
        [DllImport("user32.dll")] private static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, WinEventProc proc, uint process, uint thread, uint flags);

        [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SetWindowsHookEx(int id, HookProc proc, IntPtr module, uint thread);
        [DllImport("user32.dll")] private static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")] private static extern bool UnhookWindowsHookEx(IntPtr hook);
        [DllImport("user32.dll")] private static extern int GetMessage(out MSG msg, IntPtr window, uint min, uint max);
        [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
        [DllImport("user32.dll")] private static extern short GetKeyState(int key);
        [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, IntPtr process);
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
        private static IntPtr mouseHook;
        /** Caps Lock as this helper follows it: its own view of the key's state is not kept up to date. */
        private static bool caps, capsDown;
        private static readonly HashSet<int> held = new HashSet<int>();
        private static readonly BlockingCollection<string> lines = new BlockingCollection<string>();
        private static IntPtr hook;
        /** "vk:modifiers" of Nestor's shortcuts; modifiers 1 Alt, 2 Shift, 4 Control, 8 Windows. */
        private static readonly HashSet<string> guard = new HashSet<string>();
        /** The typing shortcut: typing switches here at once, not when Nestor gets to it. */
        private static string toggle = "";
        private static volatile bool typing;
        /** Shortcuts held down now. */
        private static readonly HashSet<int> shortcuts = new HashSet<int>();

        private static bool Down(int key) { return (GetAsyncKeyState(key) & 0x8000) != 0; }

        // A kept shortcut leaves Alt (or Windows) looking pressed alone, and its
        // release would open the app's menu (Chrome moves focus to its own) or
        // switch the keyboard's language. A tap of Control in between stops
        // that, as AutoHotkey does; apps see only a modifier.
        private static void Mask()
        {
            var inputs = new INPUT[2];
            inputs[0].type = 1;
            inputs[0].u.key.vk = 0xA2;
            inputs[1].type = 1;
            inputs[1].u.key.vk = 0xA2;
            inputs[1].u.key.flags = 2;
            SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
        }

        private static bool Passes(int vk)
        {
            // Shift, Control, Alt and Windows keys, and the lock keys.
            return (vk >= 0xA0 && vk <= 0xA5) || vk == VK_SHIFT || vk == VK_CONTROL || vk == VK_MENU ||
                vk == 0x5B || vk == 0x5C || vk == VK_CAPITAL || vk == 0x90 || vk == 0x91;
        }

        private static string Quote(string text)
        {
            var sb = new StringBuilder("\"");
            foreach (var c in text)
            {
                if (c == '"' || c == '\\') sb.Append('\\').Append(c);
                else if (c < 32) sb.AppendFormat("\\u{0:x4}", (int)c);
                else sb.Append(c);
            }
            return sb.Append('"').ToString();
        }

        private static string Letters(KBDLLHOOKSTRUCT key)
        {
            // VK_PACKET: a character typed by software (on-screen keyboards, input methods).
            if (key.vkCode == 0xE7) return key.scanCode >= 32 ? ((char)key.scanCode).ToString() : "";
            var state = new byte[256];
            if (Down(VK_SHIFT)) state[VK_SHIFT] = 0x80;
            if (Down(VK_CONTROL)) state[VK_CONTROL] = 0x80;
            if (Down(VK_MENU)) state[VK_MENU] = 0x80;
            if (caps) state[VK_CAPITAL] = 0x01;
            var layout = GetKeyboardLayout(GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero));
            var text = new StringBuilder(8);
            // 4: leaves the keyboard's dead-key state alone.
            int count = ToUnicodeEx((uint)key.vkCode, (uint)key.scanCode, state, text, 8, 4, layout);
            if (count <= 0) return "";
            var result = text.ToString(0, count);
            foreach (var c in result) if (c < 32 || c == 127) return "";
            return result;
        }

        private static IntPtr Hook(int code, IntPtr wParam, IntPtr lParam)
        {
            if (code < 0) return CallNextHookEx(hook, code, wParam, lParam);
            var key = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
            int message = wParam.ToInt32();
            bool down = message == WM_KEYDOWN || message == WM_SYSKEYDOWN;
            bool up = message == WM_KEYUP || message == WM_SYSKEYUP;
            if (key.vkCode == VK_CAPITAL)
            {
                if (down && !capsDown) caps = !caps;
                capsDown = down;
            }
            if (Passes(key.vkCode)) return CallNextHookEx(hook, code, wParam, lParam);
            if (up)
            {
                if (!held.Remove(key.vkCode)) return CallNextHookEx(hook, code, wParam, lParam);
                shortcuts.Remove(key.vkCode);
                // On the release, so that is kept from the meeting too before typing stops.
                if (key.vkCode == VK_ESCAPE && typing) lines.Add("{\"key\":\"escape\"}");
                return (IntPtr)1;
            }
            if (!down) return CallNextHookEx(hook, code, wParam, lParam);
            // A shortcut held down repeats its press: it counts once.
            if (shortcuts.Contains(key.vkCode)) return (IntPtr)1;
            bool alt = Down(VK_MENU), shift = Down(VK_SHIFT), control = Down(VK_CONTROL);
            bool windows = Down(0x5B) || Down(0x5C);
            string id = key.vkCode + ":" + ((alt ? 1 : 0) | (shift ? 2 : 0) | (control ? 4 : 0) | (windows ? 8 : 0));
            // A shortcut of Nestor's: press and release are both kept from every app, so
            // Windows never thinks the key is still down. Nestor is told here.
            if (guard.Contains(id))
            {
                shortcuts.Add(key.vkCode);
                held.Add(key.vkCode);
                lines.Add("{\"shortcut\":\"" + id + "\"}");
                if (id == toggle)
                {
                    typing = !typing;
                    lines.Add(typing ? "{\"typing\":true}" : "{\"typing\":false}");
                }
                if ((alt || windows) && !control) Mask();
                return (IntPtr)1;
            }
            // Otherwise only typing keeps keys, and not the system's with the Windows key.
            if (!typing || alt && shift && !control || windows) return CallNextHookEx(hook, code, wParam, lParam);
            held.Add(key.vkCode);
            if (key.vkCode == VK_BACK && control && !alt) lines.Add("{\"key\":\"word\"}");
            else if (key.vkCode == 0x56 && control && !alt) lines.Add("{\"key\":\"paste\"}");
            else if (key.vkCode == VK_BACK) lines.Add("{\"key\":\"backspace\"}");
            else if (key.vkCode == VK_DELETE) lines.Add("{\"key\":\"delete\"}");
            else if (key.vkCode == VK_RETURN) lines.Add("{\"key\":\"enter\"}");
            else if (key.vkCode == VK_ESCAPE) { }
            // Control alone is a shortcut, never text; Control with Alt is AltGr.
            else if (!control || alt)
            {
                var text = Letters(key);
                if (text.Length > 0) lines.Add("{\"text\":" + Quote(text) + "}");
            }
            return (IntPtr)1;
        }

        /** The person is working elsewhere: keys go where they are meant again, at once. */
        private static void Left()
        {
            if (!typing) return;
            typing = false;
            lines.Add("{\"left\":true}");
        }

        private static IntPtr Mouse(int code, IntPtr wParam, IntPtr lParam)
        {
            int message = wParam.ToInt32();
            if (code >= 0 && typing && (message == WM_LBUTTONDOWN || message == WM_RBUTTONDOWN ||
                message == WM_MBUTTONDOWN || message == WM_XBUTTONDOWN)) Left();
            return CallNextHookEx(mouseHook, code, wParam, lParam);
        }

        private static void Front(IntPtr hook, uint type, IntPtr window, int item, int child, uint thread, uint time)
        {
            Left();
        }

        [STAThread]
        private static int Main(string[] args)
        {
            Console.OutputEncoding = new UTF8Encoding(false);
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
            // "type" and "guard" switch what it does; the end of stdin ends it.
            var stdin = new Thread(() => {
                string line;
                while ((line = Console.In.ReadLine()) != null)
                {
                    if (line != "type" && line != "guard") continue;
                    typing = line == "type";
                    lines.Add(typing ? "{\"typing\":true}" : "{\"typing\":false}");
                }
                Environment.Exit(0);
            });
            stdin.IsBackground = true;
            stdin.Start();
            if (args.Length > 0)
            {
                var parent = Process.GetProcessById(int.Parse(args[0]));
                var watch = new Thread(() => { parent.WaitForExit(); Environment.Exit(0); });
                watch.IsBackground = true;
                watch.Start();
            }
            // args: Nestor's pid, "type" or "guard", the shortcuts, the typing shortcut.
            typing = args.Length > 1 && args[1] == "type";
            if (args.Length > 2)
                foreach (var one in args[2].Split(',')) if (one.Length > 0) guard.Add(one);
            if (args.Length > 3) toggle = args[3];
            caps = (GetKeyState(VK_CAPITAL) & 1) != 0;
            hook = SetWindowsHookEx(WH_KEYBOARD_LL, proc, GetModuleHandle(null), 0);
            mouseHook = SetWindowsHookEx(WH_MOUSE_LL, mouseProc, GetModuleHandle(null), 0);
            SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, IntPtr.Zero, frontProc, 0, 0, 0);
            if (hook == IntPtr.Zero)
            {
                Console.Error.WriteLine("Couldn't catch the keyboard.");
                return 1;
            }
            lines.Add(typing ? "{\"ready\":true,\"typing\":true}" : "{\"ready\":true}");
            MSG msg;
            while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) { }
            UnhookWindowsHookEx(hook);
            if (mouseHook != IntPtr.Zero) UnhookWindowsHookEx(mouseHook);
            return 0;
        }
    }
}
