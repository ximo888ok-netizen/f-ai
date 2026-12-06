using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

internal static class DesktopTerminalToken
{
    [StructLayout(LayoutKind.Sequential)]
    private struct SidAndAttributes { public IntPtr Sid; public int Attributes; }

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool CreateRestrictedToken(IntPtr token, uint flags, int disabledCount,
        ref SidAndAttributes disabled, int deleteCount, IntPtr deleted, int restrictedCount, IntPtr restricted,
        out SafeAccessTokenHandle result);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool SetTokenInformation(SafeAccessTokenHandle token, int type, IntPtr information, int size);

    public static SafeAccessTokenHandle RemoveElevation()
    {
        using (var identity = WindowsIdentity.GetCurrent(TokenAccessLevels.MaximumAllowed)) {
            if (!new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator)) return null;
            var administrators = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
            var bytes = new byte[administrators.BinaryLength];
            administrators.GetBinaryForm(bytes, 0);
            IntPtr sid = Marshal.AllocHGlobal(bytes.Length);
            try {
                Marshal.Copy(bytes, 0, sid, bytes.Length);
                var disabled = new SidAndAttributes { Sid = sid };
                SafeAccessTokenHandle token;
                if (!CreateRestrictedToken(identity.Token, 1, 1, ref disabled, 0, IntPtr.Zero, 0, IntPtr.Zero, out token))
                    throw new Win32Exception();
                try { SetMediumIntegrity(token); return token; }
                catch { token.Dispose(); throw; }
            } finally { Marshal.FreeHGlobal(sid); }
        }
    }

    private static void SetMediumIntegrity(SafeAccessTokenHandle token)
    {
        var sid = new SecurityIdentifier("S-1-16-8192");
        var bytes = new byte[sid.BinaryLength];
        sid.GetBinaryForm(bytes, 0);
        int header = Marshal.SizeOf(typeof(SidAndAttributes));
        IntPtr buffer = Marshal.AllocHGlobal(header + bytes.Length);
        try {
            IntPtr value = IntPtr.Add(buffer, header);
            Marshal.Copy(bytes, 0, value, bytes.Length);
            Marshal.StructureToPtr(new SidAndAttributes { Sid = value, Attributes = 0x20 }, buffer, false);
            if (!SetTokenInformation(token, 25, buffer, header + bytes.Length)) throw new Win32Exception();
        } finally { Marshal.FreeHGlobal(buffer); }
    }
}
