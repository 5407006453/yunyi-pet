Set-Location 'G:\梦幻商人计算器\梦幻云驿阁桌宠'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Text;
public class HT2 {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  public static string T(){ var h=GetForegroundWindow(); var sb=new StringBuilder(255); GetWindowText(h,sb,255); var c=new StringBuilder(255); GetClassName(h,c,255); return sb + " [" + c + "]"; }
}
"@
$C=17;$A=18;$M=77
function HK { [HT2]::keybd_event($C,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 25
  [HT2]::keybd_event($A,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 25
  [HT2]::keybd_event($M,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 60
  [HT2]::keybd_event($M,0,2,[UIntPtr]::Zero); Start-Sleep -Milliseconds 25
  [HT2]::keybd_event($A,0,2,[UIntPtr]::Zero); Start-Sleep -Milliseconds 25
  [HT2]::keybd_event($C,0,2,[UIntPtr]::Zero) }

$edge = Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
[HT2]::SetForegroundWindow($edge.MainWindowHandle) | Out-Null
Start-Sleep -Milliseconds 900
Write-Output "0) 起点 = $([HT2]::T())"
HK; Start-Sleep -Milliseconds 1200
Write-Output "1) 热键唤出 = $([HT2]::T())"
[HT2]::keybd_event(27,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 60; [HT2]::keybd_event(27,0,2,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 1200
Write-Output "2) Esc 之后 = $([HT2]::T())"
HK; Start-Sleep -Milliseconds 1200
Write-Output "3) 再唤出 = $([HT2]::T())"
[HT2]::keybd_event(27,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 60; [HT2]::keybd_event(27,0,2,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 1200
Write-Output "4) 再 Esc = $([HT2]::T())"
