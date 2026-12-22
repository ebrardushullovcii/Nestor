using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace Nestor.CallAudio
{
    internal static class Program
    {
        [MTAThread]
        static int Main(string[] args)
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            string problem = "Could not list running apps.";
            try
            {
                var apps = AppSource.List(Int32.Parse(args[1]));
                if (args[0] == "--list")
                {
                    var options = apps.Select(app => new { id = app.Id, label = app.Label }).ToArray();
                    Console.Write(new JavaScriptSerializer().Serialize(options));
                    return 0;
                }
                problem = "The chosen app isn't open.";
                var source = apps.SingleOrDefault(app => app.Id == args[0]);
                if (source == null)
                {
                    Console.Error.WriteLine(problem);
                    return 1;
                }
                using (var process = source.Open())
                {
                    problem = "Can't hear the chosen app.";
                    var parent = new Thread(() => {
                        if (Console.OpenStandardInput().ReadByte() < 0) Environment.Exit(0);
                    });
                    parent.IsBackground = true;
                    parent.Start();
                    Listen(process);
                    problem = "The chosen app was closed.";
                }
            }
            catch (Exception error)
            {
                if (error is UnauthorizedAccessException || error.HResult == unchecked((int)0x80070005))
                {
                    Console.Error.WriteLine("Permission denied for the selected application's audio.");
                    return 77;
                }
                // The first line is for the person, the rest for the log.
                problem += "\n0x" + error.HResult.ToString("X8") + " " + error.Message;
            }
            Console.Error.WriteLine(problem);
            return 1;
        }

        const uint Loopback = 0x20000, EventCallback = 0x40000, AutoConvertPcm = 0x80000000;
        static void Listen(Process process)
        {
            var client = new Activation().Open(process.Id);
            if (process.HasExited) return;
            var format = new WaveFormat { Tag = 1, Channels = 1, Rate = 16000,
                ByteRate = 32000, Alignment = 2, Bits = 16 };
            client.Initialize(0, Loopback | EventCallback | AutoConvertPcm, 0, 0, ref format, IntPtr.Zero);
            var iid = typeof(IAudioCaptureClient).GUID;
            object service;
            client.GetService(ref iid, out service);
            var capture = (IAudioCaptureClient)service;
            int frames;
            client.GetBufferSize(out frames);
            var output = new Samples(frames);
            using (var signal = new AutoResetEvent(false))
            using (var pipe = Console.OpenStandardOutput())
            {
                client.SetEventHandle(signal.SafeWaitHandle.DangerousGetHandle());
                client.Start();
                try
                {
                    while (!process.HasExited)
                    {
                        signal.WaitOne(300);
                        int available;
                        capture.GetNextPacketSize(out available);
                        while (available > 0 && !process.HasExited)
                        {
                            int count, flags;
                            IntPtr data;
                            capture.GetBuffer(out data, out count, out flags, IntPtr.Zero, IntPtr.Zero);
                            try { output.Copy(data, count, (flags & 2) != 0); }
                            finally { capture.ReleaseBuffer(count); }
                            output.Write(pipe, count);
                            capture.GetNextPacketSize(out available);
                        }
                    }
                }
                finally { client.Stop(); }
            }
        }
    }

    // Match the macOS adapter's little-endian mono Float32 stream without per-packet allocations.
    internal sealed class Samples
    {
        readonly short[] pcm;
        readonly float[] audio;
        readonly byte[] bytes;
        internal Samples(int frames)
        {
            pcm = new short[frames];
            audio = new float[frames];
            bytes = new byte[frames * 4];
        }
        internal void Copy(IntPtr data, int count, bool silent)
        {
            if (silent) Array.Clear(audio, 0, count);
            else
            {
                Marshal.Copy(data, pcm, 0, count);
                for (int i = 0; i < count; i++) audio[i] = pcm[i] / 32768f;
            }
        }
        internal void Write(Stream stream, int count)
        {
            Buffer.BlockCopy(audio, 0, bytes, 0, count * 4);
            stream.Write(bytes, 0, count * 4);
        }
    }
}
