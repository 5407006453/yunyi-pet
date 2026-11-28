param(
  [int]$X = 0,
  [int]$Y = 300
)

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WMove {
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

$proc = Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $proc) {
  Write-Output "NO_WINDOW"
  exit 1
}

$h = $proc.MainWindowHandle
# SWP_NOSIZE=0x0001, SWP_NOZORDER=0x0004
[WMove]::SetWindowPos($h, [IntPtr]::Zero, $X, $Y, 0, 0, 0x0005) | Out-Null
Start-Sleep -Milliseconds 250

$r = New-Object WMove+RECT
[WMove]::GetWindowRect($h, [ref]$r) | Out-Null
Write-Output ("RECT {0},{1} {2}x{3}" -f $r.Left, $r.Top, ($r.Right - $r.Left), ($r.Bottom - $r.Top))
