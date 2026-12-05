# 生成 PAL 应用图标：build\icon.ico（16/32/48/256）与 build\icon.png（512，窗口图标用）。
# 只用 System.Drawing + GDI+，不联网、不需要 Windows SDK。
# 图形是界面同一套品牌标记：墨色圆角方块 + 三条状态轨（与 renderer 标题栏的标记同源）。
#
# 用法：
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\build\make-icon.ps1
#   powershell ... -File .\build\make-icon.ps1 -PreviewDir <目录>   # 另存各尺寸 PNG 供肉眼检查

param(
  [string]$PreviewDir = ''
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$build = Join-Path $root 'build'
New-Item -ItemType Directory -Force $build | Out-Null

Add-Type -ReferencedAssemblies 'System.Drawing' -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;

// 品牌标记：1024 逻辑单位画一张，按目标尺寸 4x 超采样后降采样。
public static class PalIcon
{
    const int Grid = 1024;

    static Color Hex(string s) { return ColorTranslator.FromHtml(s); }

    static GraphicsPath RoundRect(float x, float y, float w, float h, float r)
    {
        var p = new GraphicsPath();
        float d = r * 2;
        p.AddArc(x, y, d, d, 180, 90);
        p.AddArc(x + w - d, y, d, d, 270, 90);
        p.AddArc(x + w - d, y + h - d, d, d, 0, 90);
        p.AddArc(x, y + h - d, d, d, 90, 90);
        p.CloseFigure();
        return p;
    }

    static GraphicsPath Bar(float x, float y, float w, float h)
    {
        return RoundRect(x, y, w, h, h / 2f);
    }

    // 在 target 大小的位图上绘制；形状在 16px 下也只剩三条线，不做"小尺寸换形"。
    public static Bitmap Render(int size)
    {
        int ss = 4;
        int canvas = size * ss;
        var big = new Bitmap(canvas, canvas, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(big))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.CompositingQuality = CompositingQuality.HighQuality;
            g.Clear(Color.Transparent);
            g.ScaleTransform(canvas / (float)Grid, canvas / (float)Grid);

            // 墨色圆角底 + 三条状态轨：与界面标题栏的品牌标记同一形状、同一比例。
            // 中间一条短，读起来是"一段一段的状态"，不是汉堡菜单。
            using (var bgPath = RoundRect(0, 0, Grid, Grid, 200))
            using (var bg = new SolidBrush(Hex("#17171a")))
                g.FillPath(bg, bgPath);

            using (var bar = new SolidBrush(Hex("#f6f6f7")))
            {
                g.FillPath(bar, Bar(232, 304, 560, 96));
                g.FillPath(bar, Bar(232, 464, 384, 96));
                g.FillPath(bar, Bar(232, 624, 560, 96));
            }
        }

        // 降采样：小图也走高质量插值。
        var smallBmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
        using (var g2 = Graphics.FromImage(smallBmp))
        {
            g2.SmoothingMode = SmoothingMode.HighQuality;
            g2.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g2.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g2.CompositingQuality = CompositingQuality.HighQuality;
            g2.DrawImage(big, new Rectangle(0, 0, size, size), 0, 0, canvas, canvas, GraphicsUnit.Pixel);
        }
        big.Dispose();
        return smallBmp;
    }

    // 32bpp 位图 -> ICO 里的 BMP 数据（BITMAPINFOHEADER + 自底向上 BGRA + 全零 AND 掩码）。
    static byte[] ToDib(Bitmap bmp)
    {
        int w = bmp.Width, h = bmp.Height;
        var rect = new Rectangle(0, 0, w, h);
        BitmapData data = bmp.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        byte[] pixels = new byte[w * h * 4];
        try
        {
            byte[] row = new byte[w * 4];
            for (int y = 0; y < h; y++)
            {
                Marshal.Copy(data.Scan0 + (h - 1 - y) * data.Stride, row, 0, row.Length);
                Buffer.BlockCopy(row, 0, pixels, y * row.Length, row.Length);
            }
        }
        finally { bmp.UnlockBits(data); }

        int maskStride = ((w + 31) / 32) * 4;
        int maskSize = maskStride * h;
        using (var ms = new MemoryStream())
        using (var bw = new BinaryWriter(ms))
        {
            bw.Write(40);          // biSize
            bw.Write(w);           // biWidth
            bw.Write(h * 2);       // biHeight: XOR + AND
            bw.Write((short)1);    // biPlanes
            bw.Write((short)32);   // biBitCount
            bw.Write(0);           // biCompression BI_RGB
            bw.Write(w * h * 4 + maskSize);
            bw.Write(0); bw.Write(0); bw.Write(0); bw.Write(0);
            bw.Write(pixels);
            bw.Write(new byte[maskSize]);
            return ms.ToArray();
        }
    }

    public static void SaveIco(string path, int[] sizes)
    {
        var images = new byte[sizes.Length][];
        var bitmaps = new Bitmap[sizes.Length];
        try
        {
            for (int i = 0; i < sizes.Length; i++)
            {
                bitmaps[i] = Render(sizes[i]);
                if (sizes[i] >= 256)
                {
                    using (var ms = new MemoryStream())
                    {
                        bitmaps[i].Save(ms, ImageFormat.Png);
                        images[i] = ms.ToArray();
                    }
                }
                else
                {
                    images[i] = ToDib(bitmaps[i]);
                }
            }

            using (var fs = new FileStream(path, FileMode.Create, FileAccess.Write))
            using (var bw = new BinaryWriter(fs))
            {
                bw.Write((ushort)0);
                bw.Write((ushort)1);
                bw.Write((ushort)sizes.Length);
                int offset = 6 + 16 * sizes.Length;
                for (int i = 0; i < sizes.Length; i++)
                {
                    int s = sizes[i];
                    bw.Write((byte)(s >= 256 ? 0 : s));
                    bw.Write((byte)(s >= 256 ? 0 : s));
                    bw.Write((byte)0);   // colorCount
                    bw.Write((byte)0);   // reserved
                    bw.Write((ushort)1); // planes
                    bw.Write((ushort)32);
                    bw.Write(images[i].Length);
                    bw.Write(offset);
                    offset += images[i].Length;
                }
                for (int i = 0; i < sizes.Length; i++) bw.Write(images[i]);
            }
        }
        finally
        {
            foreach (var b in bitmaps) if (b != null) b.Dispose();
        }
    }

    public static void SavePng(string path, int size)
    {
        using (var bmp = Render(size))
            bmp.Save(path, ImageFormat.Png);
    }
}
'@

$ico = Join-Path $build 'icon.ico'
$png = Join-Path $build 'icon.png'
[PalIcon]::SaveIco($ico, [int[]]@(16, 32, 48, 256))
[PalIcon]::SavePng($png, 512)

if ($PreviewDir) {
  New-Item -ItemType Directory -Force $PreviewDir | Out-Null
  foreach ($s in 16, 24, 32, 48, 64, 256) {
    [PalIcon]::SavePng((Join-Path $PreviewDir "icon-$s.png"), $s)
  }
}

Write-Host "icon.ico  $(Get-Item $ico | Select-Object -ExpandProperty Length) bytes"
Write-Host "icon.png  $(Get-Item $png | Select-Object -ExpandProperty Length) bytes"
