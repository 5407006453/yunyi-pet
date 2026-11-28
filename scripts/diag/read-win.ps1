Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WRead {
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

$proc = Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $proc) {
  Write-Output "NO_WINDOW"
  exit 1
}

$r = New-Object WRead+RECT
[WRead]::GetWindowRect($proc.MainWindowHandle, [ref]$r) | Out-Null
Write-Output ("RECT {0},{1} {2}x{3}" -f $r.Left, $r.Top, ($r.Right - $r.Left), ($r.Bottom - $r.Top))
