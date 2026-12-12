# 产出 dist\PAL-win32-x64\PAL.exe：离线、可重复、整目录拷走即可运行。
#
# 做的事：
#   1. 必要时用 build\make-icon.ps1 重新生成 build\icon.ico / build\icon.png（System.Drawing，不联网）。
#   2. 清空 dist，复制 node_modules\electron\dist，electron.exe 改名 PAL.exe。
#   3. 把运行所需文件放进 resources\app（白名单，不带 node_modules / test / tools / 文档）。
#   4. 用 build\patch-exe.ps1 写 RT_VERSION 与图标资源，并当场校验属性与图标可被系统读出。
#
# 用法：
#   npm run pack
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\pack.ps1
#
# 本脚本不访问网络；不依赖 electron-builder / rcedit / Windows SDK。

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$distRoot = Join-Path $root 'dist'
$outDir = Join-Path $distRoot 'PAL-win32-x64'
$electronDist = Join-Path $root 'node_modules\electron\dist'
$build = Join-Path $root 'build'

function Invoke-Robocopy([string]$source, [string]$target, [string[]]$extra = @()) {
  $roboArgs = @($source, $target, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP') + $extra
  & robocopy @roboArgs | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "robocopy 失败（exit $LASTEXITCODE）：$source -> $target" }
}

function Get-PsHostExe {
  $winPs = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  if (Test-Path $winPs) { return $winPs }
  $cmd = Get-Command pwsh -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  throw '找不到 powershell.exe / pwsh。'
}

if (-not (Test-Path (Join-Path $electronDist 'electron.exe'))) {
  throw "Electron 没装好：$electronDist\electron.exe 不存在。先 npm install。"
}

$pkg = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$version = $pkg.version
$productName = if ($pkg.productName) { $pkg.productName } else { 'PAL' }
$company = 'PAL'
if ($pkg.author) {
  if ($pkg.author -is [string]) { $company = $pkg.author }
  elseif ($pkg.author.name) { $company = $pkg.author.name }
}
$fileDescription = "$productName 启动器"
$copyright = "© $(Get-Date -Format yyyy) $company"

# ---- 图标：缺失或脚本更新过就重新生成，保证 ico 与代码一致 ----
$ico = Join-Path $build 'icon.ico'
$iconPng = Join-Path $build 'icon.png'
$iconScript = Join-Path $build 'make-icon.ps1'
$needIcon = (-not (Test-Path $ico)) -or (-not (Test-Path $iconPng)) -or
            ((Get-Item $iconScript).LastWriteTime -gt (Get-Item $ico).LastWriteTime)
if ($needIcon) {
  Write-Host '生成图标 build\icon.ico ...'
  & (Get-PsHostExe) -NoProfile -ExecutionPolicy Bypass -File $iconScript
  if ($LASTEXITCODE -ne 0) { throw "生成图标失败（exit $LASTEXITCODE）。" }
}

# ---- 运行中的实例会锁住 exe 与 dist ----
$running = @(Get-Process -Name 'PAL' -ErrorAction SilentlyContinue | Where-Object {
  $_.Path -and ($_.Path -like "$outDir\*")
})
if ($running.Count -gt 0) {
  throw "dist 里的 PAL 正在运行（PID $($running.Id -join ', ')），先关掉再打包。"
}

# ---- 清空并复制 Electron 运行时 ----
if (Test-Path $distRoot) { Remove-Item $distRoot -Recurse -Force }
New-Item -ItemType Directory -Force $outDir | Out-Null
Invoke-Robocopy $electronDist $outDir

$exe = Join-Path $outDir 'PAL.exe'
Move-Item (Join-Path $outDir 'electron.exe') $exe -Force

# ---- resources\app：只带契约允许的运行时文件 ----
$app = Join-Path $outDir 'resources\app'
New-Item -ItemType Directory -Force $app | Out-Null
foreach ($file in 'main.js', 'preload.js', 'package.json') {
  $src = Join-Path $root $file
  if (-not (Test-Path $src)) { throw "缺少运行时文件：$file" }
  Copy-Item $src (Join-Path $app $file) -Force
}
# 自更新器放在 resources 根（不在 app 白名单里）：替换 app 内容时它自己不会被覆盖。
$updaterSrc = Join-Path $root 'updater.js'
if (-not (Test-Path $updaterSrc)) { throw "缺少自更新器：updater.js" }
Copy-Item $updaterSrc (Join-Path (Split-Path $app -Parent) 'updater.js') -Force
foreach ($dir in 'renderer', 'services') {
  $src = Join-Path $root $dir
  if (Test-Path $src) { Invoke-Robocopy $src (Join-Path $app $dir) }
}
# 窗口图标（main.js 里按 build/icon.png 引用；存在就带上）
$appBuild = Join-Path $app 'build'
New-Item -ItemType Directory -Force $appBuild | Out-Null
Copy-Item $iconPng (Join-Path $appBuild 'icon.png') -Force

# ---- 写 exe 资源：版本信息 + 图标 ----
$patchScript = Join-Path $build 'patch-exe.ps1'
& (Get-PsHostExe) -NoProfile -ExecutionPolicy Bypass -File $patchScript `
  -Exe $exe -Icon $ico `
  -ProductName $productName -FileDescription $fileDescription `
  -CompanyName $company -FileVersion $version `
  -InternalName 'PAL' -OriginalFilename 'PAL.exe' -Copyright $copyright
if ($LASTEXITCODE -ne 0) { throw "写入 exe 资源失败（exit $LASTEXITCODE）。" }

# ---- 打包后自检，不合格就失败 ----
$vi = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
$expect = [ordered]@{
  ProductName = $productName
  FileDescription = $fileDescription
  CompanyName = $company
  FileVersion = $version
  ProductVersion = $version
}
foreach ($k in $expect.Keys) {
  if ($vi.$k -ne $expect[$k]) { throw "exe 属性 $k 期望 '$($expect[$k])'，实际 '$($vi.$k)'" }
}

Add-Type -ReferencedAssemblies 'System.Drawing' -TypeDefinition @'
using System;
using System.Drawing;
using System.Runtime.InteropServices;

// 打包自检：证明 exe 里真的有 16/32/48/256 四档图标，而不只是“有一组图标”。
public static class PalPackIconCheck
{
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  static extern int ExtractIconEx(string file, int index, IntPtr[] large, IntPtr[] small, int count);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern uint PrivateExtractIcons(string file, int index, int cx, int cy, IntPtr[] icons,
                                         uint[] ids, uint count, uint flags);

  [DllImport("user32.dll")]
  static extern bool DestroyIcon(IntPtr handle);

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr LoadLibraryEx(string fileName, IntPtr hFile, uint flags);

  [DllImport("kernel32.dll")]
  static extern bool FreeLibrary(IntPtr module);

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr FindResource(IntPtr module, IntPtr name, IntPtr type);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr LoadResource(IntPtr module, IntPtr resource);

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr LockResource(IntPtr data);

  [DllImport("kernel32.dll")]
  static extern uint SizeofResource(IntPtr module, IntPtr resource);

  public static int GroupCount(string file) { return ExtractIconEx(file, -1, null, null, 0); }

  // RT_GROUP_ICON(14) 资源 1 每个条目的宽度；0 表示 256。
  public static int[] GroupWidths(string file)
  {
    IntPtr module = LoadLibraryEx(file, IntPtr.Zero, 2); // LOAD_LIBRARY_AS_DATAFILE
    if (module == IntPtr.Zero) throw new Exception("LoadLibraryEx 失败：" + Marshal.GetLastWin32Error());
    try
    {
      IntPtr res = FindResource(module, new IntPtr(1), new IntPtr(14));
      if (res == IntPtr.Zero) throw new Exception("找不到 RT_GROUP_ICON 1：" + Marshal.GetLastWin32Error());
      uint size = SizeofResource(module, res);
      IntPtr data = LockResource(LoadResource(module, res));
      if (data == IntPtr.Zero || size < 6) throw new Exception("RT_GROUP_ICON 读取失败");
      byte[] buffer = new byte[size];
      Marshal.Copy(data, buffer, 0, (int)size);
      int count = BitConverter.ToUInt16(buffer, 4);
      int[] widths = new int[count];
      for (int i = 0; i < count; i++) widths[i] = buffer[6 + i * 14];
      return widths;
    }
    finally { FreeLibrary(module); }
  }

  // 按指定尺寸从 Shell 取图标，返回 "宽x高"；取不到返回 null。
  public static string Render(string file, int size)
  {
    IntPtr[] icons = new IntPtr[1];
    uint[] ids = new uint[1];
    uint got = PrivateExtractIcons(file, 0, size, size, icons, ids, 1, 0);
    if (got == 0 || icons[0] == IntPtr.Zero) return null;
    try
    {
      using (Icon ico = Icon.FromHandle(icons[0]))
        return ico.Width + "x" + ico.Height;
    }
    finally { DestroyIcon(icons[0]); }
  }
}
'@

$iconCount = [PalPackIconCheck]::GroupCount($exe)
if ($iconCount -lt 1) { throw 'exe 里读不到图标资源。' }
$iconWidths = @([PalPackIconCheck]::GroupWidths($exe))
foreach ($size in 16, 32, 48, 256) {
  $needle = if ($size -ge 256) { 0 } else { $size }   # ICO 里 256 的宽度字节写 0
  if ($iconWidths -notcontains $needle) {
    throw "exe 图标组缺少 $size 档（实际宽度：$($iconWidths -join ', ')）"
  }
  $rendered = [PalPackIconCheck]::Render($exe, $size)
  if ($rendered -ne "${size}x${size}") {
    throw "exe 图标 $size 档从 Shell 取不出来（得到 '$rendered'）"
  }
}

foreach ($needed in 'main.js', 'preload.js', 'renderer\index.html') {
  if (-not (Test-Path (Join-Path $app $needed))) { throw "resources\app 缺少 $needed" }
}

$sizeMb = [Math]::Round((Get-Item $exe).Length / 1MB, 1)
Write-Host ''
Write-Host "ok  $exe  ($sizeMb MB)"
Write-Host "    ProductName=$($vi.ProductName)  FileDescription=$($vi.FileDescription)  CompanyName=$($vi.CompanyName)"
Write-Host "    FileVersion=$($vi.FileVersion)  ProductVersion=$($vi.ProductVersion)  icons=$iconCount  sizes=$($iconWidths -join '/')"
Write-Host "    整个 $outDir 目录拷到别处即可运行。"
