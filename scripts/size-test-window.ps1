# SPDX-License-Identifier: AGPL-3.0-only
param([Parameter(Mandatory)][int]$HostProcessId,
      [Parameter(Mandatory)][string]$Executable,
      [Parameter(Mandatory)][ValidateSet(660,920,1120)][int]$Width)
$ErrorActionPreference='Stop'
$process=Get-Process -Id $HostProcessId
$handle=$process.MainWindowHandle
if($handle -eq 0 -or $process.ProcessName -ne 'GitPadPlus.App' -or
   $process.Path -ne (Resolve-Path -LiteralPath $Executable).Path){throw 'Test application window not found'}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ProbeWindow {
    [DllImport("user32.dll")] public static extern int GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int mode);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
}
'@
$previous=[ProbeWindow]::SetThreadDpiAwarenessContext([IntPtr](-4))
try {
    if([ProbeWindow]::IsZoomed($handle)){[void][ProbeWindow]::ShowWindow($handle,9)}
    $dpi=[ProbeWindow]::GetDpiForWindow($handle)
    if($dpi -le 0){throw 'DPI unavailable'}
    # Preserve z order and focus. This program only sizes its disposable host.
    $px=[int]($Width*$dpi/96)
    if(![ProbeWindow]::SetWindowPos($handle,[IntPtr]::Zero,12,12,$px,[int](665*$dpi/96),0x14)){throw 'Resize failed'}
    @{requestedDip=$Width;requestedPixels=$px;dpi=$dpi}|ConvertTo-Json -Compress
} finally {
    if($previous -ne [IntPtr]::Zero){[void][ProbeWindow]::SetThreadDpiAwarenessContext($previous)}
}
