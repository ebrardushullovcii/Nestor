using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// Two jobs. "guard", for a whole call: the system gives a shortcut's press to
// Nestor but its release to the app in front, so a page would see the key.
// The release is kept here. "type", while typing to Nestor: keys are caught
// before any app gets them, and their letters go out on stdout, one JSON line
// each. Modifier and lock keys, and keys pressed with Alt and Shift together,
// still reach the system. It stops when stdin closes or Nestor (the pid in
// args) is gone.
namespace Nestor.KeyCatcher
{
    internal static class Program
    {
        private const int WH_KEYBOARD_LL = 13;
        private const int WM_KEYDOWN = 0x0100, WM_KEYUP = 0x0101, WM_SYSKEYDOWN = 0x0104, WM_SYSKEYUP = 0x0105;
        private const int VK_BACK = 0x08, VK_RETURN = 0x0D, VK_ESCAPE = 0x1B, VK_DELETE = 0x2E;
        private const int VK_SHIFT = 0x10, VK_CONTROL = 0x11, VK_MENU = 0x12, VK_CAPITAL = 0x14;

        [StructLayout(LayoutKind.Sequential)]
        private struct KBDLLHOOKSTRUCT { public int vkCode; public int scanCode; public int flags; public int time; public IntPtr extra; }

        private delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);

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

        [StructLayout(LayoutKind.Sequential)]
        private struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y; }

        private static readonly HookProc proc = Hook;
        private static readonly HashSet<int> held = new HashSet<int>();
        private static readonly BlockingCollection<string> lines = new BlockingCollection<string>();
        private static IntPtr hook;
        /** "vk:modifiers" of Nestor's shortcuts; modifiers 1 Alt, 2 Shift, 4 Control, 8 Windows. */
        private static readonly HashSet<string> guard = new HashSet<string>();
        private static bool typing;

        private static bool Down(int key) { return (GetAsyncKeyState(key) & 0x8000) != 0; }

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
            if ((GetKeyState(VK_CAPITAL) & 1) != 0) state[VK_CAPITAL] = 0x01;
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
            if (Passes(key.vkCode)) return CallNextHookEx(hook, code, wParam, lParam);
            if (up) return held.Remove(key.vkCode) ? (IntPtr)1 : CallNextHookEx(hook, code, wParam, lParam);
            if (!down) return CallNextHookEx(hook, code, wParam, lParam);
            bool alt = Down(VK_MENU), shift = Down(VK_SHIFT), control = Down(VK_CONTROL);
            bool windows = Down(0x5B) || Down(0x5C);
            int mods = (alt ? 1 : 0) | (shift ? 2 : 0) | (control ? 4 : 0) | (windows ? 8 : 0);
            held.Remove(key.vkCode);
            // A shortcut of Nestor's: the system takes the press, and its release is kept here.
            if (guard.Contains(key.vkCode + ":" + mods))
            {
                held.Add(key.vkCode);
                return CallNextHookEx(hook, code, wParam, lParam);
            }
            // Only shortcuts are guarded, or Nestor's others and the system's with the Windows key while typing.
            if (!typing || alt && shift && !control || windows) return CallNextHookEx(hook, code, wParam, lParam);
            held.Add(key.vkCode);
            if (key.vkCode == VK_BACK) lines.Add("{\"key\":\"backspace\"}");
            else if (key.vkCode == VK_DELETE) lines.Add("{\"key\":\"delete\"}");
            else if (key.vkCode == VK_RETURN) lines.Add("{\"key\":\"enter\"}");
            else if (key.vkCode == VK_ESCAPE) lines.Add("{\"key\":\"escape\"}");
            // Control alone is a shortcut, never text; Control with Alt is AltGr.
            else if (!control || alt)
            {
                var text = Letters(key);
                if (text.Length > 0) lines.Add("{\"text\":" + Quote(text) + "}");
            }
            return (IntPtr)1;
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
            var stdin = new Thread(() => {
                Console.OpenStandardInput().ReadByte();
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
            // args: Nestor's pid, "type" or "guard", the shortcuts.
            typing = args.Length > 1 && args[1] == "type";
            if (args.Length > 2)
                foreach (var one in args[2].Split(',')) if (one.Length > 0) guard.Add(one);
            hook = SetWindowsHookEx(WH_KEYBOARD_LL, proc, GetModuleHandle(null), 0);
            if (hook == IntPtr.Zero)
            {
                Console.Error.WriteLine("Couldn't catch the keyboard.");
                return 1;
            }
            lines.Add("{\"ready\":true}");
            MSG msg;
            while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) { }
            UnhookWindowsHookEx(hook);
            return 0;
        }
    }
}
