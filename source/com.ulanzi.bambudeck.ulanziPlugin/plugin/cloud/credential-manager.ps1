param([ValidateSet('get','put','remove')][string]$Operation)
$ErrorActionPreference = 'Stop'
try {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class BambuDeckCredential {
    private const string Target = "BambuDeck.Cloud";
    private const uint Generic = 1;
    private const int Missing = 1168;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct Credential {
        public uint Flags, Type;
        [MarshalAs(UnmanagedType.LPWStr)] public string TargetName;
        [MarshalAs(UnmanagedType.LPWStr)] public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint BlobSize;
        public IntPtr Blob;
        public uint Persist, AttributeCount;
        public IntPtr Attributes;
        [MarshalAs(UnmanagedType.LPWStr)] public string TargetAlias;
        [MarshalAs(UnmanagedType.LPWStr)] public string UserName;
    }

    [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool Read(string target, uint type, uint flags, out IntPtr pointer);

    [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool Write(ref Credential credential, uint flags);

    [DllImport("advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool Delete(string target, uint type, uint flags);

    [DllImport("advapi32.dll", EntryPoint = "CredFree")]
    private static extern void Free(IntPtr pointer);

    public static int Get() {
        IntPtr item;
        if (!Read(Target, Generic, 0, out item)) return Marshal.GetLastWin32Error() == Missing ? 3 : 1;
        try {
            Credential credential = (Credential)Marshal.PtrToStructure(item, typeof(Credential));
            if (credential.BlobSize == 0 || credential.BlobSize > 2560) return 1;
            byte[] blob = new byte[credential.BlobSize];
            try {
                Marshal.Copy(credential.Blob, blob, 0, blob.Length);
                Console.WriteLine(Convert.ToBase64String(blob));
                return 0;
            } finally {
                Array.Clear(blob, 0, blob.Length);
            }
        } finally {
            Free(item);
        }
    }

    public static int Put() {
        byte[] blob = Convert.FromBase64String(Console.ReadLine() ?? "");
        if (blob.Length == 0 || blob.Length > 2560) return 1;
        GCHandle pinned = GCHandle.Alloc(blob, GCHandleType.Pinned);
        try {
            Credential value = new Credential();
            value.Type = Generic;
            value.TargetName = Target;
            value.UserName = "BambuDeck";
            value.Persist = 2;
            value.BlobSize = (uint)blob.Length;
            value.Blob = pinned.AddrOfPinnedObject();
            return Write(ref value, 0) ? 0 : 1;
        } finally {
            Array.Clear(blob, 0, blob.Length);
            pinned.Free();
        }
    }

    public static int Remove() {
        return Delete(Target, Generic, 0) || Marshal.GetLastWin32Error() == Missing ? 0 : 1;
    }
}
'@
    switch ($Operation) {
        'get' { exit ([BambuDeckCredential]::Get()) }
        'put' { exit ([BambuDeckCredential]::Put()) }
        'remove' { exit ([BambuDeckCredential]::Remove()) }
    }
} catch {
    exit 1
}
