using System;
using System.ComponentModel;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

internal sealed class DesktopPseudoConsole : IDisposable
{
    private readonly AnonymousPipeServerStream input = new AnonymousPipeServerStream(PipeDirection.Out);
    private readonly AnonymousPipeServerStream output = new AnonymousPipeServerStream(PipeDirection.In);
    private IntPtr console;
    private IntPtr process;

    [StructLayout(LayoutKind.Sequential)]
    private struct Dimensions
    {
        public short X, Y;
        public Dimensions(int columns, int rows) { X = (short)columns; Y = (short)rows; }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct StartupInfo
    {
        public int Size;
        public IntPtr Reserved, Desktop, Title;
        public int X, Y, Width, Height, Columns, Rows, Fill, Flags;
        public short Show, ReservedLength;
        public IntPtr ReservedData, StdInput, StdOutput, StdError, Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo
    {
        public IntPtr Process, Thread;
        public int ProcessId, ThreadId;
    }

    [DllImport("kernel32.dll")]
    private static extern int CreatePseudoConsole(Dimensions size, SafePipeHandle input, SafePipeHandle output, uint flags, out IntPtr console);
    [DllImport("kernel32.dll")]
    private static extern int ResizePseudoConsole(IntPtr console, Dimensions size);
    [DllImport("kernel32.dll")]
    private static extern void ClosePseudoConsole(IntPtr console);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returned);
    [DllImport("kernel32.dll")]
    private static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcessW(string file, StringBuilder args, IntPtr processAttributes, IntPtr threadAttributes, bool inherit,
        uint flags, IntPtr environment, string currentDirectory, ref StartupInfo info, out ProcessInfo process);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcessAsUserW(SafeAccessTokenHandle token, string file, StringBuilder args,
        IntPtr processAttributes, IntPtr threadAttributes, bool inherit, uint flags, IntPtr environment,
        string currentDirectory, ref StartupInfo info, out ProcessInfo process);
    [DllImport("kernel32.dll")] private static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll")] private static extern bool GetExitCodeProcess(IntPtr handle, out uint code);

    public DesktopPseudoConsole(string program, string args, string workingDirectory, int columns, int rows)
    {
        try {
            Marshal.ThrowExceptionForHR(CreatePseudoConsole(new Dimensions(columns, rows), input.ClientSafePipeHandle, output.ClientSafePipeHandle, 0, out console));
            input.DisposeLocalCopyOfClientHandle();
            output.DisposeLocalCopyOfClientHandle();
            Launch(program, args, workingDirectory);
        } catch {
            Dispose();
            throw;
        }
    }

    private void Launch(string program, string args, string workingDirectory)
    {
        IntPtr size = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
        IntPtr list = Marshal.AllocHGlobal(size);
        try {
            if (!InitializeProcThreadAttributeList(list, 1, 0, ref size)) throw new Win32Exception();
            try {
                if (!UpdateProcThreadAttribute(list, 0, (IntPtr)0x00020016, console, (IntPtr)IntPtr.Size, IntPtr.Zero, IntPtr.Zero))
                    throw new Win32Exception();
                var info = new StartupInfo { Size = Marshal.SizeOf(typeof(StartupInfo)), Attributes = list };
                ProcessInfo child;
                var command = new StringBuilder("\"" + program + "\" " + args);
                const uint extendedStartupInfo = 0x00080000;
                using (var token = DesktopTerminalToken.RemoveElevation()) {
                    bool started = token == null ?
                        CreateProcessW(program, command, IntPtr.Zero, IntPtr.Zero, false, extendedStartupInfo, IntPtr.Zero,
                            workingDirectory, ref info, out child) :
                        CreateProcessAsUserW(token, program, command, IntPtr.Zero, IntPtr.Zero, false, extendedStartupInfo, IntPtr.Zero,
                            workingDirectory, ref info, out child);
                    if (!started) throw new Win32Exception();
                }
                process = child.Process;
                CloseHandle(child.Thread);
            } finally { DeleteProcThreadAttributeList(list); }
        } finally { Marshal.FreeHGlobal(list); }
    }

    public System.IO.Stream Output { get { return output; } }
    public Task<uint> WaitForExit()
    {
        return Task.Run(() => {
            uint code;
            return WaitForSingleObject(process, 0xffffffff) == 0 && GetExitCodeProcess(process, out code) ? code : 1;
        });
    }

    public Task Write(string value)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(value);
        return input.WriteAsync(bytes, 0, bytes.Length);
    }

    public void Resize(int columns, int rows)
    {
        if (console != IntPtr.Zero) ResizePseudoConsole(console, new Dimensions(columns, rows));
    }

    public void Stop()
    {
        if (process != IntPtr.Zero) TerminateProcess(process, 1);
    }

    public void Dispose()
    {
        Stop();
        if (process != IntPtr.Zero) { CloseHandle(process); process = IntPtr.Zero; }
        CloseTerminal();
        input.Dispose();
        output.Dispose();
    }

    public void CloseTerminal()
    {
        if (console != IntPtr.Zero) { ClosePseudoConsole(console); console = IntPtr.Zero; }
    }
}
