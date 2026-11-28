param([string]$Key = 'M')
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class HKOcc {
  [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr h, int id, uint mod, uint vk);
  [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr h, int id);
}
"@

# MOD_ALT(1) + MOD_CONTROL(2) + 主键 A-Z
$ch = $Key.ToUpper()[0]
$vk = 0x41 + ([int]$ch - [int][char]'A')
$ok = [HKOcc]::RegisterHotKey([IntPtr]::Zero, 991, 3, [uint32]$vk)
Write-Output ("occupier Ctrl+Alt+{0} register={1} pid={2}" -f $ch, $ok, $PID)
Start-Sleep -Seconds 1200
