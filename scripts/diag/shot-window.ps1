Set-Location 'G:\梦幻商人计算器\梦幻云驿阁桌宠'

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class SH {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  public struct RECT { public int Left, Top, Right, Bottom; }

  public static IntPtr FindByTitle(string part) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, p) => {
      if (!IsWindowVisible(h)) return true;
      var sb = new StringBuilder(512);
      GetWindowText(h, sb, 512);
      if (sb.ToString().Contains(part)) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@

function ShotRect([string]$path, [int]$x, [int]$y, [int]$w, [int]$h) {
  Add-Type -AssemblyName System.Drawing
  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen((New-Object System.Drawing.Point $x, $y), [System.Drawing.Point]::Empty, (New-Object System.Drawing.Size $w, $h))
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}

$title = if ($args.Count -ge 1) { $args[0] } else { '云驿灵宠 · 设置' }
$out = if ($args.Count -ge 2) { $args[1] } else { '7-hotkey-conflict.png' }
$dir = 'G:\梦幻商人计算器\梦幻云驿阁桌宠\docs\证据_P0-D2_D3_2026-11-24'

$h = [SH]::FindByTitle($title)
if ($h -eq [IntPtr]::Zero) { Write-Output "没找到窗口：$title"; exit 1 }
[SH]::SetForegroundWindow($h) | Out-Null
Start-Sleep -Milliseconds 900

$r = New-Object SH+RECT
[SH]::GetWindowRect($h, [ref]$r) | Out-Null
ShotRect (Join-Path $dir $out) $r.Left $r.Top ($r.Right - $r.Left) ($r.Bottom - $r.Top)
Write-Output ("截图完成 -> {0}\{1} ({2}x{3})" -f $dir, $out, ($r.Right - $r.Left), ($r.Bottom - $r.Top))
