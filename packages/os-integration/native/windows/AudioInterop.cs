// WASAPI process loopback, Windows build 20348+. Keep COM methods in SDK vtable order.
using System;
using System.Runtime.InteropServices;
using System.Threading;

namespace Nestor.CallAudio
{
    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IAudioClient
    {
        void Initialize(int mode, uint flags, long duration, long period, ref WaveFormat format, IntPtr session);
        void GetBufferSize(out int frames);
        void GetStreamLatency(out long latency);
        void GetCurrentPadding(out int frames);
        void IsFormatSupported(int mode, IntPtr format, IntPtr closest);
        void GetMixFormat(out IntPtr format);
        void GetDevicePeriod(out long normal, out long minimum);
        void Start();
        void Stop();
        void Reset();
        void SetEventHandle(IntPtr handle);
        void GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }

    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    public struct WaveFormat
    {
        public ushort Tag, Channels;
        public int Rate, ByteRate;
        public ushort Alignment, Bits, Extra;
    }

    [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IAudioCaptureClient
    {
        void GetBuffer(out IntPtr data, out int frames, out int flags, IntPtr position, IntPtr timestamp);
        void ReleaseBuffer(int frames);
        void GetNextPacketSize(out int frames);
    }

    [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IActivation
    {
        void GetActivateResult(out int result, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }

    [ComVisible(true), Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface ICompletion
    {
        [PreserveSig] int ActivateCompleted(IActivation operation);
    }

    // x64 PROPVARIANT holding a VT_BLOB. The blob contains AUDIOCLIENT_ACTIVATION_PARAMS.
    [StructLayout(LayoutKind.Explicit, Size = 24)]
    internal struct ActivationBlob
    {
        [FieldOffset(0)] public ushort Type;
        [FieldOffset(8)] public int Size;
        [FieldOffset(16)] public IntPtr Data;
    }

    // WASAPI dispatches completion on a worker thread and requires an agile callback.
    [ComVisible(true), Guid("94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IAgileObject { }

    [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
    public sealed class Activation : ICompletion, IAgileObject
    {
        [DllImport("Mmdevapi.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        static extern int ActivateAudioInterfaceAsync(string device, ref Guid iid,
            ref ActivationBlob options, ICompletion callback, out IActivation operation);

        readonly ManualResetEvent ready = new ManualResetEvent(false);
        IAudioClient client;
        Exception failure;

        public int ActivateCompleted(IActivation operation)
        {
            try
            {
                int result;
                object service;
                operation.GetActivateResult(out result, out service);
                Marshal.ThrowExceptionForHR(result);
                client = (IAudioClient)service;
            }
            catch (Exception error) { failure = error; }
            finally { ready.Set(); }
            return 0;
        }

        public IAudioClient Open(int pid)
        {
            // Process loopback (1), PID, INCLUDE_TARGET_PROCESS_TREE (0).
            // No default device is opened, even when activation fails.
            var data = GCHandle.Alloc(new int[] { 1, pid, 0 }, GCHandleType.Pinned);
            try
            {
                var blob = new ActivationBlob { Type = 65, Size = 12, Data = data.AddrOfPinnedObject() };
                var iid = typeof(IAudioClient).GUID;
                IActivation operation;
                Marshal.ThrowExceptionForHR(ActivateAudioInterfaceAsync(
                    @"VAD\Process_Loopback", ref iid, ref blob, this, out operation));
                if (!ready.WaitOne(6000)) throw new TimeoutException();
                GC.KeepAlive(operation);
                if (failure != null) throw failure;
                return client;
            }
            finally { data.Free(); }
        }
    }
}
