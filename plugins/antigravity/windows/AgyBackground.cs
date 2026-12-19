// AntiGravity: make an invisible console available to agy.exe AND its own console helpers.
// Windows GUI subsystem. No console of our own, command shell, credential access or settings changes.
// The AGY client inherits the original stdio pipes. The discussion never appears in argv.
using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.ComponentModel;
using System.Text;
using System.Text.RegularExpressions;

[assembly: AssemblyTitle("AntiGravity CLI background launcher")]
[assembly: AssemblyVersion("1.0.2.0")]

internal static class AgyBackground {
    const int UseWindowStyle = 1, UseStandardHandles = 0x100;
    const uint NewConsole = 0x10, Suspended = 4, KillOnClose = 0x2000, Infinite = 0xffffffff;
    const int JobExtendedLimits = 9;

    [StructLayout(LayoutKind.Sequential)]
    struct Startup {
        public int cb;
        public IntPtr reserved, desktop, title;
        public int x, y, width, height, bufferWidth, bufferHeight, fill, flags;
        public short showWindow, reservedSize;
        public IntPtr reserved2, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Child {
        public IntPtr process, thread;
        public int pid, tid;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimits {
        public long processTime, jobTime;
        public uint flags;
        public UIntPtr minWorkingSet, maxWorkingSet;
        public uint maxProcesses;
        public UIntPtr affinity;
        public uint priority, scheduling;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimits {
        public BasicLimits basic;
        public ulong readCount, writeCount, otherCount, readBytes, writeBytes, otherBytes;
        public UIntPtr processMemory, jobMemory, peakProcess, peakJob;
    }

    [DllImport("kernel32.dll", SetLastError=true)]
    static extern IntPtr GetStdHandle(int kind);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    static extern bool CreateProcessW(string exe, StringBuilder commandLine, IntPtr security,
        IntPtr threadSecurity, bool inherit, uint creationFlags, IntPtr environment, string directory,
        ref Startup startup, out Child child);
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, int size);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetExitCodeProcess(IntPtr process, out int code);
    [DllImport("kernel32.dll")]
    static extern bool TerminateProcess(IntPtr process, int code);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    static void Check(bool ok) {
        if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    static IntPtr Pipe(int id) {
        IntPtr h = GetStdHandle(id);
        Check(h != IntPtr.Zero && h != new IntPtr(-1) && SetHandleInformation(h, 1, 1));
        return h;
    }
    static bool Supported(string[] a) {
        if (a.Length < 2 || !Regex.IsMatch(a[0], @"^[A-Za-z]:[\\/]") ||
            !String.Equals(Path.GetFileName(a[0]),"agy.exe",StringComparison.OrdinalIgnoreCase)) return false;
        if (a.Length == 2) return a[1] == "models";
        if (a.Length == 3) return a[1] == "usage" && a[2] == "--json";
        if (a.Length != 14 && a.Length != 16) return false;
        return a[1] == "--agent" && a[2] == "agy-discussion" && a[3] == "--model" &&
            Regex.IsMatch(a[4], @"^[a-z0-9][a-z0-9._-]{1,100}$") &&
            a[5] == "--settings" && a[6].Contains("\"toolPermission\":\"strict\"") &&
            a[6].Contains("\"useG1Credits\":false") && a[6].Contains("\"command(*)\"") &&
            a[7] == "--input-format" && a[8] == "stream-json" && a[9] == "--output-format" &&
            a[10] == "stream-json" && a[11] == "--disable-slash-commands" &&
            a[12] == "--print-timeout" && a[13] == "4m" &&
            (a.Length == 14 || (a[14] == "--conversation" && Regex.IsMatch(a[15],@"^[\w-]{8,100}$")));
    }
    // Quote each argument for a Windows native application, including the JSON settings string.
    static void AppendArgument(StringBuilder line, string value) {
        if (line.Length != 0) line.Append(' ');
        line.Append('"');
        int slashes = 0;
        foreach (char c in value) {
            if (c == '\\') { ++slashes; continue; }
            line.Append('\\', c == '"' ? slashes * 2 + 1 : slashes);
            line.Append(c);
            slashes = 0;
        }
        line.Append('\\', slashes * 2).Append('"');
    }

    static int Main(string[] args) {
        IntPtr job = IntPtr.Zero;
        Child child = new Child();
        bool attached = false;
        try {
            if (!Supported(args)) return 125;
            Startup si = new Startup();
            si.cb = Marshal.SizeOf(typeof(Startup));
            si.flags = UseWindowStyle | UseStandardHandles;
            si.showWindow = 0; // SW_HIDE from creation. No show-then-hide race.
            si.input = Pipe(-10);
            si.output = Pipe(-11);
            si.error = Pipe(-12);
            var line = new StringBuilder();
            foreach (string arg in args) AppendArgument(line, arg);

            // Bind only the newly launched process tree. A cancelled request cannot leave a CLI behind.
            job = CreateJobObjectW(IntPtr.Zero, null);
            Check(job != IntPtr.Zero);
            ExtendedLimits limits = new ExtendedLimits();
            limits.basic.flags = KillOnClose;
            Check(SetInformationJobObject(job, JobExtendedLimits, ref limits, Marshal.SizeOf(typeof(ExtendedLimits))));
            Check(CreateProcessW(args[0], line, IntPtr.Zero, IntPtr.Zero, true,
                NewConsole | Suspended, IntPtr.Zero, null, ref si, out child));
            Check(AssignProcessToJobObject(job, child.process));
            attached = true;
            Check(ResumeThread(child.thread) != Infinite);
            Check(WaitForSingleObject(child.process, Infinite) == 0);
            int code;
            Check(GetExitCodeProcess(child.process, out code));
            return code;
        } catch (Exception ex) {
            try {
                var win = ex as Win32Exception;
                Console.Error.WriteLine("AGY_BACKGROUND_FAILED " + (win == null ? 0 : win.NativeErrorCode));
            } catch {}
            return 126;
        } finally {
            if (!attached && child.process != IntPtr.Zero) TerminateProcess(child.process, 126);
            if (child.thread != IntPtr.Zero) CloseHandle(child.thread);
            if (child.process != IntPtr.Zero) CloseHandle(child.process);
            if (job != IntPtr.Zero) CloseHandle(job);
        }
    }
}
