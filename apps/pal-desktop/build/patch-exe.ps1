# 把版本信息与图标写进 Electron 可执行文件（离线，不依赖 rcedit / Windows SDK）。
#
# 原理：Win32 资源 API（BeginUpdateResource / UpdateResource / EndUpdateResource）。
#   - RT_VERSION(16) 资源 1，语言 0x0409：按 VS_VERSIONINFO 结构手工拼二进制品。
#   - RT_GROUP_ICON(14) 资源 1 + RT_ICON(3) 资源 1..N，语言 0x0409：来自 .ico 的原始图像数据。
# Windows 资源管理器、文件属性、任务栏读到的就是这些。
#
# 用法（通常由 pack.ps1 调用）：
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\build\patch-exe.ps1 `
#     -Exe dist\PAL-win32-x64\PAL.exe -Icon build\icon.ico `
#     -ProductName PAL -FileDescription 'PAL 启动器' -CompanyName PAL -FileVersion 0.0.1

param(
  [Parameter(Mandatory = $true)][string]$Exe,
  [Parameter(Mandatory = $true)][string]$Icon,
  [string]$ProductName = 'PAL',
  [string]$FileDescription = 'PAL 启动器',
  [string]$CompanyName = 'PAL',
  [string]$FileVersion = '0.0.1',
  [string]$ProductVersion = '',
  [string]$InternalName = 'PAL',
  [string]$OriginalFilename = 'PAL.exe',
  [string]$Copyright = ''
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Exe)) { throw "exe 不存在：$Exe" }
if (-not (Test-Path -LiteralPath $Icon)) { throw "ico 不存在：$Icon" }
if (-not $ProductVersion) { $ProductVersion = $FileVersion }

if (-not ('PalExePatcher' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public class PalVersionOptions
{
    public string ProductName;
    public string FileDescription;
    public string CompanyName;
    public string FileVersion;
    public string ProductVersion;
    public string InternalName;
    public string OriginalFilename;
    public string Copyright;
    public int[] Numeric = new int[] { 0, 0, 0, 0 };
}

public static class PalExePatcher
{
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr BeginUpdateResource(string pFileName, bool bDeleteExistingResources);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool UpdateResource(IntPtr hUpdate, IntPtr lpType, IntPtr lpName, ushort wLanguage,
                                      byte[] lpData, uint cbData);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool EndUpdateResource(IntPtr hUpdate, bool fDiscard);

    static readonly ushort EnUs = 0x0409;
    const int RtIcon = 3;
    const int RtGroupIcon = 14;
    const int RtVersion = 16;

    static void Pad4(MemoryStream ms)
    {
        while (ms.Length % 4 != 0) ms.WriteByte(0);
    }

    static byte[] U16(int v)
    {
        return new byte[] { (byte)(v & 0xFF), (byte)((v >> 8) & 0xFF) };
    }

    // VS_VERSIONINFO 的通用节点：wLength 先占位，最后回填。
    static byte[] Node(string key, ushort valueLength, ushort type, byte[] value, byte[][] children,
                       bool padAfterValue = true)
    {
        using (var ms = new MemoryStream())
        {
            ms.WriteByte(0);
            ms.WriteByte(0);
            var vl = U16(valueLength); ms.Write(vl, 0, 2);
            var ty = U16(type); ms.Write(ty, 0, 2);
            var k = Encoding.Unicode.GetBytes(key + "\0");
            ms.Write(k, 0, k.Length);
            Pad4(ms);
            if (value != null)
            {
                ms.Write(value, 0, value.Length);
                if (padAfterValue) Pad4(ms);
            }
            if (children != null)
            {
                foreach (var c in children)
                {
                    ms.Write(c, 0, c.Length);
                    Pad4(ms);
                }
            }
            var data = ms.ToArray();
            if (data.Length > 0xFFFF) throw new Exception("VS_VERSIONINFO 节点过大：" + key);
            data[0] = (byte)(data.Length & 0xFF);
            data[1] = (byte)((data.Length >> 8) & 0xFF);
            return data;
        }
    }

    static byte[] StrNode(string key, string value)
    {
        var k = Encoding.Unicode.GetBytes(key + "\0");
        var v = Encoding.Unicode.GetBytes(value + "\0");
        using (var ms = new MemoryStream())
        {
            ms.WriteByte(0);
            ms.WriteByte(0);
            var vl = U16(value.Length + 1); ms.Write(vl, 0, 2);
            var ty = U16(1); ms.Write(ty, 0, 2);
            ms.Write(k, 0, k.Length);
            Pad4(ms);
            ms.Write(v, 0, v.Length);
            var data = ms.ToArray();
            data[0] = (byte)(data.Length & 0xFF);
            data[1] = (byte)((data.Length >> 8) & 0xFF);
            return data;
        }
    }

    static byte[] FixedInfo(int[] v)
    {
        using (var ms = new MemoryStream())
        using (var bw = new BinaryWriter(ms))
        {
            bw.Write(0xFEEF04BDu);
            bw.Write(0x00010000u);
            bw.Write((uint)((v[0] << 16) | (v[1] & 0xFFFF)));
            bw.Write((uint)((v[2] << 16) | (v[3] & 0xFFFF)));
            bw.Write((uint)((v[0] << 16) | (v[1] & 0xFFFF)));
            bw.Write((uint)((v[2] << 16) | (v[3] & 0xFFFF)));
            bw.Write(0x0000003Fu); // dwFileFlagsMask
            bw.Write(0u);          // dwFileFlags
            bw.Write(0x00040004u); // VOS_NT_WINDOWS32
            bw.Write(1u);          // VFT_APP
            bw.Write(0u);          // subtype
            bw.Write(0u);
            bw.Write(0u);
            return ms.ToArray();
        }
    }

    static byte[] BuildVersion(PalVersionOptions o)
    {
        var entries = new List<byte[]>();
        AddString(entries, "CompanyName", o.CompanyName);
        AddString(entries, "FileDescription", o.FileDescription);
        AddString(entries, "FileVersion", o.FileVersion);
        AddString(entries, "InternalName", o.InternalName);
        AddString(entries, "LegalCopyright", o.Copyright);
        AddString(entries, "OriginalFilename", o.OriginalFilename);
        AddString(entries, "ProductName", o.ProductName);
        AddString(entries, "ProductVersion", o.ProductVersion);

        var stringTable = Node("040904b0", 0, 1, null, entries.ToArray());
        var stringFileInfo = Node("StringFileInfo", 0, 1, null, new byte[][] { stringTable });

        var translation = new byte[] { 0x09, 0x04, 0xB0, 0x04 }; // lang 0x0409, codepage 0x04B0
        var varNode = Node("Translation", 4, 0, translation, null, false);
        var varFileInfo = Node("VarFileInfo", 0, 1, null, new byte[][] { varNode });

        return Node("VS_VERSION_INFO", 52, 0, FixedInfo(o.Numeric),
                    new byte[][] { stringFileInfo, varFileInfo });
    }

    static void AddString(List<byte[]> entries, string key, string value)
    {
        if (!string.IsNullOrEmpty(value)) entries.Add(StrNode(key, value));
    }

    static byte[][] ReadIco(string path, out byte[] group)
    {
        var ico = File.ReadAllBytes(path);
        if (ico.Length < 6 || BitConverter.ToUInt16(ico, 0) != 0 || BitConverter.ToUInt16(ico, 2) != 1)
            throw new Exception("不是合法的 .ico：" + path);
        int count = BitConverter.ToUInt16(ico, 4);
        var images = new byte[count][];
        using (var g = new MemoryStream())
        using (var bw = new BinaryWriter(g))
        {
            bw.Write((ushort)0);
            bw.Write((ushort)1);
            bw.Write((ushort)count);
            for (int i = 0; i < count; i++)
            {
                int e = 6 + i * 16;
                byte w = ico[e], h = ico[e + 1], color = ico[e + 2], reserved = ico[e + 3];
                ushort planes = BitConverter.ToUInt16(ico, e + 4);
                ushort bits = BitConverter.ToUInt16(ico, e + 6);
                int size = (int)BitConverter.ToUInt32(ico, e + 8);
                int offset = (int)BitConverter.ToUInt32(ico, e + 12);
                if (offset < 0 || size < 0 || offset + size > ico.Length)
                    throw new Exception("ico 数据越界：" + path);
                var data = new byte[size];
                Buffer.BlockCopy(ico, offset, data, 0, size);
                images[i] = data;

                bw.Write(w);
                bw.Write(h);
                bw.Write(color);
                bw.Write(reserved);
                bw.Write(planes);
                bw.Write(bits);
                bw.Write((uint)size);
                bw.Write((ushort)(i + 1)); // nID
            }
            group = g.ToArray();
        }
        return images;
    }

    static void Write(IntPtr h, int type, int name, byte[] data)
    {
        if (!UpdateResource(h, new IntPtr(type), new IntPtr(name), EnUs, data, (uint)data.Length))
            throw new Exception(string.Format("UpdateResource 失败 type={0} name={1} err={2}",
                                              type, name, Marshal.GetLastWin32Error()));
    }

    // 返回写入的资源摘要，供调用方打印/断言。
    public static string Patch(string exe, string ico, PalVersionOptions o)
    {
        var version = BuildVersion(o);
        byte[] group;
        var icons = ReadIco(ico, out group);

        IntPtr h = BeginUpdateResource(exe, false);
        if (h == IntPtr.Zero)
            throw new Exception("BeginUpdateResource 失败（exe 是否正在运行？）: " + Marshal.GetLastWin32Error());
        bool committed = false;
        try
        {
            Write(h, RtVersion, 1, version);
            Write(h, RtGroupIcon, 1, group);
            for (int i = 0; i < icons.Length; i++) Write(h, RtIcon, i + 1, icons[i]);
            if (!EndUpdateResource(h, false))
                throw new Exception("EndUpdateResource 失败: " + Marshal.GetLastWin32Error());
            committed = true;
            return string.Format("version={0}B group={1}B icons={2}", version.Length, group.Length, icons.Length);
        }
        finally
        {
            if (!committed) EndUpdateResource(h, true);
        }
    }
}
'@
}

$numeric = @(0, 0, 0, 0)
$parts = $FileVersion.Split('.')
for ($i = 0; $i -lt [Math]::Min(4, $parts.Count); $i++) {
  $n = 0
  if (-not [int]::TryParse($parts[$i], [ref]$n)) { throw "版本号不合法：$FileVersion" }
  $numeric[$i] = $n
}

$opts = New-Object PalVersionOptions
$opts.ProductName = $ProductName
$opts.FileDescription = $FileDescription
$opts.CompanyName = $CompanyName
$opts.FileVersion = $FileVersion
$opts.ProductVersion = $ProductVersion
$opts.InternalName = $InternalName
$opts.OriginalFilename = $OriginalFilename
$opts.Copyright = $Copyright
$opts.Numeric = [int[]]$numeric

$summary = [PalExePatcher]::Patch($Exe, $Icon, $opts)
Write-Host "resources: $summary"

# 自查：属性页字段必须真的读得到，读不到就失败，不假装成功。
$vi = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($Exe)
$checks = [ordered]@{
  ProductName     = $ProductName
  FileDescription = $FileDescription
  CompanyName     = $CompanyName
  FileVersion     = $FileVersion
  ProductVersion  = $ProductVersion
  OriginalFilename = $OriginalFilename
}
foreach ($k in $checks.Keys) {
  $actual = $vi.$k
  if ($actual -ne $checks[$k]) {
    throw "资源写入后 $k 期望 '$($checks[$k])'，实际 '$actual'"
  }
}

Write-Host ("verified: {0} / {1} / {2} / {3}" -f $vi.ProductName, $vi.FileDescription, $vi.CompanyName, $vi.FileVersion)
