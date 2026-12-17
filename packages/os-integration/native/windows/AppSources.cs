using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

namespace Nestor.CallAudio
{
    internal sealed class AppSource
    {
        internal int Pid;
        internal long Started;
        internal string Identity, Label;
        internal string Id;

        delegate bool VisitWindow(IntPtr window, IntPtr state);
        [DllImport("user32.dll")] static extern bool EnumWindows(VisitWindow visit, IntPtr state);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextLength(IntPtr window);

        // Save an opaque key, never a window title, executable path or reusable PID alone.
        static string Key(string path)
        {
            using (var hash = SHA256.Create())
            {
                var bytes = hash.ComputeHash(Encoding.UTF8.GetBytes(path.ToUpperInvariant()));
                return "win." + BitConverter.ToString(bytes).Replace("-", "");
            }
        }

        static AppSource Inspect(Process process)
        {
            var path = process.MainModule.FileName;
            var label = FileVersionInfo.GetVersionInfo(path).FileDescription;
            if (String.IsNullOrWhiteSpace(label)) label = Path.GetFileNameWithoutExtension(path);
            return new AppSource {
                Identity = Key(path), Label = label.Trim(), Pid = process.Id,
                Started = process.StartTime.ToFileTimeUtc()
            };
        }

        internal static List<AppSource> List(int host)
        {
            var ids = new HashSet<int>();
            EnumWindows(delegate(IntPtr window, IntPtr state) {
                int pid;
                GetWindowThreadProcessId(window, out pid);
                if (pid > 0 && pid != host && IsWindowVisible(window) && GetWindowTextLength(window) > 0)
                    ids.Add(pid);
                return true;
            }, IntPtr.Zero);
            var apps = new List<AppSource>();
            foreach (int pid in ids)
            {
                try
                {
                    using (var process = Process.GetProcessById(pid)) apps.Add(Inspect(process));
                }
                // A window can close during enumeration, or belong to an elevated app.
                catch (ArgumentException) { }
                catch (InvalidOperationException) { }
                catch (Win32Exception) { }
                catch (IOException) { }
            }
            Distinguish(apps);
            return apps;
        }

        internal static void Distinguish(List<AppSource> apps)
        {
            foreach (var group in apps.GroupBy(app => app.Identity))
            {
                foreach (var app in group)
                {
                    app.Id = app.Identity;
                    if (group.Count() == 1) continue;
                    // Separate instances of the same executable cannot be selected by path alone.
                    app.Id += "." + app.Pid + "." + app.Started;
                    app.Label += " (" + app.Pid + ")";
                }
            }
        }

        internal Process Open()
        {
            var process = Process.GetProcessById(Pid);
            // Hold the process handle until capture stops and revalidate after enumeration.
            var handle = process.Handle;
            if (process.HasExited || process.StartTime.ToFileTimeUtc() != Started ||
                Key(process.MainModule.FileName) != Identity)
                throw new InvalidOperationException("Application changed.");
            return process;
        }
    }
}
