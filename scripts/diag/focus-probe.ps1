param([string]$Mode = 'both')
Set-Location 'G:\梦幻商人计算器\梦幻云驿阁桌宠'
Get-Process electron -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 700
$env:QUICK_HIDE = $Mode
Start-Process -FilePath ".\node_modules\electron\dist\electron.exe" -ArgumentList ".","--remote-debugging-port=9222" -WorkingDirectory "G:\梦幻商人计算器\梦幻云驿阁桌宠" -RedirectStandardOutput "$env:TEMP\pet.log" -RedirectStandardError "$env:TEMP\pet-err.log"
Start-Sleep -Seconds 5

Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Text;
public class HT {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  public static string T(){ var h=GetForegroundWindow(); var sb=new StringBuilder(255); GetWindowText(h,sb,255); var c=new StringBuilder(255); GetClassName(h,c,255); return sb + " [" + c + "]"; }
}
"@
$edge = Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
[HT]::SetForegroundWindow($edge.MainWindowHandle) | Out-Null
Start-Sleep -Milliseconds 900
Write-Output "[$Mode] 前 = $([HT]::T())"
$C=17;$A=18;$M=77
[HT]::keybd_event($C,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 25
[HT]::keybd_event($A,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 25
[HT]::keybd_event($M,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 60
[HT]::keybd_event($M,0,2,[UIntPtr]::Zero); Start-Sleep -Milliseconds 25
[HT]::keybd_event($A,0,2,[UIntPtr]::Zero); Start-Sleep -Milliseconds 25
[HT]::keybd_event($C,0,2,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 1300
Write-Output "[$Mode] 出 = $([HT]::T())"
[HT]::keybd_event(27,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 60; [HT]::keybd_event(27,0,2,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 1300
Write-Output "[$Mode] 关 = $([HT]::T())"
