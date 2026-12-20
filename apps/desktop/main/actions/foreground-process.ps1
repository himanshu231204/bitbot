# Fixed host: returns the foreground window's process image name, or nothing.
# Used by open_app to verify a launched (or already-running) app reaches the front.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# Node decodes this output as UTF-8; Windows PowerShell 5.1 defaults to the OEM code page.
try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch { }
try {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class BitBotForeground {
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
}
"@
    $hwnd = [BitBotForeground]::GetForegroundWindow()
    if ($hwnd -eq [IntPtr]::Zero) { exit 0 }
    $processId = 0
    [void][BitBotForeground]::GetWindowThreadProcessId($hwnd, [ref]$processId)
    if ($processId -le 0) { exit 0 }
    $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
    if ($process) { Write-Output ($process.ProcessName + ".exe") }
} catch {
    exit 0
}
