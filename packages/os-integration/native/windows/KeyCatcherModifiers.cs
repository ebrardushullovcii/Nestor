using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace Nestor.KeyCatcher
{
    internal static partial class Program
    {
        private const int Alt = 1, Shift = 2, Control = 4, Windows = 8;
        private const int RightAlt = 0xA5, LeftControl = 0xA2;
        private const int WM_MOUSEWHEEL = 0x020A, WM_MOUSEHWHEEL = 0x020E;
        private const uint WAIT_MS = 300;
        private static readonly IntPtr replayTag = new IntPtr(0x4E535452);
        private static volatile bool hiding;
        // Only the hook thread touches these. Keep both sides, in press order.
        private static readonly List<KBDLLHOOKSTRUCT> pending = new List<KBDLLHOOKSTRUCT>();
        private static readonly bool[] shortcutPrefixes = new bool[16];
        // Once Nestor takes a key, letting go must not replay its modifiers.
        private static bool usedByNestor;
        private static IntPtr modifierTimer;

        private static void AddShortcut(string id)
        {
            guard.Add(id);
            int set;
            if (!int.TryParse(id.Substring(id.IndexOf(':') + 1), out set)) return;
            // Shift first goes straight through for capitals.
            for (int i = 1; i < shortcutPrefixes.Length; i++)
                if (i != Shift && (i & set) == i) shortcutPrefixes[i] = true;
        }

        private static int Bit(int key)
        {
            switch (key)
            {
                case VK_MENU: case 0xA4: case RightAlt: return Alt;
                case VK_SHIFT: case 0xA0: case 0xA1: return Shift;
                case VK_CONTROL: case LeftControl: case 0xA3: return Control;
                case 0x5B: case 0x5C: return Windows;
                default: return 0;
            }
        }

        private static int VisibleModifiers()
        {
            return (Down(VK_MENU) ? Alt : 0) | (Down(VK_SHIFT) ? Shift : 0) |
                (Down(VK_CONTROL) ? Control : 0) | (Down(0x5B) || Down(0x5C) ? Windows : 0);
        }

        private static int HiddenModifiers()
        {
            int bits = 0;
            foreach (var key in pending) bits |= Bit(key.vkCode);
            return bits;
        }

        private static void CancelModifierTimer()
        {
            if (modifierTimer != IntPtr.Zero) KillTimer(IntPtr.Zero, modifierTimer);
            modifierTimer = IntPtr.Zero;
        }

        private static void UseModifiers(int visible)
        {
            usedByNestor = pending.Count != 0;
            CancelModifierTimer();
            // Only an Alt or Windows key that Windows saw can open a menu.
            if ((visible & (Alt | Windows)) != 0 && (visible & Control) == 0) Mask();
        }

        private static void AfterRelease()
        {
            if (pending.Count != 0) return;
            CancelModifierTimer();
            usedByNestor = false;
            if (stopping || !hiding)
                PostThreadMessage(mainThread, stopping ? WM_FINISH : WM_MOUSE_MODE, IntPtr.Zero, IntPtr.Zero);
        }

        private static bool KeepModifier(KBDLLHOOKSTRUCT key, bool down)
        {
            if (!hiding && pending.Count == 0) return false;
            int vk = key.vkCode, bit = Bit(vk);
            // On AltGr layouts Windows adds a Left Control with scan code 0x21D.
            if (bit == 0 || vk == RightAlt || (vk == LeftControl && key.scanCode == 0x21D))
                return down && !usedByNestor && ReplayBefore(key);
            for (int i = 0; i < pending.Count; i++)
            {
                if (pending[i].vkCode != vk) continue;
                if (down) return true; // repeat
                if (!usedByNestor && !typing) return ReplayBefore(key);
                pending.RemoveAt(i);
                AfterRelease();
                return true;
            }
            // A visible press stays visible through repeats and release, even after "hide".
            if (!down || Down(vk)) return !usedByNestor && ReplayBefore(key);
            int pressed = VisibleModifiers() | HiddenModifiers() | bit;
            if (stopping || !hiding || (!typing && !shortcutPrefixes[pressed]))
                return !usedByNestor && ReplayBefore(key);
            pending.Add(key);
            CancelModifierTimer();
            if (typing) usedByNestor = true;
            // One held key may be push-to-talk. A chord can wait for its letter.
            if (!usedByNestor && pending.Count == 1 && pressed == bit)
                modifierTimer = SetTimer(IntPtr.Zero, IntPtr.Zero, WAIT_MS, IntPtr.Zero);
            return true;
        }

        private static INPUT Keyboard(KBDLLHOOKSTRUCT key)
        {
            var input = new INPUT { type = 1 };
            input.u.key.vk = (ushort)key.vkCode;
            input.u.key.scan = (ushort)key.scanCode;
            input.u.key.flags = (uint)((key.flags & 1) | ((key.flags & 0x80) != 0 ? 2 : 0));
            if (key.vkCode == 0xE7) { input.u.key.vk = 0; input.u.key.flags |= 4; }
            return input;
        }

        private static bool Send(INPUT[] inputs)
        {
            for (int i = 0; i < inputs.Length; i++)
                inputs[i].u.key.extra = replayTag;
            return SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))) == inputs.Length;
        }

        // SendInput queues behind the key being handled. Include that key
        // in the batch and keep the original, or it beats its modifiers.
        private static bool Replay(INPUT? next = null)
        {
            var inputs = new INPUT[pending.Count + (next.HasValue ? 1 : 0)];
            for (int i = 0; i < pending.Count; i++) inputs[i] = Keyboard(pending[i]);
            if (next.HasValue) inputs[pending.Count] = next.Value;
            pending.Clear();
            AfterRelease();
            return Send(inputs);
        }

        private static bool ReplayBefore(KBDLLHOOKSTRUCT key)
        {
            return pending.Count != 0 && Replay(Keyboard(key));
        }
    }
}
